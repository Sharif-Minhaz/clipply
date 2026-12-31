import { createApiClient, ApiError, type ApiClient } from '@clipply/api-client';
import { createKeyring, rosterEntry, sealShare, sealShareFile, toB64, utf8, type Keyring } from '@clipply/crypto';
import { kvRepo, outboxRepo, type SqlDb } from '@clipply/database';
import type { Logger } from '@clipply/logger';
import type { ZodType } from 'zod';
import {
  ACCOUNT_DATA_AT_RISK, AccountName, JoinCode, joinCodeFrom, JOIN_CODE_LENGTH, MAX_SHARE_BYTES, MAX_SHARE_FILE_BYTES, ServerPassword, ServerUrl, type DeviceOs, type DevicePlatform, type Device, type ItemMeta, type JoinCodeResponse, type ShareLink, type SignInInput,
} from '@clipply/shared-schemas';

import { saveFileName } from './content';
import { TEXT_KINDS } from './flags';
import type { ClipLibrary } from './library';
import { SYNC_CURSOR, SyncEngine, type BlobDownloader, type BlobUploader } from './sync';
import {
  acceptEnrollment, answerPairing, approveDevice, checkPairingProof, createAccountVault, createPairingOffer, enrollmentCodeFor, parsePairingQr,
  recoverVault, refreshKeyring, replaceRecoveryKey, revokeAndRotate, UntrustedEnvelopeError,
  type DeviceIdentity, type DevicePublicKeys, type PairingOffer, type RefreshResult,
} from './vault';

export interface StoredSession {
  userId: string;
  /** The account's name, as the server's owner chose it. */
  name: string;
  refreshToken: string;
  accessToken: string;
  accessExpiresAt: number;
}

export type VaultStatus = 'none' | 'ready' | 'needs_enrollment' | 'removed';
export type SyncState = 'off' | 'paused' | 'idle' | 'syncing' | 'offline' | 'error';

export interface AccountStatus {
  /** A server address is set (by the person, or this build's default). */
  configured: boolean;
  serverUrl?: string | undefined;
  signedIn: boolean;
  accountName?: string;
  deviceStatus?: 'authorized' | 'pending' | 'revoked';
  vault: VaultStatus;
  sync: { state: SyncState; lastSyncAt?: number; error?: string; pending: number };
  /** Devices waiting for this (connected) device to approve them; refreshed on every sync and probe. */
  joinRequests?: Array<{ id: string; name: string }>;
}

export interface DeviceInfo {
  id: string;
  name: string;
  platform: DevicePlatform;
  status: 'authorized' | 'pending' | 'revoked';
  lastSeenAt: number;
  lastSyncAt?: number;
  /** Clipply is running there and reaching the server; absent when the server is too old to say. */
  active?: boolean;
  isThisDevice: boolean;
}

export interface AccountDeps {
  /** This build's default server, used until the person sets one; undefined: none until they do. */
  baseUrl: string | undefined;
  fetch?: typeof fetch;
  db: SqlDb;
  library: ClipLibrary;
  identity: DeviceIdentity;
  /**
   * Persists and returns a fresh device id and key pairs, keeping the keyring and local history.
   * Used when this device was removed from the account: the server never lets a removed id back
   * in, so signing in again registers it as a new device that must be approved.
   */
  newIdentity?: () => Promise<DeviceIdentity>;
  device: { name: string; platform: DevicePlatform; os?: DeviceOs; appVersion: string };
  getKeyring: () => Keyring;
  /** Persists the keyring in OS-protected storage. */
  setKeyring: (ring: Keyring) => Promise<void>;
  loadSession: () => Promise<StoredSession | null>;
  /** null signs out. Stored in OS-protected storage. */
  saveSession: (s: StoredSession | null) => Promise<void>;
  /**
   * Renews and stores the session where more than one party on the device renews it (Android: this app and the
   * upload worker). The platform serialises renewals and hands back the newer session to a caller whose token was
   * already rotated: the server revokes a session whose refresh token is used twice. Fails with an ApiError.
   */
  renewSession?: (current: StoredSession) => Promise<StoredSession>;
  uploadBlob: BlobUploader;
  downloadBlob: BlobDownloader;
  log: Logger;
  now?: () => number;
}

const VAULT_VERSION = 'vault.version';
const SERVER_URL = 'server.url';
const PROBE_TIMEOUT_MS = 10_000;
const SYNC_PAUSED = 'sync.paused';
const DEVICE_NAMES = 'devices.names';
const NAMES_MAX_AGE_MS = 6 * 3_600_000;
const ACCESS_SKEW_MS = 60_000;
const PAIRING_TTL_MS = 10 * 60_000;
/** How long a connected device that scanned a signed-out device's QR waits for it to sign in (it checks every few seconds). */
const QR_SIGN_IN_WAIT_MS = 60_000;

/** What a person typed, checked by `schema`; its first message (written for people) becomes the error. */
function parseTyped<T>(schema: ZodType<T>, input: string, fallback: string): T {
  const parsed = schema.safeParse(input);
  if (!parsed.success) throw new Error(parsed.error.issues[0]?.message ?? fallback);
  return parsed.data;
}

/**
 * Account, vault and sync orchestration shared by desktop and Android. Platform code supplies only
 * secure storage and blob transport (AccountDeps).
 */
export class AccountController {
  readonly api: ApiClient;
  readonly engine: SyncEngine;
  private session: StoredSession | null = null;
  /** `paired`: authenticated by a QR pairing proof instead of a code the user compares. */
  private shownApprover: { id: string; name: string; keys: DevicePublicKeys; code: string; paired?: boolean } | null = null;
  /** Keys of devices this one started approving, exactly as the shown code covered them. */
  private readonly approving = new Map<string, DevicePublicKeys>();
  /** Pairing QRs this device showed and that have not expired (their secrets never leave this process). */
  private pairings: Array<{ offer: PairingOffer; expiresAt: number }> = [];
  private status: AccountStatus;
  private readonly listeners = new Set<() => void>();
  private timer: ReturnType<typeof setInterval> | null = null;
  private debounce: ReturnType<typeof setTimeout> | null = null;
  private paused = false;
  private readonly now: () => number;
  private identity: DeviceIdentity;
  private serverUrl: string | undefined;

  constructor(private readonly d: AccountDeps) {
    this.now = d.now ?? Date.now;
    this.identity = d.identity;
    this.serverUrl = d.baseUrl;
    this.status = { ...this.serverStatus(), signedIn: false, vault: 'none', sync: { state: 'off', pending: 0 } };
    this.api = createApiClient({
      baseUrl: () => this.serverUrl ?? 'http://invalid.localhost',
      ...(d.fetch ? { fetch: d.fetch } : {}),
      getAccessToken: async () => this.accessToken(),
      refreshSession: async () => this.refreshSession(),
    });
    this.engine = new SyncEngine({
      db: d.db, api: this.api, library: d.library, uploadBlob: d.uploadBlob, downloadBlob: d.downloadBlob, log: d.log.child('sync'),
      onKeyringStale: async () => {
        await this.refreshVault(true);
      },
      ...(d.now ? { now: d.now } : {}),
    });
  }

  getStatus(): AccountStatus {
    return this.status;
  }

  onStatus(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  async init(): Promise<void> {
    const saved = await kvRepo(this.d.db).get<string | null>(SERVER_URL);
    if (saved) {
      this.serverUrl = saved;
      this.update(this.serverStatus());
    }
    // Loaded even without a server, so a server set later in this run honours it.
    this.paused = (await kvRepo(this.d.db).get<boolean>(SYNC_PAUSED)) ?? false;
    if (!this.serverUrl) return;
    const session = await this.d.loadSession();
    if (session) await this.resume(session);
  }

  private async resume(session: StoredSession): Promise<void> {
    this.session = session;
    // A device holding the vault key is connected until the server says otherwise: a launch without network must not turn sync off.
    const joined = !!rosterEntry(this.d.getKeyring(), this.identity.deviceId);
    this.update({
      signedIn: true, accountName: session.name,
      ...(joined ? { deviceStatus: 'authorized', vault: 'ready', sync: { ...this.status.sync, state: this.paused ? 'paused' : 'idle' } } : {}),
    });
    await this.settle();
  }

  private async settle(): Promise<void> {
    try {
      await this.refreshState();
    } catch (error) {
      this.syncFailed(error);
    }
  }

  /** Signed in, but the server could not be asked yet where this device stands (no network at launch). */
  private unsettled(): boolean {
    return !!this.session && this.status.vault === 'none';
  }

  isSyncPaused(): boolean {
    return this.paused;
  }

  /** Per-device switch: while paused nothing is sent or fetched; local changes queue up and go on resume. */
  async setSyncPaused(paused: boolean): Promise<void> {
    this.paused = paused;
    await kvRepo(this.d.db).set(SYNC_PAUSED, paused);
    if (paused) {
      if (this.debounce) clearTimeout(this.debounce);
      if (this.status.vault === 'ready') this.update({ sync: { ...this.status.sync, state: 'paused' } });
    } else {
      if (this.status.sync.state === 'paused') this.update({ sync: { ...this.status.sync, state: 'idle' } });
      await this.sync();
    }
  }

  /**
   * Signs in with the server password and an account name (creating the account with this as its first
   * device, or adding this device to it), or with a join code from a connected device. Returns the
   * recovery key when this sign-in created the account vault (show it exactly once).
   */
  async signIn(how: SignInInput): Promise<{ recoveryKey?: string }> {
    if (!this.serverUrl) throw new Error('Enter your server address first');
    const credentials: { code: string } | { name: string; password: string; create: boolean } = 'code' in how
      ? { code: parseTyped(JoinCode, how.code, 'That code is not valid') }
      : { name: parseTyped(AccountName, how.name, 'Enter the account name'), password: parseTyped(ServerPassword, how.password, 'Enter the server password'), create: how.create };
    const register = () => {
      const { device: d } = this.d;
      const device = {
        id: this.identity.deviceId, name: d.name, platform: d.platform, ...(d.os ? { os: d.os } : {}), appVersion: d.appVersion, keys: this.publicKeys(),
      };
      return 'code' in credentials ? this.api.signInWithJoinCode({ ...credentials, device }) : this.api.signInWithPassword({ ...credentials, device });
    };
    let auth: Awaited<ReturnType<typeof register>>;
    try {
      auth = await register();
    } catch (error) {
      const removed = error instanceof ApiError && error.status === 403 && error.message.endsWith('device_revoked');
      if (!removed || !this.d.newIdentity) throw error;
      // This device was removed from the account: come back as a new device (needs approval). The server
      // refused before spending a join code, so it still works.
      this.identity = await this.d.newIdentity();
      this.shownApprover = null;
      this.d.library.setDeviceId(this.identity.deviceId);
      auth = await register();
    }
    this.session = { userId: auth.user.id, name: auth.user.name, refreshToken: auth.refreshToken, accessToken: auth.accessToken, accessExpiresAt: auth.accessExpiresAt };
    await this.d.saveSession(this.session);
    this.update({ signedIn: true, accountName: auth.user.name, deviceStatus: auth.device.status });
    return this.refreshState();
  }

  /**
   * Leaves the account on this device: ends the session, deletes this device's history and keys and
   * starts a new device identity. Local only: synced clips stay in the account, and nothing carries
   * over to the next account signed in here. The old device entry stays in the account until removed
   * from another device (a self-revoke here could not rotate the vault key, leaving a stale roster).
   */
  async signOut(): Promise<void> {
    this.stopScheduler();
    if (this.session) await this.api.logout({ refreshToken: this.session.refreshToken }).catch(() => undefined);
    this.session = null;
    await this.d.saveSession(null);
    // No new sync starts without a session; one already running must finish before its state is wiped.
    await Promise.all(this.syncWork);
    await this.d.library.forgetAll();
    const kv = kvRepo(this.d.db);
    await kv.set(SYNC_CURSOR, 0);
    await kv.set(VAULT_VERSION, 0);
    await this.d.setKeyring(createKeyring());
    if (this.d.newIdentity) {
      this.identity = await this.d.newIdentity();
      this.d.library.setDeviceId(this.identity.deviceId);
    }
    this.shownApprover = null;
    this.pairings = [];
    this.approving.clear();
    this.status = { ...this.serverStatus(), signedIn: false, vault: 'none', sync: { state: 'off', pending: 0 } };
    this.emit();
  }

  /** Renames the account for every device; the others pick it up when they next renew their session (every 15 minutes). */
  async renameAccount(input: string): Promise<void> {
    const { name } = await this.api.renameAccount(parseTyped(AccountName, input, 'Enter the account name'));
    // Stored by renewing, not by saving the session here: Android's upload worker may hold a newer token than this one.
    await this.refreshSession();
    if (this.session) this.update({ accountName: name });
  }

  /** A one-time code (15 minutes) for a new device to sign in to this account; it then waits for approval as usual. */
  async joinCode(): Promise<JoinCodeResponse> {
    return this.api.joinCode();
  }

  /**
   * A link that opens this clip once for anyone who has it, within 24 hours (docs/encryption.md §9). The server gets
   * ciphertext only; the key is after the link's #. Never log or store the link.
   */
  async shareClip(id: string): Promise<ShareLink> {
    const server = this.serverUrl;
    if (!server || !this.session) throw new Error('Sign in first: secret links go through your Clipply server.');
    const meta = this.d.library.get(id)?.meta;
    const file = meta !== undefined && !TEXT_KINDS.has(meta.kind);
    const { key, box } = file ? await this.sealFile(id, meta) : await this.sealText(id);
    try {
      const share = await this.api.createShare({ box });
      // `.file` only tells the page what to call it before it is opened.
      return { url: `${new URL('/v1/share', server).href}#${share.id}.${key}${file ? '.file' : ''}`, expiresAt: share.expiresAt };
    } catch (error) {
      if (error instanceof ApiError && error.kind === 'not_found') throw new Error('Your Clipply server is too old for secret links. Update it, then try again.');
      throw error;
    }
  }

  private async sealText(id: string): Promise<{ key: string; box: string }> {
    const text = await this.d.library.plainText(id);
    if (utf8(text).length > MAX_SHARE_BYTES) throw new Error(`This text is too long for a secret link. The limit is ${MAX_SHARE_BYTES / 1024} KB.`);
    return sealShare(text);
  }

  private async sealFile(id: string, meta: ItemMeta): Promise<{ key: string; box: string }> {
    // Before the contents are read: they may have to be downloaded first.
    if (meta.size > MAX_SHARE_FILE_BYTES) throw new Error(`This ${meta.kind} is too large for a secret link. The limit is ${MAX_SHARE_FILE_BYTES / 1_000_000} MB.`);
    if (!(await this.api.syncHead()).features.includes('share-files')) throw new Error('Your Clipply server is too old for secret links to images and files. Update it, then try again.');
    return sealShareFile({ name: saveFileName(meta), mime: meta.mime, data: await this.d.library.readBody(id) });
  }

  /** The server in use: the person's choice, else this build's default. */
  getServerUrl(): string | undefined {
    return this.serverUrl;
  }

  /**
   * Chooses the sync server while signed out; null goes back to this build's default. Checks that a
   * Clipply server answers there first. When this device holds an account's state (cursor, keys,
   * history) and its stored session works at the new address, that is the account's server: everything
   * is kept and the device carries on signed in. Otherwise that state means nothing to the new server
   * and is cleared like a sign-out, but only with `discardAccountData`; without it this fails with
   * ACCOUNT_DATA_AT_RISK, so the person is asked first. Other errors carry a message for people.
   */
  async setServerUrl(input: string | null, discardAccountData = false): Promise<void> {
    if (this.session) throw new Error('Sign out before changing the server');
    const next = input === null ? this.d.baseUrl : parseTyped(ServerUrl, input, 'That server address is not valid');
    if (next === this.serverUrl) return;
    if (next) await this.checkServer(next);
    const kv = kvRepo(this.d.db);
    const holdsAccount = ((await kv.get<number>(VAULT_VERSION)) ?? 0) > 0 || ((await kv.get<number>(SYNC_CURSOR)) ?? 0) > 0;
    const resumed = holdsAccount && next ? await this.sessionAt(next) : null;
    if (holdsAccount && next && !resumed) {
      if (!discardAccountData) throw new Error(ACCOUNT_DATA_AT_RISK);
      await this.signOut();
    }
    await kv.set(SERVER_URL, input === null ? null : next);
    this.serverUrl = next;
    this.update(this.serverStatus());
    if (resumed) {
      await this.d.saveSession(resumed);
      await this.resume(resumed);
    }
  }

  /** The stored session, renewed at `url`, when it is valid there (so `url` serves this device's account); else null. */
  private async sessionAt(url: string): Promise<StoredSession | null> {
    const stored = await this.d.loadSession();
    if (!stored) return null;
    try {
      const auth = await this.apiAt(url).refresh({ refreshToken: stored.refreshToken });
      if (auth.user.id !== stored.userId) return null;
      return { userId: stored.userId, name: auth.user.name, refreshToken: auth.refreshToken, accessToken: auth.accessToken, accessExpiresAt: auth.accessExpiresAt };
    } catch {
      return null;
    }
  }

  /** A client for an address that is not (yet) the chosen server. */
  private apiAt(url: string): ApiClient {
    return createApiClient({ baseUrl: url, getAccessToken: async () => null, ...(this.d.fetch ? { fetch: this.d.fetch } : {}) });
  }

  private async checkServer(url: string): Promise<void> {
    const doFetch = this.d.fetch ?? globalThis.fetch.bind(globalThis);
    const ok = await doFetch(`${url}/v1/health`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PROBE_TIMEOUT_MS) })
      .then(async (r) => r.ok && ((await r.json()) as { ok?: unknown }).ok === true)
      .catch(() => false);
    if (!ok) throw new Error(`No Clipply server answered at ${url}`);
  }

  private serverStatus(): Pick<AccountStatus, 'configured' | 'serverUrl'> {
    return { configured: !!this.serverUrl, serverUrl: this.serverUrl };
  }

  private settling: Promise<{ recoveryKey?: string }> | null = null;

  /**
   * Works out where this device stands and creates the account vault if it is the first device.
   * Single-flight: a retry overlapping a sign-in must not create the vault twice.
   */
  private refreshState(): Promise<{ recoveryKey?: string }> {
    this.settling ??= this.askState().finally(() => {
      this.settling = null;
    });
    return this.settling;
  }

  private async askState(): Promise<{ recoveryKey?: string }> {
    const me = (await this.api.listDevices()).devices.find((x) => x.id === this.identity.deviceId);
    const deviceStatus = me?.status ?? 'revoked';
    this.update({ deviceStatus });
    if (deviceStatus === 'revoked') {
      this.update({ vault: 'removed', sync: { ...this.status.sync, state: 'off' } });
      return {};
    }
    if (deviceStatus === 'pending') {
      this.update({ vault: 'needs_enrollment', sync: { ...this.status.sync, state: 'off' } });
      return {};
    }
    const state = await this.api.vaultState();
    if (state.initialized && !rosterEntry(this.d.getKeyring(), this.identity.deviceId)) {
      // Authorized on the server but never took the keyring (e.g. the app closed before
      // "Codes match"): there is nothing local to verify an envelope against, so join again.
      this.update({ vault: 'needs_enrollment', sync: { ...this.status.sync, state: 'off' } });
      return {};
    }
    if (!state.initialized) {
      const { ring, recoveryKey } = await createAccountVault(this.api, this.identity, this.d.getKeyring());
      await this.d.setKeyring(ring);
      await kvRepo(this.d.db).set(VAULT_VERSION, 1);
      this.update({ vault: 'ready' });
      this.syncOrShowPaused();
      return { recoveryKey };
    }
    await this.refreshVault(true);
    if (this.status.vault === 'ready') this.syncOrShowPaused();
    return {};
  }

  /** Picks up a new envelope (roster change or rotation) when the vault version moved. */
  private async refreshVault(force = false): Promise<void> {
    const state = await this.api.vaultState();
    this.showJoinRequests(state.pendingDevices);
    const known = (await kvRepo(this.d.db).get<number>(VAULT_VERSION)) ?? 0;
    if (!force && state.version === known) return;
    let res: RefreshResult;
    try {
      res = await refreshKeyring(this.api, this.identity, this.d.getKeyring(), known);
    } catch (error) {
      if (!(error instanceof UntrustedEnvelopeError)) throw error;
      // Not even the replayed history vouches for the new signer: join again (codes match or recovery key).
      this.update({ vault: 'needs_enrollment', sync: { ...this.status.sync, state: 'off' } });
      return;
    }
    if (res.status === 'removed') {
      this.update({ vault: 'removed' });
      throw new Error('this device was removed from the vault');
    }
    if (res.status === 'updated') await this.d.setKeyring(res.ring);
    // The roster changed: there may be a device whose name is not known yet.
    this.namesAt = 0;
    await kvRepo(this.d.db).set(VAULT_VERSION, state.version);
    this.update({ vault: 'ready' });
  }

  // ── enrollment: new-device side ────────────────────────────────────────────────────────

  /** Pending device: who claimed us and the code to compare, or null while nobody has. */
  async enrollment(): Promise<{ approverName: string; code: string; approved?: boolean; rejoin?: boolean; paired?: boolean } | null> {
    // Paired by QR: nothing to compare; join as soon as the approver has published our envelope.
    if (this.shownApprover?.paired) return this.finishPairing();
    if (this.status.deviceStatus === 'authorized') {
      // Already approved, but this device has no keyring it can verify the latest envelope with: either
      // it was never accepted here, or (`rejoin`) it was a member that fell too far behind. The
      // envelope's signer is the device to compare codes with (it shows them under "Show code").
      if (!this.shownApprover) {
        const { signer } = await this.api.envelope();
        this.shownApprover = { ...signer, code: enrollmentCodeFor(this.publicKeys(), signer.keys) };
      }
      const rejoin = !!rosterEntry(this.d.getKeyring(), this.identity.deviceId);
      return { approverName: this.shownApprover.name, code: this.shownApprover.code, approved: true, ...(rejoin ? { rejoin } : {}) };
    }
    const { approver, proof } = await this.api.enrollment();
    if (!approver) return this.shownApprover ? { approverName: this.shownApprover.name, code: this.shownApprover.code } : null;
    const code = enrollmentCodeFor(this.publicKeys(), approver.keys);
    // The approver scanned our QR: its proof (keyed by the QR secret the server never saw) vouches for its keys.
    if (proof && this.liveOffers().some((o) => checkPairingProof(o, this.identity, approver, proof))) {
      this.pairings = [];
      this.shownApprover = { ...approver, code, paired: true };
      return this.finishPairing();
    }
    this.shownApprover = { ...approver, code };
    return { approverName: approver.name, code };
  }

  private async finishPairing(): Promise<{ approverName: string; code: string; paired: true }> {
    const { name, code } = this.shownApprover!;
    try {
      await this.acceptEnrollment();
    } catch (error) {
      // No envelope yet: the approver is still sealing the keyring. The next poll tries again.
      if (!(error instanceof ApiError && error.status === 404)) throw error;
    }
    return { approverName: name, code, paired: true };
  }

  // ── QR pairing ─────────────────────────────────────────────────────────────────────────

  /**
   * The pairing QR this device shows: a new device shows it to a connected one, or a connected
   * device shows it to a new one. Each code is valid for 10 minutes.
   */
  async pairingQr(): Promise<string> {
    if (!this.session && !this.serverUrl) throw new Error('Enter your server address first');
    // Signed out: the QR also carries a join code this device picked; see signInByQr.
    const offer = createPairingOffer(this.identity, this.session ? undefined : joinCodeFrom(crypto.getRandomValues(new Uint8Array(JOIN_CODE_LENGTH))));
    // Earlier codes stay valid until they expire: one may have been scanned just before the screen refreshed it.
    this.pairings = [...this.pairings.filter((p) => p.expiresAt > this.now()), { offer, expiresAt: this.now() + PAIRING_TTL_MS }];
    return offer.text;
  }

  /**
   * Polled while a signed-out device shows its pairing QR: signs in once a connected device has scanned
   * it and registered its join code. True when signed in; false while nobody has scanned it yet.
   */
  async signInByQr(): Promise<boolean> {
    if (this.session) return true;
    for (const { offer } of this.pairings.filter((p) => p.expiresAt > this.now() && p.offer.joinCode).reverse()) {
      try {
        await this.signIn({ code: offer.joinCode! });
        return true;
      } catch (error) {
        if (!(error instanceof ApiError && error.status === 401)) throw error;
      }
    }
    return false;
  }

  /**
   * Scanner side. A connected device scanning a new one approves it at once (a signed-out one first
   * gets the join code from its QR registered, and signs in with it); a new device scanning a
   * connected one asks it to approve (that device finishes while it shows its code).
   */
  async pairWithQr(text: string): Promise<{ name: string }> {
    const qr = parsePairingQr(text);
    let shower = (await this.api.listDevices()).devices.find((d) => d.id === qr.deviceId);
    if (this.status.vault === 'ready' && this.status.deviceStatus === 'authorized') {
      if (!shower && qr.joinCode) shower = await this.awaitQrSignIn(qr.deviceId, qr.joinCode);
      if (shower?.status !== 'pending') throw new Error('This code is not from a device waiting to join your account.');
      const proof = answerPairing(qr, this.identity, shower);
      await this.api.claimDevice(shower.id, { proof });
      await this.approve(shower.id, shower.keys);
      return { name: shower.name };
    }
    if (this.status.vault === 'needs_enrollment' && this.status.deviceStatus === 'pending') {
      if (shower?.status !== 'authorized') throw new Error('Scan the code shown on a device that is already connected to your account.');
      const proof = answerPairing(qr, this.identity, shower);
      await this.api.pairDevice({ approverId: shower.id, proof });
      this.shownApprover = { id: shower.id, name: shower.name, keys: shower.keys, code: enrollmentCodeFor(this.publicKeys(), shower.keys), paired: true };
      return { name: shower.name };
    }
    throw new Error('This device cannot pair right now.');
  }

  /** Showing side, polled while a connected device shows its QR: approves the device that scanned it. */
  async checkPairing(): Promise<{ name: string } | null> {
    const offers = this.liveOffers();
    if (offers.length === 0 || this.status.vault !== 'ready') return null;
    for (const d of (await this.api.listDevices()).devices) {
      const proof = d.pairingProof;
      if (d.status !== 'pending' || !proof || !offers.some((o) => checkPairingProof(o, this.identity, d, proof))) continue;
      this.pairings = [];
      await this.approve(d.id, d.keys);
      return { name: d.name };
    }
    return null;
  }

  /** Registers the join code from a signed-out device's QR, then waits for that device to sign in with it. */
  private async awaitQrSignIn(deviceId: string, code: string): Promise<Device> {
    const issued = await this.api.joinCode({ code });
    // An older server ignores the requested code and makes up its own, which the other device cannot know.
    if (issued.code.replace(/-/g, '') !== code) throw new Error('Update your Clipply server to connect devices by QR code, or use a join code.');
    const until = this.now() + QR_SIGN_IN_WAIT_MS;
    while (this.now() < until) {
      await new Promise((r) => setTimeout(r, 1_500));
      const shower = (await this.api.listDevices()).devices.find((d) => d.id === deviceId);
      if (shower) return shower;
    }
    throw new Error('The other device did not sign in. Keep its QR code on screen and scan it again.');
  }

  private liveOffers(): PairingOffer[] {
    return this.pairings.filter((p) => p.expiresAt > this.now()).map((p) => p.offer);
  }

  /**
   * After the user confirmed the codes match on this device. Uses exactly the approver whose code
   * was shown (the server clears the claim once approval completes, and must not be asked again).
   */
  async acceptEnrollment(): Promise<void> {
    const approver = this.shownApprover;
    if (!approver) throw new Error('no device has started approving this one');
    await this.join(await acceptEnrollment(this.api, this.identity, approver));
    this.shownApprover = null;
  }

  async recover(recoveryKey: string): Promise<void> {
    if (!this.session) throw new Error('sign in first');
    await this.join(await recoverVault(this.api, this.identity, this.session.userId, recoveryKey, this.now()));
  }

  private async join(ring: Keyring): Promise<void> {
    const previous = this.d.getKeyring();
    await this.d.setKeyring(ring);
    await this.d.library.adoptKeyring(previous);
    await kvRepo(this.d.db).set(VAULT_VERSION, (await this.api.vaultState()).version);
    this.update({ deviceStatus: 'authorized', vault: 'ready' });
    this.syncOrShowPaused();
  }

  private syncOrShowPaused(): void {
    if (this.paused) this.update({ sync: { ...this.status.sync, state: 'paused' } });
    else void this.sync();
  }

  // ── devices: approver side ─────────────────────────────────────────────────────────────

  async devices(): Promise<DeviceInfo[]> {
    const { devices } = await this.api.listDevices();
    await this.rememberNames(Object.fromEntries(devices.map((x) => [x.id, x.name])));
    return devices.map((x) => ({
      id: x.id, name: x.name, platform: x.platform, status: x.status, lastSeenAt: x.lastSeenAt,
      ...(x.lastSyncAt !== undefined ? { lastSyncAt: x.lastSyncAt } : {}),
      ...(x.active !== undefined ? { active: x.active } : {}),
      isThisDevice: x.id === this.identity.deviceId,
    }));
  }

  /**
   * Names of the account's other devices, by id, for "from <device>" labels. Remembered on this device, so
   * they show offline and for devices removed since. Earlier installs of this device (same name, no longer
   * connected) are left out: their clips count as this device's own.
   */
  async deviceNames(): Promise<Record<string, string>> {
    const names = { ...((await kvRepo(this.d.db).get<Record<string, string>>(DEVICE_NAMES)) ?? {}) };
    const own = names[this.identity.deviceId];
    delete names[this.identity.deviceId];
    const ring = this.d.getKeyring();
    return Object.fromEntries(Object.entries(names).filter(([id, name]) => name !== own || rosterEntry(ring, id)));
  }

  private namesAt = 0;

  private async rememberNames(names: Record<string, string>): Promise<void> {
    this.namesAt = this.now();
    const kv = kvRepo(this.d.db);
    const known = (await kv.get<Record<string, string>>(DEVICE_NAMES)) ?? {};
    const next = { ...known, ...names };
    if (JSON.stringify(next) === JSON.stringify(known)) return;
    await kv.set(DEVICE_NAMES, next);
    this.emit();
  }

  /** Names only label clips: a failure here never fails a sync. */
  private async refreshNames(): Promise<void> {
    if (this.namesAt > 0 && this.now() - this.namesAt < NAMES_MAX_AGE_MS) return;
    await this.devices().catch((error: unknown) => this.d.log.debug('device names not refreshed', { error }));
  }

  /** Claims a pending device and returns the code to compare with the one it shows. */
  async startApproval(deviceId: string): Promise<{ code: string }> {
    const pending = (await this.api.listDevices()).devices.find((x) => x.id === deviceId && x.status === 'pending');
    if (!pending) throw new Error('device is not waiting for approval');
    await this.api.claimDevice(deviceId);
    // confirmApproval seals to exactly these keys, the ones the code was computed from.
    this.approving.set(deviceId, pending.keys);
    return { code: enrollmentCodeFor(pending.keys, this.publicKeys()) };
  }

  /**
   * The code for an already-approved device that never accepted its keyring, so the user can
   * compare it with the one that device shows when it joins again.
   */
  async approvalCode(deviceId: string): Promise<{ code: string }> {
    const d = (await this.api.listDevices()).devices.find((x) => x.id === deviceId && x.status === 'authorized');
    if (!d) throw new Error('device is not connected');
    return { code: enrollmentCodeFor(d.keys, this.publicKeys()) };
  }

  /** After the user confirmed the codes match on this device. */
  async confirmApproval(deviceId: string): Promise<void> {
    // Not re-fetched: a server could otherwise swap in its own keys after the codes were compared.
    const keys = this.approving.get(deviceId);
    if (!keys) throw new Error('Tap Approve again to show a fresh code.');
    await this.approve(deviceId, keys);
    this.approving.delete(deviceId);
  }

  /** Seals the keyring to a pending device whose keys were verified (codes or QR pairing). */
  private async approve(deviceId: string, keys: DevicePublicKeys): Promise<void> {
    await this.d.setKeyring(await approveDevice(this.api, this.identity, this.d.getKeyring(), { id: deviceId, keys }));
    const state = await this.api.vaultState();
    await kvRepo(this.d.db).set(VAULT_VERSION, state.version);
    this.showJoinRequests(state.pendingDevices);
    this.emit();
  }

  /** Returns a new recovery key when the removed device had held the old one (show it once). */
  async revoke(deviceId: string): Promise<{ recoveryKey?: string }> {
    const { ring, recoveryKey } = await revokeAndRotate(this.api, this.identity, this.d.getKeyring(), deviceId);
    await this.adoptRotation(ring);
    return recoveryKey ? { recoveryKey } : {};
  }

  /** Replaces the recovery key (lost or exposed); the old one stops working. Show the new one once. */
  async replaceRecoveryKey(): Promise<{ recoveryKey: string }> {
    const { ring, recoveryKey } = await replaceRecoveryKey(this.api, this.identity, this.d.getKeyring());
    await this.adoptRotation(ring);
    return { recoveryKey };
  }

  private async adoptRotation(ring: Keyring): Promise<void> {
    await this.d.setKeyring(ring);
    const state = await this.api.vaultState();
    await kvRepo(this.d.db).set(VAULT_VERSION, state.version);
    // Removing a device that was still waiting clears its request.
    this.showJoinRequests(state.pendingDevices);
    this.emit();
  }

  async rename(deviceId: string, name: string): Promise<void> {
    await this.api.renameDevice(deviceId, name);
    await this.rememberNames({ [deviceId]: name });
  }

  // ── sync scheduling ────────────────────────────────────────────────────────────────────

  /** One sync now (single-flight). Never throws; problems land in the status. */
  sync(): Promise<void> {
    return this.tracked(this.runSync());
  }

  private async runSync(): Promise<void> {
    if (this.unsettled()) return this.settle();
    if (!this.canSync()) return;
    this.update({ sync: { ...this.status.sync, state: 'syncing' } });
    try {
      await this.refreshVault();
      if (this.status.vault !== 'ready') return;
      await this.engine.sync();
      void this.refreshNames();
      this.update({ sync: { state: 'idle', lastSyncAt: this.now(), pending: await outboxRepo(this.d.db).pendingCount() } });
    } catch (error) {
      this.syncFailed(error);
    }
  }

  /**
   * A cheap probe (vault version + sync head, no item transfer when nothing changed) every
   * `intervalMs`, plus a debounced sync after local changes. Desktop runs it always; Android only
   * while the app is on screen.
   */
  startScheduler(intervalMs = 60_000): void {
    this.stopScheduler();
    this.timer = setInterval(() => void this.probe(), intervalMs);
  }

  stopScheduler(): void {
    if (this.timer) clearInterval(this.timer);
    if (this.debounce) clearTimeout(this.debounce);
    this.timer = null;
    this.debounce = null;
  }

  /** Call after any local change (capture, edit, delete); pushes ~2 s later. */
  notifyLocalChange(): void {
    if (!this.canSync()) return;
    if (this.debounce) clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.sync(), 2_000);
  }

  private probe(): Promise<void> {
    return this.tracked(this.runProbe());
  }

  private async runProbe(): Promise<void> {
    if (this.unsettled()) return this.settle();
    if (!this.canSync()) return;
    try {
      const state = await this.api.vaultState();
      this.showJoinRequests(state.pendingDevices);
      const known = (await kvRepo(this.d.db).get<number>(VAULT_VERSION)) ?? 0;
      if (state.version !== known) return void (await this.sync());
      if (await this.engine.syncIfNeeded()) {
        this.update({ sync: { state: 'idle', lastSyncAt: this.now(), pending: await outboxRepo(this.d.db).pendingCount() } });
      }
    } catch (error) {
      this.syncFailed(error);
    }
  }

  /** Only a connected device can approve others; emits only when the list changed. */
  private showJoinRequests(pending: Array<{ id: string; name: string }>): void {
    const next = this.status.deviceStatus === 'authorized' ? pending.filter((d) => d.id !== this.identity.deviceId) : [];
    if (JSON.stringify(next) === JSON.stringify(this.status.joinRequests ?? [])) return;
    this.update({ joinRequests: next });
  }

  /** Sync work running now; sign-out waits for it, or a late write (cursor, pulled items) would land after the wipe. */
  private readonly syncWork = new Set<Promise<void>>();

  private tracked(work: Promise<void>): Promise<void> {
    this.syncWork.add(work);
    return work.finally(() => this.syncWork.delete(work));
  }

  private canSync(): boolean {
    return !this.paused && !!this.session && this.status.vault === 'ready' && this.status.deviceStatus === 'authorized';
  }

  private syncFailed(error: unknown): void {
    if (error instanceof ApiError && error.status === 403) {
      this.update({ deviceStatus: 'revoked', vault: 'removed', sync: { ...this.status.sync, state: 'off', error: 'This device was removed from your account.' } });
      return;
    }
    const offline = error instanceof ApiError && (error.kind === 'network' || error.kind === 'timeout');
    this.d.log.warn('sync failed', { error });
    void outboxRepo(this.d.db).pendingCount().then((pending) =>
      this.update({ sync: { ...this.status.sync, pending, state: this.paused ? 'paused' : offline ? 'offline' : 'error', error: error instanceof Error ? error.message : 'sync failed' } }),
    );
  }

  // ── session ────────────────────────────────────────────────────────────────────────────

  private async accessToken(): Promise<string | null> {
    if (!this.session) return null;
    if (this.session.accessExpiresAt - ACCESS_SKEW_MS < this.now()) await this.refreshSession();
    return this.session?.accessToken ?? null;
  }

  private refreshing: Promise<boolean> | null = null;

  private refreshSession(): Promise<boolean> {
    this.refreshing ??= (async () => {
      if (!this.session) return false;
      // Another process (Android's upload worker) may have rotated the token: adopt it instead of
      // replaying ours, which the server would treat as theft and revoke the session.
      const stored = await this.d.loadSession();
      if (stored && stored.refreshToken !== this.session.refreshToken) {
        this.session = stored;
        if (stored.accessExpiresAt - ACCESS_SKEW_MS > this.now()) return true;
      }
      try {
        if (this.d.renewSession) this.session = await this.d.renewSession(this.session);
        else {
          const auth = await this.api.refresh({ refreshToken: this.session.refreshToken });
          this.session = { ...this.session, name: auth.user.name, refreshToken: auth.refreshToken, accessToken: auth.accessToken, accessExpiresAt: auth.accessExpiresAt };
          await this.d.saveSession(this.session);
        }
        // Renamed on another device.
        if (this.session.name !== this.status.accountName) this.update({ accountName: this.session.name });
        return true;
      } catch (error) {
        this.d.log.warn('session renewal failed', { error });
        if (error instanceof ApiError && error.status === 403) {
          // device_revoked: another device removed this one. Local history stays; sync stops.
          this.update({ deviceStatus: 'revoked', vault: 'removed', sync: { ...this.status.sync, state: 'off', error: 'This device was removed from your account.' } });
        } else if (error instanceof ApiError && error.status === 401) {
          // The refresh token is dead (expired or replayed): the user must sign in again.
          this.session = null;
          await this.d.saveSession(null);
          this.update({ signedIn: false, vault: 'none', sync: { state: 'off', pending: this.status.sync.pending, error: 'Signed out. Please sign in again.' } });
        }
        return false;
      }
    })().finally(() => {
      this.refreshing = null;
    });
    return this.refreshing;
  }

  private publicKeys(): DevicePublicKeys {
    return { boxPublicKey: toB64(this.identity.keys.box.publicKey), signPublicKey: toB64(this.identity.keys.sign.publicKey) };
  }

  private update(patch: Partial<AccountStatus>): void {
    this.status = { ...this.status, ...patch };
    this.emit();
  }

  private emit(): void {
    for (const l of this.listeners) l();
  }
}
