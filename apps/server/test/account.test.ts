import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createKeyring, fromUtf8, generateDeviceKeys, toB64, type Keyring } from '@clipply/crypto';

const fakeKeysFor = () => {
  const k = generateDeviceKeys();
  return { boxPublicKey: toB64(k.box.publicKey), signPublicKey: toB64(k.sign.publicKey) };
};
import { kvRepo, migrate } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';
import { createLogger } from '@clipply/logger';
import { ACCOUNT_DATA_AT_RISK, MAX_SHARE_BYTES, MAX_SHARE_FILE_BYTES } from '@clipply/shared-schemas';
import { AccountController, ClipLibrary, type AccountDeps, type StoredSession } from '@clipply/sync-engine';

import { signParams } from '../src/modules/storage/cloudinary';
import { credentialsFor, startHarness, type Harness } from './helpers';
import { openSharePage } from './sharePage';

let h: Harness;
let server: Server;
let baseUrl: string;
const cloud = new Map<string, Uint8Array>();

beforeAll(async () => {
  h = await startHarness();
  server = createServer(h.app).listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => {
  server?.close();
  await h?.close();
});

async function app(sub: string, name: string, extra: Partial<AccountDeps> = {}) {
  let accountName = sub;
  const db = openTestDb();
  await migrate(db);
  let ring: Keyring = createKeyring();
  let session: StoredSession | null = null;
  let identity = { deviceId: randomUUID(), keys: generateDeviceKeys() };
  const library: ClipLibrary = new ClipLibrary({ db, keyring: () => ring, deviceId: identity.deviceId, now: () => h.clock.now, fetchBlob: (id) => account.engine.fetchBlob(id) });
  const deps: AccountDeps = {
    baseUrl, db, library, identity, now: () => h.clock.now,
    newIdentity: async () => (identity = { deviceId: randomUUID(), keys: generateDeviceKeys() }),
    device: { name, platform: 'ubuntu', appVersion: '0.1.0' },
    getKeyring: () => ring,
    setKeyring: async (r) => void (ring = r),
    loadSession: async () => session,
    saveSession: async (s) => void (session = s),
    uploadBlob: async (_u, f, ct) => {
      cloud.set(f.public_id!, ct);
      return { public_id: f.public_id!, version: 1, bytes: ct.length, signature: signParams({ public_id: f.public_id!, version: 1 }, 'cloud-secret') };
    },
    downloadBlob: async (url) => cloud.get(new URL(url).searchParams.get('public_id')!)!,
    log: createLogger('acct', { sink: () => {} }),
    ...extra,
  };
  const account: AccountController = new AccountController(deps);
  /** The next launch of the app: a new controller over what this device stored. */
  const relaunch = (over: Partial<AccountDeps> = {}) => new AccountController({ ...deps, identity, ...over });
  // As a person would: account name and server password (creating the account first, then joining it).
  const signIn = async () => account.signIn(await credentialsFor(h, accountName));
  return { account, relaunch, library, db, signIn, ring: () => ring, session: () => session, useAccount: (s: string) => void (accountName = s) };
}

/** A controller that never signs in: only its server setting and local state matter. */
const bareDeps = (db: AccountDeps['db'], library: ClipLibrary): AccountDeps => ({
  baseUrl: undefined, db, library, identity: { deviceId: randomUUID(), keys: generateDeviceKeys() },
  device: { name: 'x', platform: 'ubuntu', appVersion: '0' }, getKeyring: createKeyring, setKeyring: async () => {},
  loadSession: async () => null, saveSession: async () => {}, uploadBlob: async () => { throw new Error(); },
  downloadBlob: async () => new Uint8Array(), log: createLogger('x', { sink: () => {} }),
});

describe('AccountController (shared by desktop and Android)', () => {
  it('renews through the platform when it has its own renewal point (Android: shared with the upload worker)', async () => {
    const renewSession = vi.fn(async (held: StoredSession): Promise<StoredSession> => {
      const auth = await phone.account.api.refresh({ refreshToken: held.refreshToken });
      return { ...held, refreshToken: auth.refreshToken, accessToken: auth.accessToken, accessExpiresAt: auth.accessExpiresAt };
    });
    const phone = await app('ivy', 'Phone', { renewSession });
    await phone.signIn();
    const signedIn = phone.session()!;
    h.clock.now = signedIn.accessExpiresAt + 1;
    await phone.library.capture({ type: 'text', text: 'after the access token expired' });
    await phone.account.sync();
    expect(renewSession).toHaveBeenCalledTimes(1);
    expect(renewSession.mock.calls[0]![0].refreshToken).toBe(signedIn.refreshToken);
    expect(phone.account.getStatus()).toMatchObject({ signedIn: true, sync: { state: 'idle', pending: 0 } });
    // The platform stores what it renews; the controller does not write over it.
    expect(phone.session()).toEqual(signedIn);
  });

  it('shares a clip as a link that works in a browser, with formatting dropped, and refuses what is too large', async () => {
    const pc = await app('lena', 'PC');
    const { id: early } = (await pc.library.capture({ type: 'text', text: 'before signing in' }))!;
    await expect(pc.account.shareClip(early)).rejects.toThrow('Sign in first');
    await pc.signIn();

    const { id } = (await pc.library.capture({ type: 'html', html: '<b>আমার</b> ☕ &amp; tea' }))!;
    const { url, expiresAt } = await pc.account.shareClip(id);
    expect(url).toMatch(new RegExp(`^${baseUrl}/v1/share#[\\w-]{22}\\.[\\w-]{43}$`));
    expect(expiresAt).toBe(h.clock.now + 86_400_000);
    const page = await openSharePage(url);
    await page.click('open');
    expect(page.text()).toBe('আমার ☕ & tea');

    const { id: image } = (await pc.library.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) }))!;
    const { id: file } = (await pc.library.capture({ type: 'file', mime: 'text/plain', name: 'a.txt', data: Uint8Array.of(65) }))!;
    const { id: long } = (await pc.library.capture({ type: 'text', text: 'x'.repeat(MAX_SHARE_BYTES + 1) }))!;
    const { id: longest } = (await pc.library.capture({ type: 'text', text: 'x'.repeat(MAX_SHARE_BYTES) }))!;
    const { id: large } = (await pc.library.capture({ type: 'image', mime: 'image/png', data: new Uint8Array(MAX_SHARE_FILE_BYTES + 1) }))!;
    for (const [other, name] of [[image, 'image.png'], [file, 'a.txt']] as const) {
      const link = (await pc.account.shareClip(other)).url;
      expect(link).toMatch(/\.file$/);
      const opened = await openSharePage(link);
      await opened.click('open');
      expect(opened.document.getElementById('save')!.getAttribute('download')).toBe(name);
    }
    await expect(pc.account.shareClip(large)).rejects.toThrow('This image is too large for a secret link. The limit is 3 MB.');
    await expect(pc.account.shareClip(long)).rejects.toThrow('The limit is 256 KB');
    await expect(pc.account.shareClip(longest)).resolves.toBeTruthy();
    // Four links were made and three are used up.
    expect(await h.store.c.shares.countDocuments()).toBe(1);

    // A server from before this feature.
    const old = pc.relaunch({ fetch: async (input, init) => (String(input).endsWith('/v1/share') ? new Response('{"error":"not_found"}', { status: 404 }) : fetch(input, init)) });
    await old.init();
    await expect(old.shareClip(longest)).rejects.toThrow('too old for secret links');
    // One that has text links only: it would refuse the size of a file, not say why.
    const textOnly = pc.relaunch({ fetch: async (input, init) => (String(input).endsWith('/v1/sync/head') ? Response.json({ seq: 0, keyEpoch: 1, features: ['chunks', 'ocr'] }) : fetch(input, init)) });
    await textOnly.init();
    await expect(textOnly.shareClip(file)).rejects.toThrow('too old for secret links to images and files');
  });

  it('runs the whole user journey: sign in, vault, approve a second device, sync, revoke', async () => {
    const laptop = await app('rosa', 'Laptop');
    await laptop.library.capture({ type: 'text', text: 'note from laptop' });
    const first = await laptop.signIn();
    expect(first.recoveryKey).toMatch(/^([0-9A-Z]{5}-){10}[0-9A-Z]{5}$/);
    expect(laptop.account.getStatus()).toMatchObject({ signedIn: true, deviceStatus: 'authorized', vault: 'ready' });
    expect(laptop.ring().roster).toHaveLength(1);

    const phone = await app('rosa', 'Phone');
    await phone.library.capture({ type: 'text', text: 'note from phone' });
    expect(await phone.signIn()).toEqual({});
    expect(phone.account.getStatus()).toMatchObject({ deviceStatus: 'pending', vault: 'needs_enrollment' });
    expect(await phone.account.enrollment()).toBeNull();

    const pending = (await laptop.account.devices()).find((d) => d.status === 'pending')!;
    expect(pending.name).toBe('Phone');
    const { code } = await laptop.account.startApproval(pending.id);
    const onPhone = await phone.account.enrollment();
    expect(onPhone).toEqual({ approverName: 'Laptop', code });
    await expect(phone.account.acceptEnrollment()).rejects.toThrow();
    await laptop.account.confirmApproval(pending.id);
    await phone.account.acceptEnrollment();
    expect(phone.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'ready' });

    await phone.account.sync();
    await laptop.account.sync();
    await phone.account.sync();
    const bodies = async (x: Awaited<ReturnType<typeof app>>) =>
      (await Promise.all(x.library.list().map((v) => x.library.readBody(v.id)))).map(fromUtf8).sort();
    expect(await bodies(laptop)).toEqual(['note from laptop', 'note from phone']);
    expect(await bodies(phone)).toEqual(await bodies(laptop));
    expect(laptop.account.getStatus().sync).toMatchObject({ state: 'idle', pending: 0 });

    // Labels for clips from the other device: never this one's own name, and remembered (read from the database).
    const laptopId = (await laptop.account.devices()).find((d) => d.isThisDevice)!.id;
    expect(await phone.account.deviceNames()).toEqual({ [laptopId]: 'Laptop' });
    expect(await laptop.account.deviceNames()).toEqual({ [pending.id]: 'Phone' });
    await laptop.account.rename(pending.id, 'Pixel');
    expect(await laptop.account.deviceNames()).toEqual({ [pending.id]: 'Pixel' });

    // Access tokens expire after 15 minutes; the controller refreshes transparently.
    h.clock.now += 20 * 60_000;
    await laptop.library.capture({ type: 'text', text: 'after token expiry' });
    await laptop.account.sync();
    expect(laptop.account.getStatus().sync.state).toBe('idle');

    await laptop.account.revoke(pending.id);
    expect(laptop.ring().current).toBe(2);
    await phone.account.sync();
    expect(phone.account.getStatus()).toMatchObject({ vault: 'removed', deviceStatus: 'revoked' });
    h.clock.now -= 20 * 60_000;
  });

  it('finishes setup when the app closed after approval but before "Codes match"', async () => {
    const laptop = await app('uma', 'Laptop');
    await laptop.signIn();
    const phone = await app('uma', 'Phone');
    await phone.signIn();
    const pending = (await laptop.account.devices()).find((d) => d.status === 'pending')!;
    await laptop.account.startApproval(pending.id);
    await laptop.account.confirmApproval(pending.id);

    // Next launch: authorized on the server, but the keyring was never taken. No sync error.
    await phone.account.init();
    expect(phone.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'needs_enrollment' });
    expect(phone.account.getStatus().sync.error).toBeUndefined();
    const { code } = await laptop.account.approvalCode(pending.id);
    expect(await phone.account.enrollment()).toEqual({ approverName: 'Laptop', code, approved: true });
    await phone.account.acceptEnrollment();
    expect(phone.account.getStatus()).toMatchObject({ vault: 'ready' });
    await phone.library.capture({ type: 'text', text: 'after late setup' });
    await phone.account.sync();
    expect(phone.account.getStatus().sync).toMatchObject({ state: 'idle', pending: 0 });
  });

  it('tells a connected device that another one is waiting, and clears it once approved or removed', async () => {
    const desk = await app('lin', 'Desk');
    await desk.signIn();
    expect(desk.account.getStatus().joinRequests ?? []).toEqual([]);

    const phone = await app('lin', 'Phone');
    await phone.signIn();
    expect(phone.account.getStatus().joinRequests ?? []).toEqual([]); // a waiting device cannot approve
    await desk.account.sync(); // what the minute probe, window focus or app resume runs
    const [request] = desk.account.getStatus().joinRequests!;
    expect(request).toMatchObject({ name: 'Phone' });

    await desk.account.startApproval(request!.id);
    await phone.account.enrollment();
    await desk.account.confirmApproval(request!.id);
    expect(desk.account.getStatus().joinRequests).toEqual([]);

    const tablet = await app('lin', 'Tablet');
    await tablet.signIn();
    await desk.account.sync();
    const tabletId = desk.account.getStatus().joinRequests![0]!.id;
    await desk.account.revoke(tabletId);
    expect(desk.account.getStatus().joinRequests).toEqual([]);
  });

  describe('QR pairing', () => {
    // Each test signs in several devices; keep the auth rate limit (30 a minute) out of the way.
    beforeEach(() => void (h.clock.now += 61_000));
    afterAll(() => void (h.clock.now += 61_000));

    const fakeKeys = () => {
      const k = generateDeviceKeys();
      return { boxPublicKey: toB64(k.box.publicKey), signPublicKey: toB64(k.sign.publicKey) };
    };

    it('a connected phone scans the new desktop: no codes to compare', async () => {
      const phone = await app('qa', 'Phone');
      await phone.library.capture({ type: 'text', text: 'from the phone' });
      await phone.signIn();
      const desk = await app('qa', 'Desk');
      await desk.signIn();
      const qr = await desk.account.pairingQr();

      expect(await phone.account.pairWithQr(qr)).toEqual({ name: 'Desk' });
      // The desktop's next poll verifies the phone's proof and joins on its own.
      expect(await desk.account.enrollment()).toMatchObject({ approverName: 'Phone', paired: true });
      expect(desk.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'ready' });
      await desk.account.sync();
      expect(desk.library.list().map((v) => v.preview)).toContain('from the phone');
      expect(phone.ring().roster).toHaveLength(2);
    });

    it('a signed-out desktop shows its QR; the phone that scans it signs it in and connects it, no codes typed', async () => {
      const phone = await app('qs', 'Phone');
      await phone.library.capture({ type: 'text', text: 'from the phone' });
      await phone.signIn();
      const desk = await app('qs', 'Desk');
      const qr = await desk.account.pairingQr();

      expect(await desk.account.signInByQr()).toBe(false); // nobody scanned yet
      const scanned = phone.account.pairWithQr(qr);
      await vi.waitFor(async () => expect(await desk.account.signInByQr()).toBe(true), { timeout: 5_000, interval: 200 });
      expect(await scanned).toEqual({ name: 'Desk' });
      expect(await desk.account.enrollment()).toMatchObject({ approverName: 'Phone', paired: true });
      expect(desk.account.getStatus()).toMatchObject({ signedIn: true, deviceStatus: 'authorized', vault: 'ready' });
      await desk.account.sync();
      expect(desk.library.list().map((v) => v.preview)).toContain('from the phone');
      // The join code in the QR worked once.
      await expect(phone.account.pairWithQr(qr)).rejects.toThrow();
    });

    it('a new phone scans the connected desktop, which approves it while showing its code', async () => {
      const desk = await app('qb', 'Desk');
      await desk.signIn();
      const qr = await desk.account.pairingQr();
      const phone = await app('qb', 'Phone');
      await phone.signIn();

      expect(await desk.account.checkPairing()).toBeNull(); // nobody scanned yet
      expect(await phone.account.pairWithQr(qr)).toEqual({ name: 'Desk' });
      expect(await phone.account.enrollment()).toMatchObject({ approverName: 'Desk', paired: true }); // waiting for Desk
      expect(phone.account.getStatus().vault).toBe('needs_enrollment');
      expect(await desk.account.checkPairing()).toEqual({ name: 'Phone' });
      await phone.account.enrollment();
      expect(phone.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'ready' });
      expect(await desk.account.checkPairing()).toBeNull(); // the code is used up
    });

    it('refuses keys the server substituted for the device in the QR', async () => {
      const phone = await app('qc', 'Phone');
      await phone.signIn();
      const desk = await app('qc', 'Desk');
      await desk.signIn();
      const qr = await desk.account.pairingQr();
      const deskId = qr.split(':')[2]!;
      await h.store.c.devices.updateOne({ _id: deskId }, { $set: { keys: fakeKeys() } });
      await expect(phone.account.pairWithQr(qr)).rejects.toThrow(/do not match the code/);
      expect((await phone.account.devices()).find((d) => d.id === deskId)?.status).toBe('pending');
    });

    it('ignores a proof that was not made with the QR secret', async () => {
      const desk = await app('qd', 'Desk');
      await desk.signIn();
      await desk.account.pairingQr();
      const phone = await app('qd', 'Phone');
      await phone.signIn();
      const deskId = (await phone.account.devices()).find((d) => d.name === 'Desk')!.id;
      // A malicious server (or someone who never saw the screen) names Desk as approver with a made-up proof.
      await phone.account.api.pairDevice({ approverId: deskId, proof: toB64(new Uint8Array(32).fill(7)) });
      expect(await desk.account.checkPairing()).toBeNull();
      expect((await desk.account.devices()).find((d) => d.name === 'Phone')?.status).toBe('pending');
    });

    it('rejects a code from a device in another account', async () => {
      const mine = await app('qe', 'Mine');
      await mine.signIn();
      const theirs = await app('qf', 'Theirs');
      await theirs.signIn();
      const stranger = await app('qf', 'Stranger');
      await stranger.signIn();
      await expect(mine.account.pairWithQr(await stranger.account.pairingQr())).rejects.toThrow(/not from a device waiting/);
      await expect(mine.account.pairWithQr('hello')).rejects.toThrow(/not a Clipply pairing code/);
    });
  });

  it('approves the exact keys the codes were compared for, even if the server swaps them afterwards', async () => {
    const desk = await app('qg', 'Desk');
    await desk.signIn();
    const phone = await app('qg', 'Phone');
    await phone.signIn();
    const p = (await desk.account.devices()).find((d) => d.status === 'pending')!;
    await desk.account.startApproval(p.id);
    await phone.account.enrollment();
    await h.store.c.devices.updateOne({ _id: p.id }, { $set: { keys: fakeKeysFor() } });
    await desk.account.confirmApproval(p.id);
    // Sealed to the phone's real keys, so the phone can open it.
    await phone.account.acceptEnrollment();
    expect(phone.account.getStatus()).toMatchObject({ vault: 'ready' });
  });

  const joinVia = async (approver: Awaited<ReturnType<typeof app>>, sub: string, name: string) => {
    const x = await app(sub, name);
    await x.signIn();
    const p = (await approver.account.devices()).find((d) => d.status === 'pending')!;
    await approver.account.startApproval(p.id);
    await x.account.enrollment();
    await approver.account.confirmApproval(p.id);
    await x.account.acceptEnrollment();
    return x;
  };

  it('catches up by itself when the roster moved on by more than one step while this device was away', async () => {
    const desk = await app('ines', 'Desk');
    await desk.signIn();
    const phone = await joinVia(desk, 'ines', 'Phone');
    const tablet = await joinVia(phone, 'ines', 'Tablet'); // signed by Phone: Desk still trusts it
    await joinVia(tablet, 'ines', 'Laptop'); // signed by Tablet: unknown to Desk until it replays the Tablet step

    await desk.account.init();
    expect(desk.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'ready' });
    await desk.account.sync();
    expect(desk.account.getStatus()).toMatchObject({ vault: 'ready', sync: { state: 'idle', pending: 0 } });
    expect(desk.ring().roster).toHaveLength(4);
  });

  it('keeps an old device connected after a reinstalled phone recovers and removes its old entry', async () => {
    const desk = await app('jo', 'Desk');
    const { recoveryKey } = await desk.signIn();
    const oldPhone = await joinVia(desk, 'jo', 'Phone');
    const oldPhoneId = (await desk.account.devices()).find((d) => d.name === 'Phone')!.id;
    void oldPhone;

    // Desk is closed. The reinstalled phone recovers (signed by the recovery key), then removes its
    // old entry (a rotation signed by the new phone, which Desk has never seen).
    const newPhone = await app('jo', 'Phone');
    await newPhone.signIn();
    await newPhone.account.recover(recoveryKey!);
    await newPhone.account.revoke(oldPhoneId);
    await newPhone.library.capture({ type: 'text', text: 'after reinstall' });
    await newPhone.account.sync();

    await desk.account.init();
    expect(desk.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'ready' });
    expect(desk.ring().current).toBe(2);
    expect(desk.ring().roster!.map((r) => r.id)).not.toContain(oldPhoneId);
    await desk.account.sync();
    expect(desk.library.list().map((v) => v.preview)).toContain('after reinstall');
  });

  it('re-joins with codes when the missed history is gone, and says why', async () => {
    const desk = await app('kai', 'Desk');
    await desk.signIn();
    const phone = await joinVia(desk, 'kai', 'Phone');
    const tablet = await joinVia(phone, 'kai', 'Tablet');
    await joinVia(tablet, 'kai', 'Laptop');
    const deskId = (await tablet.account.devices()).find((d) => d.name === 'Desk')!.id;
    await h.store.c.envelopeHistory.deleteMany({ deviceId: deskId });

    await desk.account.init();
    expect(desk.account.getStatus()).toMatchObject({ deviceStatus: 'authorized', vault: 'needs_enrollment' });
    const { code } = await tablet.account.approvalCode(deskId);
    expect(await desk.account.enrollment()).toEqual({ approverName: 'Tablet', code, approved: true, rejoin: true });
    await desk.account.acceptEnrollment();
    await desk.account.sync();
    expect(desk.account.getStatus()).toMatchObject({ vault: 'ready', sync: { state: 'idle', pending: 0 } });
    expect(desk.ring().roster).toHaveLength(4);
  });

  it('a removed device signs out and back in as a new device', async () => {
    const laptop = await app('vera', 'Laptop');
    await laptop.signIn();
    const phone = await app('vera', 'Phone');
    await phone.library.capture({ type: 'text', text: 'old phone note' });
    await phone.signIn();
    const first = (await laptop.account.devices()).find((d) => d.status === 'pending')!;
    await laptop.account.startApproval(first.id);
    await phone.account.enrollment();
    await laptop.account.confirmApproval(first.id);
    await phone.account.acceptEnrollment();
    await laptop.account.revoke(first.id);
    await phone.account.sync();
    expect(phone.account.getStatus().vault).toBe('removed');

    await phone.account.signOut();
    expect(phone.library.list()).toHaveLength(0);
    await phone.signIn();
    expect(phone.account.getStatus()).toMatchObject({ deviceStatus: 'pending', vault: 'needs_enrollment' });
    const devices = await laptop.account.devices();
    const second = devices.find((d) => d.status === 'pending')!;
    expect(second.id).not.toBe(first.id);
    expect(devices.find((d) => d.id === first.id)?.status).toBe('revoked');

    const { code } = await laptop.account.startApproval(second.id);
    expect(await phone.account.enrollment()).toEqual({ approverName: 'Laptop', code });
    await laptop.account.confirmApproval(second.id);
    await phone.account.acceptEnrollment();
    await phone.account.sync();
    expect(phone.account.getStatus()).toMatchObject({ vault: 'ready', sync: { state: 'idle', pending: 0 } });
  });

  it('sign-out waits for a sync in flight, so the next account pulls its whole history', async () => {
    const phone = await app('race', 'Phone');
    await phone.library.capture({ type: 'text', text: 'phone note' });
    await phone.signIn();
    let slowPulls = false;
    const desk = await app('race', 'Desk', {
      fetch: async (input, init) => {
        // The pull is already on its way when sign-out starts, and answers only after the wipe.
        if (slowPulls && String(input).includes('/v1/sync/pull')) await new Promise((r) => setTimeout(r, 600));
        if (slowPulls && String(input).includes('/v1/auth/logout')) await new Promise((r) => setTimeout(r, 200));
        return fetch(input, init);
      },
    });
    await desk.signIn();
    await phone.account.pairWithQr(await desk.account.pairingQr());
    await desk.account.enrollment();
    await desk.account.sync();
    expect(desk.library.list().map((v) => v.preview)).toEqual(['phone note']);

    // A sync still running when the person signs out must not write its cursor back after the wipe.
    slowPulls = true;
    const inFlight = desk.account.sync();
    await vi.waitFor(() => expect(desk.account.getStatus().sync.state).toBe('syncing'));
    await new Promise((r) => setTimeout(r, 100));
    await desk.account.signOut();
    await inFlight;
    expect(await kvRepo(desk.db).get<number>('sync.cursor')).toBe(0);

    await desk.signIn();
    await phone.account.pairWithQr(await desk.account.pairingQr());
    await desk.account.enrollment();
    await desk.account.sync();
    expect(desk.library.list().map((v) => v.preview)).toEqual(['phone note']);
  });

  it('sign-out wipes this device only; another account then starts clean', async () => {
    const pc = await app('sam', 'PC');
    const { recoveryKey } = await pc.signIn();
    await pc.library.capture({ type: 'text', text: 'sam secret' });
    await pc.account.sync();
    const saved = pc.session();
    const oldRing = pc.ring();

    await pc.account.signOut();
    expect(pc.account.getStatus()).toMatchObject({ signedIn: false, vault: 'none' });
    expect(pc.library.list()).toHaveLength(0);
    expect(pc.ring()).not.toBe(oldRing);
    // The old refresh token is revoked server-side.
    await expect(pc.account.api.refresh({ refreshToken: saved!.refreshToken })).rejects.toMatchObject({ status: 401 });

    // A different account on the same device: no device_id_taken, nothing of sam's carried over.
    pc.useAccount('nora');
    await pc.signIn();
    await pc.account.sync();
    expect(pc.account.getStatus()).toMatchObject({ signedIn: true, accountName: 'nora', vault: 'ready', sync: { pending: 0 } });
    expect(pc.library.list()).toHaveLength(0);

    // Sam's synced clip is still in sam's account.
    const phone = await app('sam', 'Phone');
    await phone.signIn();
    await phone.account.recover(recoveryKey!);
    await phone.account.sync();
    const [only] = phone.library.list();
    expect(fromUtf8(await phone.library.readBody(only!.id))).toBe('sam secret');
  });

  it('pauses and resumes sync per device', async () => {
    const pc = await app('tess', 'PC');
    await pc.signIn();
    await pc.account.setSyncPaused(true);
    expect(pc.account.getStatus().sync.state).toBe('paused');
    await pc.library.capture({ type: 'text', text: 'while paused' });
    await pc.account.sync();
    expect((await pc.account.api.pull(0)).changes).toHaveLength(0);

    await pc.account.setSyncPaused(false);
    expect(pc.account.getStatus().sync).toMatchObject({ state: 'idle', pending: 0 });
    expect((await pc.account.api.pull(0)).changes).toHaveLength(1);
  });

  it('leaves earlier installs of this device out of the other devices, but not a connected device of the same name', async () => {
    h.clock.now += 61_000; // past the sign-in rate limit window
    const first = await app('same-names', 'Laptop');
    await first.signIn();
    const join = async () => {
      const next = await app('same-names', 'Laptop');
      await next.signIn();
      const pending = (await first.account.devices()).find((d) => d.status === 'pending')!;
      await first.account.startApproval(pending.id);
      await next.account.enrollment();
      await first.account.confirmApproval(pending.id);
      await next.account.acceptEnrollment();
      await next.account.devices();
      return { ...next, id: pending.id };
    };
    const firstId = (await first.account.devices())[0]!.id;
    const old = await join();
    expect(await first.account.deviceNames()).toEqual({ [old.id]: 'Laptop' });
    await first.account.revoke(old.id);
    expect(await first.account.deviceNames()).toEqual({});
    const reinstalled = await join();
    expect(await reinstalled.account.deviceNames()).toEqual({ [firstId]: 'Laptop' });
  });

  it('renames the account: everything keeps working, the other devices learn it, and it is the name to sign in with', async () => {
    h.clock.now += 61_000; // past the sign-in rate limit window
    const desk = await app('old-name', 'Desk');
    await desk.signIn();
    const phone = await app('old-name', 'Phone');
    await phone.signIn();
    const other = await app('somebody', 'Other');
    await other.signIn();

    // A waiting device cannot rename, and a taken name is refused in any case and spacing.
    await expect(phone.account.renameAccount('mine now')).rejects.toThrow('device_not_authorized');
    await expect(desk.account.renameAccount(' SomeBody ')).rejects.toThrow('account_name_in_use');
    expect(desk.account.getStatus().accountName).toBe('old-name');

    await desk.account.renameAccount(' New Name ');
    expect(desk.account.getStatus()).toMatchObject({ signedIn: true, accountName: 'New Name', vault: 'ready' });
    expect(desk.session()!.name).toBe('New Name');
    await desk.library.capture({ type: 'text', text: 'after the rename' });
    await desk.account.sync();
    expect(desk.account.getStatus().sync).toMatchObject({ state: 'idle', pending: 0 });

    h.clock.now += 16 * 60_000;
    await phone.account.devices();
    expect(phone.account.getStatus().accountName).toBe('New Name');

    const { password } = await credentialsFor(h, 'somebody') as { password: string };
    const tablet = await app('x', 'Tablet');
    await expect(tablet.account.signIn({ name: 'old-name', password, create: false })).rejects.toThrow('unknown_account');
    await tablet.account.signIn({ name: 'new name', password, create: false });
    expect(tablet.account.getStatus().accountName).toBe('New Name');
  });

  it('shows which devices are active: any request counts, for a few minutes', async () => {
    h.clock.now += 61_000; // past the sign-in rate limit window
    const desk = await app('active-now', 'Desk');
    await desk.signIn();
    const phone = await app('active-now', 'Phone');
    await phone.signIn();
    const active = async () => Object.fromEntries((await desk.account.devices()).map((d) => [d.name, d.active]));
    expect(await active()).toEqual({ Desk: true, Phone: true });

    const phoneSeen = h.clock.now;
    h.clock.now += 3 * 60_000;
    expect(await active()).toEqual({ Desk: true, Phone: false });
    expect((await desk.account.devices()).find((d) => d.name === 'Phone')?.lastSeenAt).toBe(phoneSeen);

    // What the scheduler asks every minute, with nothing to sync.
    await phone.account.api.vaultState();
    expect(await active()).toEqual({ Desk: true, Phone: true });

    // A removed device was just here, but it is not active.
    const phoneId = (await desk.account.devices()).find((d) => d.name === 'Phone')!.id;
    await desk.account.revoke(phoneId);
    expect(await active()).toEqual({ Desk: true, Phone: false });
  });

  describe('launched without network', () => {
    // Past the sign-in rate limit window.
    beforeEach(() => void (h.clock.now += 61_000));
    afterAll(() => void (h.clock.now += 61_000));

    /** A network that can be switched off, as when a phone's mobile data is not up yet at launch. */
    const flakyNetwork = () => {
      const net = { up: false, fetch: (async (input, init) => {
        if (!net.up) throw new TypeError('Failed to fetch');
        return fetch(input, init);
      }) as typeof fetch };
      return net;
    };

    it('a connected device launched without network shows as connected and syncs once the network is back', async () => {
      const desk = await app('offline-connected', 'Desk');
      await desk.signIn();
      const phone = await joinVia(desk, 'offline-connected', 'Phone');
      await desk.library.capture({ type: 'text', text: 'from the desk' });
      await desk.account.sync();

      const net = flakyNetwork();
      const launched = phone.relaunch({ fetch: net.fetch });
      await launched.init();
      await vi.waitFor(() => expect(launched.getStatus()).toMatchObject({ signedIn: true, vault: 'ready', sync: { state: 'offline' } }));

      net.up = true;
      await launched.sync();
      expect(launched.getStatus().sync.state).toBe('idle');
      expect(phone.library.list().map((v) => v.preview)).toContain('from the desk');
    });

    it('a device still joining, launched without network, finds its place on the next try', async () => {
      const desk = await app('offline-joining', 'Desk');
      await desk.signIn();
      const phone = await app('offline-joining', 'Phone');
      await phone.signIn();

      const net = flakyNetwork();
      const launched = phone.relaunch({ fetch: net.fetch });
      await launched.init();
      expect(launched.getStatus()).toMatchObject({ signedIn: true, vault: 'none' });

      net.up = true;
      await launched.sync();
      expect(launched.getStatus()).toMatchObject({ deviceStatus: 'pending', vault: 'needs_enrollment' });
    });

    it('stays paused when launched without network', async () => {
      const pc = await app('offline-paused', 'PC');
      await pc.signIn();
      await pc.account.setSyncPaused(true);
      const launched = pc.relaunch({ fetch: flakyNetwork().fetch });
      await launched.init();
      await new Promise((r) => setTimeout(r, 50));
      expect(launched.getStatus()).toMatchObject({ vault: 'ready', sync: { state: 'paused' } });
    });
  });

  it('stays signed in when the answer to a session renewal is lost', async () => {
    h.clock.now += 61_000; // past the sign-in rate limit window
    let lost = 0;
    const phone = await app('lost-renewal', 'Phone', {
      fetch: async (input, init) => {
        const res = await fetch(input, init);
        if (String(input).endsWith('/v1/auth/refresh') && lost++ === 0) throw new TypeError('Failed to fetch');
        return res;
      },
    });
    await phone.signIn();
    h.clock.now = phone.session()!.accessExpiresAt + 1;
    await phone.library.capture({ type: 'text', text: 'on a bad connection' });
    await phone.account.sync();
    expect(lost).toBe(2);
    expect(phone.account.getStatus()).toMatchObject({ signedIn: true, sync: { state: 'idle', pending: 0 } });
  });

  it('stays inert until a server address is set', async () => {
    const db = openTestDb();
    await migrate(db);
    const offline = new AccountController(bareDeps(db, {} as ClipLibrary));
    await offline.init();
    expect(offline.getStatus()).toMatchObject({ configured: false, signedIn: false });
    await expect(offline.signIn({ code: 'ABCDE-FGHJK-MNPQR-STVWX' })).rejects.toThrow(/server address/);
  });

  it('lets a signed-out device choose its server, and clears what it held for the previous one', async () => {
    const pc = await app('server-chooser', 'PC', { baseUrl: undefined });
    await pc.account.init();
    expect(pc.account.getStatus()).toMatchObject({ configured: false });
    await expect(pc.account.setServerUrl('clipply')).rejects.toThrow(/full server address/);
    await expect(pc.account.setServerUrl('http://clipply.example.com')).rejects.toThrow(/https:\/\//);
    await expect(pc.account.setServerUrl(`${baseUrl}/?x=1`)).rejects.toThrow(/without a login/);
    await expect(pc.account.setServerUrl(`${baseUrl}/clipply`)).rejects.toThrow(/without a path/);
    await expect(pc.account.setServerUrl('http://127.0.0.1:9')).rejects.toThrow(/No Clipply server answered/);

    await pc.account.setServerUrl(`${baseUrl}/`);
    expect(pc.account.getStatus()).toMatchObject({ configured: true, serverUrl: baseUrl });
    await pc.signIn();
    await pc.library.capture({ type: 'text', text: 'synced to the first server' });
    await pc.account.sync();
    const other = baseUrl.replace('127.0.0.1', 'localhost');
    await expect(pc.account.setServerUrl(other)).rejects.toThrow(/Sign out/);

    // Restarted without its session (it ran out): the saved address is back, and the cursor and keys still belong to it.
    // (The first controller shares this database in the test only; paused, its timer cannot pull the clip back.)
    await pc.account.setSyncPaused(true);
    const restarted = new AccountController(bareDeps(pc.db, pc.library));
    await restarted.init();
    expect(restarted.getServerUrl()).toBe(baseUrl);
    expect(pc.library.list()).toHaveLength(1);
    // Without a session that works there, the new server does not know this account: nothing goes without consent.
    await expect(restarted.setServerUrl(other)).rejects.toThrow(ACCOUNT_DATA_AT_RISK);
    expect(pc.library.list()).toHaveLength(1);
    await restarted.setServerUrl(other, true);
    expect(pc.library.list()).toHaveLength(0);
    expect(restarted.getStatus()).toMatchObject({ configured: true, serverUrl: other, signedIn: false });

    await restarted.setServerUrl(null);
    expect(restarted.getStatus()).toMatchObject({ configured: false, serverUrl: undefined });
  });

  it('keeps everything when the stored session works at the address entered (an update dropped the default server)', async () => {
    const pc = await app('server-keeper', 'PC', { baseUrl: undefined });
    await pc.account.init();
    await pc.account.setServerUrl(baseUrl);
    await pc.signIn();
    await pc.library.capture({ type: 'text', text: 'kept across the update' });
    await pc.account.sync();
    await pc.account.setSyncPaused(true);

    // The updated app knows no server: no saved address, and no default in this build.
    await kvRepo(pc.db).set('server.url', null);
    let saved = pc.session();
    const updated = new AccountController({ ...bareDeps(pc.db, pc.library), loadSession: async () => saved, saveSession: async (s) => void (saved = s) });
    await updated.init();
    expect(updated.getStatus()).toMatchObject({ configured: false, signedIn: false });

    await updated.setServerUrl(baseUrl);
    expect(updated.getStatus()).toMatchObject({ configured: true, signedIn: true, accountName: 'server-keeper' });
    expect(pc.library.list()).toHaveLength(1);
    expect(saved!.refreshToken).not.toBe(pc.session()!.refreshToken);
  });
});
