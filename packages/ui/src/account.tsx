import { useCallback, useEffect, useMemo, useState, type ComponentType, type ReactNode } from 'react';
import { CloudOff, KeyRound, Laptop, LogOut, Pause, Play, QrCode, RefreshCw, ScanLine, ShieldCheck, Smartphone, Trash, UserRound, type LucideProps } from 'lucide-react';
import qrcode from 'qrcode-generator';
import type { SignInInput } from '@clipply/shared-schemas';
import type { AccountStatus, DeviceInfo } from '@clipply/sync-engine';

import { RenameButton, RenameForm, rowButton } from './rename';
import { buttonClass, Segmented, SettingsSection } from './settings';
import { Spinner } from './components';
import { formatRelative } from './time';
import { busyClick } from './hooks';
import { useAccountStatus } from './accountStatus';
import { ServerDialog } from './server';
import { errorText, friendlyError } from './errors';

/** Platform bridge for account, vault and device management (desktop: IPC; Android: in-WebView). */
export interface AccountClient {
  status(): Promise<AccountStatus>;
  onStatus(cb: () => void): () => void;
  /** With the account name and server password (creating the account, or adding this device), or a join code. */
  signIn(how: SignInInput): Promise<{ recoveryKey?: string }>;
  /** A connected device's one-time code for a new device to sign in with (15 minutes). */
  joinCode(): Promise<{ code: string; expiresAt: number }>;
  signOut(): Promise<void>;
  /** For every device of the account; it is also the name to sign in with. */
  renameAccount(name: string): Promise<void>;
  syncNow(): Promise<void>;
  /** `approved`: the server already authorized this device; only the codes are left to compare. */
  /** `rejoin`: this device was connected but missed too many device-list changes to verify the new key itself. */
  /** `paired`: matched by QR code; nothing to compare, the device joins on its own. */
  enrollment(): Promise<{ approverName: string; code: string; approved?: boolean; rejoin?: boolean; paired?: boolean } | null>;
  /** Text of a fresh pairing QR code for this device (each valid 10 minutes). */
  pairingQr(): Promise<string>;
  /** Polled while a connected device shows its QR: the device it just approved, if one scanned it. */
  checkPairing(): Promise<{ name: string } | null>;
  /** Polled while this signed-out device shows its pairing QR: true once a connected device scanned it and this device signed in. */
  signInByQr(): Promise<boolean>;
  /** Where a camera is available (Android): scan another device's QR and pair; null when cancelled. */
  scanPairing?: () => Promise<{ name: string } | null>;
  acceptEnrollment(): Promise<void>;
  recover(recoveryKey: string): Promise<void>;
  devices(): Promise<DeviceInfo[]>;
  /** Names of the other devices by id, remembered on this device (works offline). */
  deviceNames(): Promise<Record<string, string>>;
  startApproval(deviceId: string): Promise<{ code: string }>;
  /** For an approved device that never accepted its keyring and is joining again. */
  approvalCode(deviceId: string): Promise<{ code: string }>;
  confirmApproval(deviceId: string): Promise<void>;
  /** Resolves with a new recovery key when the removed device had held the old one. */
  revoke(deviceId: string): Promise<{ recoveryKey?: string }>;
  rename(deviceId: string, name: string): Promise<void>;
  replaceRecoveryKey(): Promise<{ recoveryKey: string }>;
  setSyncPaused(paused: boolean): Promise<void>;
  /**
   * Signed out only; null goes back to this build's default. Rejects with ACCOUNT_DATA_AT_RISK when the
   * change would delete this device's history and keys (ask, then retry with `discardAccountData`),
   * otherwise with a message for people.
   */
  setServerUrl(url: string | null, discardAccountData?: boolean): Promise<void>;
}

/** Plain-language error for people; raw server codes stay out of the UI (errors.ts). */
const message = friendlyError;

/** Names for "from <device>" labels; follows renames and devices that join. */
export function useDeviceNames(account: AccountClient): Record<string, string> {
  const [names, setNames] = useState<Record<string, string>>({});
  useEffect(() => {
    let alive = true;
    const load = (): void =>
      void account.deviceNames().then(
        // Status updates are frequent; the list only redraws when a name changed.
        (n) => alive && setNames((old) => (JSON.stringify(old) === JSON.stringify(n) ? old : n)),
        () => undefined,
      );
    load();
    const off = account.onStatus(load);
    return () => {
      alive = false;
      off();
    };
  }, [account]);
  return names;
}

function Card({ children }: { children: ReactNode }) {
  return <section className="space-y-4 rounded-2xl bg-raised p-4 shadow-card ring-1 ring-line/60 sm:p-5">{children}</section>;
}

/** A whole-row button inside a grouped list: icon tile, label, optional hint. */
function ActionRow(props: { icon: ComponentType<LucideProps>; label: string; hint?: string; onClick: () => void; tone?: 'danger'; busy?: boolean; pressed?: boolean }) {
  const Icon = props.icon;
  const danger = props.tone === 'danger';
  return (
    <button
      type="button"
      {...busyClick(!!props.busy, props.onClick)}
      {...(props.pressed !== undefined ? { 'aria-pressed': props.pressed } : {})}
      className="flex w-full items-center gap-3.5 text-left transition-colors hover:bg-surface/70 aria-disabled:opacity-50"
    >
      <span aria-hidden className={`flex size-10 shrink-0 items-center justify-center rounded-xl ${danger ? 'bg-danger/10 text-danger' : 'bg-surface text-muted'}`}>
        <Icon className="size-5" />
      </span>
      <span className="min-w-0 flex-1">
        <span className={`block text-sm font-medium ${danger ? 'text-danger' : 'text-ink'}`}>{props.label}</span>
        {props.hint && <span className="mt-0.5 block text-xs text-muted">{props.hint}</span>}
      </span>
    </button>
  );
}

function Button(props: { onClick: () => void; children: ReactNode; tone?: 'primary' | 'danger' | 'plain'; disabled?: boolean; busy?: boolean }) {
  const tone = props.tone ?? 'plain';
  return (
    <button
      type="button"
      {...busyClick(!!props.busy, props.onClick)}
      disabled={props.disabled}
      className={buttonClass[tone]}
    >
      {props.children}
    </button>
  );
}

/** The 12-digit enrollment code, large and grouped for comparison across two screens. */
function Code({ code, long }: { code: string; long?: boolean }) {
  const size = long ? 'text-lg tracking-wider break-all' : 'text-2xl tracking-[0.2em]';
  return <p aria-label={`Code ${code}`} className={`text-center font-mono text-accent ${size}`}>{code}</p>;
}

/** Shown once after the vault is created. No copy button: copying would put the key into clipboard history. */
/** Crockford base32 reads O as 0 and I/L as 1, like the recovery-key parser does. */
const crockford = (s: string): string => s.toUpperCase().replace(/[\s-]/g, '').replace(/[IL]/g, '1').replace(/O/g, '0');

function RecoveryKeyNotice({ recoveryKey, replaced, onDone }: { recoveryKey: string; replaced: boolean; onDone: () => void }) {
  const lastGroup = crockford(recoveryKey.split('-').at(-1)!);
  const [typed, setTyped] = useState('');
  return (
    <div role="dialog" aria-modal="true" aria-label="Your recovery key" className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-6">
      <div className="max-w-lg space-y-4 rounded-2xl border border-line bg-surface p-6">
        <h2 className="flex items-center gap-2 text-lg font-medium"><KeyRound aria-hidden className="size-5 text-accent" /> Save your {replaced ? 'new ' : ''}recovery key</h2>
        <p className="text-sm text-muted">
          This is the only way to open your encrypted history if you lose all your devices. Clipply and its server cannot recover it.
          Write it down and keep it somewhere safe. It is shown only once.{replaced && ' Your previous recovery key no longer works.'}
        </p>
        <p className="rounded-lg bg-raised p-3 text-center font-mono text-sm break-all select-all">{recoveryKey}</p>
        <label className="block text-sm">
          Type the last group (<span className="text-muted">5 characters</span>) to confirm you saved it
          <input value={typed} onChange={(e) => setTyped(e.target.value)} className="mt-1 w-full rounded-lg border border-line bg-raised px-2 py-1 font-mono uppercase" />
        </label>
        <Button tone="primary" disabled={crockford(typed) !== lastGroup} onClick={onDone}>I saved my recovery key</Button>
      </div>
    </div>
  );
}

function Enrollment({ account }: { account: AccountClient }) {
  const [pending, setPending] = useState<{ approverName: string; code: string; approved?: boolean; rejoin?: boolean; paired?: boolean } | null>(null);
  const [mode, setMode] = useState<'device' | 'recovery'>('device');
  const [key, setKey] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (mode !== 'device') return;
    let alive = true;
    // Polls only while this screen is open, waiting for another device to start the approval.
    const tick = (): void => void account.enrollment().then((p) => alive && setPending(p), () => {});
    tick();
    const t = setInterval(tick, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [account, mode]);

  const run = async (fn: () => Promise<void>): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card>
      <h2 className="text-base font-semibold text-ink">Connect this device to your encrypted history</h2>
      <Segmented label="How to connect" value={mode} onChange={setMode} options={[{ value: 'device', label: 'Another device' }, { value: 'recovery', label: 'Recovery key' }]} />
      {mode === 'device' ? (
        pending?.paired ? (
          <p role="status" className="flex items-center gap-2 text-sm text-muted">
            <Spinner /> Connecting to {pending.approverName}…
          </p>
        ) : pending ? (
          <div className="space-y-3">
            <p className="text-sm text-muted">
              {pending.rejoin
                ? <>Your device list changed while this device was offline, and it can no longer check the new encryption key by itself. On {pending.approverName}, open Devices and tap Show code next to this device. Check that it shows the same code:</>
                : pending.approved
                ? <>{pending.approverName} approved this device, but setup did not finish. On {pending.approverName}, open Devices and tap Show code next to this device. Check that it shows the same code:</>
                : <>{pending.approverName} is approving this device. Check that it shows the same code:</>}
            </p>
            <Code code={pending.code} />
            <p className="text-xs text-muted">If the codes differ, do not continue — someone may be intercepting the connection.</p>
            <Button tone="primary" busy={busy} onClick={() => void run(() => account.acceptEnrollment())}>
              <ShieldCheck aria-hidden className="size-4" /> Codes match
            </Button>
          </div>
        ) : (
          <div className="space-y-3">
            <p className="text-sm text-muted">Signed in. Last step: a connected device shares your encryption keys with this one. {SCAN_STEPS}</p>
            <PairingQr account={account} />
            {account.scanPairing && (
              <Button busy={busy} onClick={() => void run(async () => void (await account.scanPairing!()))}>
                <ScanLine aria-hidden className="size-4" /> Scan the other device's code instead
              </Button>
            )}
            <p className="text-xs text-muted">No camera? Open Clipply on a connected device: it asks you to approve this one, and you compare a code instead. Waiting…</p>
          </div>
        )
      ) : (
        <div className="space-y-2">
          <input
            aria-label="Recovery key"
            value={key}
            onChange={(e) => setKey(e.target.value)}
            placeholder="XXXXX-XXXXX-…"
            className="w-full rounded-lg border border-line bg-surface px-2 py-1.5 font-mono text-sm uppercase"
          />
          <Button tone="primary" busy={busy} disabled={key.trim().length < 50} onClick={() => void run(() => account.recover(key))}>Recover</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </Card>
  );
}

/** When the device was last here; older servers do not say whether it is active. */
function activityText(device: DeviceInfo, now: number): string {
  if (device.active) return 'Active now';
  if (device.active === false) return `Last active ${formatRelative(Math.max(device.lastSeenAt, device.lastSyncAt ?? 0), now)}`;
  return device.lastSyncAt !== undefined ? `Synced ${formatRelative(device.lastSyncAt, now)}` : `Seen ${formatRelative(device.lastSeenAt, now)}`;
}

function DeviceRow(props: { device: DeviceInfo; account: AccountClient; onChanged: () => void; onRecoveryKey: (key: string) => void; canManage: boolean }) {
  const { device, account, onChanged, canManage } = props;
  const [code, setCode] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState<string | null>(null);
  const [renaming, setRenaming] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const Icon = device.platform === 'android' ? Smartphone : Laptop;
  const pending = device.status === 'pending';
  const run = (fn: () => Promise<unknown>) => (): void => {
    setError(null);
    fn().then(onChanged, (e: unknown) => setError(message(e)));
  };
  const now = Date.now();

  return (
    <div className="space-y-3">
      <div className="flex items-center gap-3.5">
        <span aria-hidden className={`flex size-9 shrink-0 items-center justify-center rounded-lg ${pending ? 'bg-accent/10 text-accent' : 'bg-surface text-muted'}`}>
          <Icon className="size-5" />
        </span>
        <div className="min-w-0 flex-1">
          {renaming ? (
            <RenameForm
              label="Device name"
              name={device.name}
              onCancel={() => setRenaming(false)}
              onSave={(name) => {
                setRenaming(false);
                run(() => account.rename(device.id, name))();
              }}
            />
          ) : (
            <p className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <span className="text-[0.9375rem] font-medium break-words text-ink">{device.name}</span>
              {device.isThisDevice && <span className="text-xs text-muted">This device</span>}
            </p>
          )}
          <p className={`mt-0.5 flex items-center gap-1.5 text-xs ${pending ? 'font-medium text-accent' : device.active ? 'text-ink' : 'text-muted'}`}>
            {device.active && !pending && <span aria-hidden className="size-2 shrink-0 rounded-full bg-accent" />}
            {pending ? 'Waiting for approval' : activityText(device, now)}
          </p>
        </div>
        {!renaming && (
          <div className="flex shrink-0 items-center">
            <RenameButton name={device.name} onClick={() => setRenaming(true)} />
            {canManage && device.status === 'authorized' && !device.isThisDevice && (
              <button
                type="button"
                aria-label={`Remove ${device.name}`}
                title="Remove"
                onClick={() => {
                  if (window.confirm(`Remove ${device.name}? It loses access immediately, and the encryption key is rotated so it cannot read anything copied from now on.`)) run(() => account.revoke(device.id).then((r) => r.recoveryKey && props.onRecoveryKey(r.recoveryKey)))();
                }}
                className={`${rowButton} hover:bg-danger/10 hover:text-danger`}
              >
                <Trash aria-hidden className="size-4" />
              </button>
            )}
          </div>
        )}
      </div>
      <div className="flex flex-wrap gap-2 pl-[3.375rem] empty:hidden">
        {canManage && pending && !code && (
          <Button tone="primary" onClick={() => void account.startApproval(device.id).then((r) => setCode(r.code), (e: unknown) => setError(message(e)))}>
            <ShieldCheck aria-hidden className="size-4" /> Approve
          </Button>
        )}
        {canManage && device.status === 'authorized' && !device.isThisDevice && device.lastSyncAt === undefined && !joinCode && (
          <Button onClick={() => void account.approvalCode(device.id).then((r) => setJoinCode(r.code), (e: unknown) => setError(message(e)))}>
            <ShieldCheck aria-hidden className="size-4" /> Show code
          </Button>
        )}
      </div>
      {code && (
        <div className="space-y-3 rounded-xl bg-surface p-4">
          <p className="text-sm text-muted">Check that {device.name} shows the same code:</p>
          <Code code={code} />
          <div className="flex flex-wrap gap-2">
            <Button tone="primary" onClick={() => { setCode(null); run(() => account.confirmApproval(device.id))(); }}>
              <ShieldCheck aria-hidden className="size-4" /> Codes match, approve
            </Button>
            <Button onClick={() => setCode(null)}>Cancel</Button>
          </div>
        </div>
      )}
      {joinCode && (
        <div className="space-y-3 rounded-xl bg-surface p-4">
          <p className="text-sm text-muted">If {device.name} has not finished setup, check that it shows this code, then tap Codes match on {device.name}:</p>
          <Code code={joinCode} />
          <Button onClick={() => setJoinCode(null)}>Close</Button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}

function syncLabel(status: AccountStatus): string {
  const s = status.sync;
  if (s.state === 'paused') return 'Sync paused on this device';
  if (s.state === 'syncing') return 'Syncing…';
  if (s.state === 'offline') return 'Offline. Clipply will retry.';
  if (s.state === 'error') return `Sync problem: ${s.error ?? 'unknown'}`;
  return s.lastSyncAt ? `Synced ${formatRelative(s.lastSyncAt, Date.now())}` : 'Not synced yet';
}

/**
 * Sync button for the history screens. Mounting it syncs too, so opening the history page always
 * fetches what other devices sent. Hidden when this device is not syncing.
 */
export function SyncButton({ account }: { account: AccountClient }) {
  const status = useAccountStatus(account);
  useEffect(() => void account.syncNow().catch(() => undefined), [account]);
  if (!status?.signedIn || status.vault !== 'ready' || status.sync.state === 'paused') return null;
  const syncing = status.sync.state === 'syncing';
  return (
    <button
      type="button"
      {...busyClick(syncing, () => void account.syncNow())}
      title={syncLabel(status)}
      aria-label={syncing ? 'Syncing' : `Sync now. ${syncLabel(status)}`}
      className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-raised text-muted ring-1 ring-line transition-colors hover:text-ink max-sm:size-11 aria-disabled:opacity-80"
    >
      <RefreshCw aria-hidden className={`size-4 ${syncing ? 'animate-spin' : ''} ${status.sync.state === 'error' || status.sync.state === 'offline' ? 'text-danger' : ''}`} />
    </button>
  );
}

/** Signing out wipes this device, so say what is lost before doing it. */
function confirmSignOut(pending: number): boolean {
  const unsynced = pending > 0 ? ` ${pending} change${pending === 1 ? " hasn't" : "s haven't"} synced yet and will be lost.` : '';
  return window.confirm(`Sign out? This deletes the clipboard history and keys on this device. Clips already synced stay in your account.${unsynced}`);
}

/** Dark modules on a white square, so any scanner reads it in either theme. */
export function QrSvg({ text, label }: { text: string; label: string }) {
  const path = useMemo(() => {
    const qr = qrcode(0, 'M');
    qr.addData(text);
    qr.make();
    const n = qr.getModuleCount();
    let d = '';
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
    return { d, n };
  }, [text]);
  const size = path.n + 8; // 4-module quiet zone on each side
  return (
    <svg role="img" aria-label={label} viewBox={`-4 -4 ${size} ${size}`} shapeRendering="crispEdges" className="mx-auto block size-56 rounded-lg">
      <rect x={-4} y={-4} width={size} height={size} fill="#fff" />
      <path d={path.d} fill="#000" />
    </svg>
  );
}

/** Where a connected phone scans a new device's QR. */
const SCAN_STEPS = <>On a connected phone, open Clipply → Devices → Add a device → <span className="font-medium">Scan its QR code</span>, and scan this:</>;

/** Signed out: shows this device's QR and signs in as soon as a connected phone has scanned it. */
function QrSignIn({ account, onError }: { account: AccountClient; onError: (message: string) => void }) {
  useEffect(() => {
    let alive = true;
    let timer: ReturnType<typeof setTimeout>;
    // One check at a time: each is a sign-in attempt, and the server limits those. A failed check is shown and retried.
    const poll = (): void => {
      account.signInByQr()
        .catch((e: unknown) => {
          if (alive) onError(message(e));
          return false;
        })
        .then((done) => {
          if (alive && !done) timer = setTimeout(poll, 4000);
        });
    };
    timer = setTimeout(poll, 4000);
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [account, onError]);
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted">{SCAN_STEPS}</p>
      <PairingQr account={account} />
      <p role="status" className="flex items-center justify-center gap-2 text-xs text-muted"><Spinner /> Waiting for your phone…</p>
    </div>
  );
}

/** This device's pairing QR, refreshed before the 10-minute secret expires. */
function PairingQr({ account }: { account: AccountClient }) {
  const [text, setText] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    const load = (): void => void account.pairingQr().then((t) => alive && setText(t), () => {});
    load();
    const t = setInterval(load, 8 * 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [account]);
  return text ? <QrSvg text={text} label="Pairing QR code" /> : <div aria-busy="true" className="mx-auto size-56 animate-pulse rounded-lg bg-surface" />;
}

/** On a connected device: let a new one join by scanning its QR, or by showing ours for it to scan. */
function AddDevice({ account, onAdded }: { account: AccountClient; onAdded: () => void }) {
  const [showing, setShowing] = useState(false);
  const [joinCode, setJoinCode] = useState<{ code: string; expiresAt: number } | null>(null);
  const [added, setAdded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!showing) return;
    let alive = true;
    // Waits for the new device to scan the code shown here; it is approved as soon as its proof checks out.
    const t = setInterval(() => {
      void account.checkPairing().then((r) => {
        if (!alive || !r) return;
        setShowing(false);
        setAdded(r.name);
        onAdded();
      }, (e: unknown) => alive && setError(message(e)));
    }, 2000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [account, showing, onAdded]);

  const [connecting, setConnecting] = useState(false);
  const scan = (): void => {
    setError(null);
    setAdded(null);
    setConnecting(true);
    account.scanPairing!().then((r) => {
      if (!r) return;
      setAdded(r.name);
      onAdded();
    }, (e: unknown) => setError(message(e))).finally(() => setConnecting(false));
  };

  return (
    <SettingsSection
      title="Add a device"
      description={account.scanPairing
        ? 'Scan the QR code the new device shows when you add it to your account. No camera? Show a join code here and type it on the new device.'
        : 'On the new device, choose “Enter a join code instead” and type a join code from here. Then connect it with its QR code, or approve it in the list above.'}
    >
      <ActionRow
        icon={KeyRound}
        label={joinCode ? 'Hide the join code' : 'Show a join code'}
        hint="One-time code for the new device's sign-in screen"
        pressed={!!joinCode}
        onClick={() => {
          setError(null);
          if (joinCode) return setJoinCode(null);
          account.joinCode().then(setJoinCode, (e: unknown) => setError(message(e)));
        }}
      />
      {joinCode && (
        <div className="space-y-2 bg-surface/60 py-5!">
          <Code code={joinCode.code} long />
          <p className="text-center text-xs text-muted">Works once, until {new Date(joinCode.expiresAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}.</p>
        </div>
      )}
      {account.scanPairing && <ActionRow icon={ScanLine} label="Scan its QR code" hint="Point the camera at the code the new device shows" onClick={scan} />}
      <ActionRow
        icon={QrCode}
        label={showing ? 'Hide this device’s QR code' : 'Show this device’s QR code'}
        hint="For a new phone to scan"
        pressed={showing}
        onClick={() => { setAdded(null); setError(null); setShowing(!showing); }}
      />
      {showing && (
        <div className="space-y-3 bg-surface/60 py-5!">
          <PairingQr account={account} />
          <p className="text-center text-xs text-muted">On the new phone, tap “Scan the other device's code instead”.</p>
        </div>
      )}
      {connecting && <p role="status" className="flex items-center gap-2 text-sm text-muted"><Spinner /> Connecting…</p>}
      {added && <p role="status" className="flex items-center gap-2 text-sm font-medium text-accent"><ShieldCheck aria-hidden className="size-4" /> {added} is connected.</p>}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </SettingsSection>
  );
}

/** How many devices wait for this device's approval; 0 until this device can approve (vault ready). */
export function usePendingApprovals(account: AccountClient): number {
  const status = useAccountStatus(account);
  return status?.vault === 'ready' ? (status.joinRequests?.length ?? 0) : 0;
}

/**
 * Pulsing count for the Devices tab while devices wait for approval. Screen readers get the sentence;
 * `className` positions it and sets the colours.
 */
export function PendingApprovalsBadge({ count, className = '' }: { count: number; className?: string }) {
  if (count === 0) return null;
  return (
    <span className={`relative flex ${className}`}>
      <span aria-hidden className="relative min-w-5 rounded-full bg-brand px-1.5 text-center text-xs font-medium leading-5 text-white tabular-nums">{count}</span>
      <span className="sr-only">, {count === 1 ? '1 device waits' : `${count} devices wait`} for approval</span>
    </span>
  );
}

/** Shown on every screen of a connected device while another device waits for its approval. */
export function JoinRequestBanner({ account, onReview }: { account: AccountClient; onReview: () => void }) {
  const status = useAccountStatus(account);
  const requests = status?.vault === 'ready' ? (status.joinRequests ?? []) : [];
  if (requests.length === 0) return null;
  const who = requests.length === 1 ? requests[0]!.name : `${requests.length} devices`;
  return (
    <div role="status" className="flex items-center gap-3 rounded-xl border border-accent/40 bg-accent/10 px-4 py-3 text-sm text-ink">
      <ShieldCheck aria-hidden className="size-5 shrink-0 text-accent" />
      <span className="min-w-0 flex-1"><span className="font-medium">{who}</span> {requests.length === 1 ? 'wants' : 'want'} to join your account.</span>
      <Button tone="primary" onClick={onReview}>Review</Button>
    </div>
  );
}

const DOT: Record<AccountStatus['sync']['state'], string> = {
  idle: 'bg-accent', syncing: 'bg-accent animate-pulse', paused: 'bg-muted', offline: 'bg-muted', error: 'bg-danger', off: 'bg-muted',
};

/** Who is signed in and how sync stands; the actions that apply right now sit underneath. */
function AccountHeader({ status, account, onError }: { status: AccountStatus; account: AccountClient; onError: (m: string | null) => void }) {
  const ready = status.vault === 'ready';
  const paused = status.sync.state === 'paused';
  const name = status.accountName ?? '';
  const [renaming, setRenaming] = useState(false);
  return (
    <SettingsSection title="Account" description={renaming ? 'Use the new name when you next sign in with the server password.' : 'Shared by all your devices.'}>
      <div className="flex items-center gap-3.5">
        <span aria-hidden className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-surface text-muted"><UserRound className="size-5" /></span>
        <div className="min-w-0 flex-1">
          {renaming ? (
            <RenameForm
              label="Account name"
              name={name}
              onCancel={() => setRenaming(false)}
              onSave={(next) => {
                onError(null);
                account.renameAccount(next).then(() => setRenaming(false), (e: unknown) => onError(message(e)));
              }}
            />
          ) : (
            <p className="truncate text-[0.9375rem] font-medium text-ink" title={name}>{name}</p>
          )}
          <p className={`mt-0.5 flex items-center gap-1.5 text-xs ${status.sync.state === 'error' ? 'text-danger' : 'text-muted'}`}>
            {ready && <span aria-hidden className={`size-2 shrink-0 rounded-full ${DOT[status.sync.state]}`} />}
            <span className="min-w-0">
              {ready ? syncLabel(status) : status.vault === 'needs_enrollment' ? 'Not connected yet' : status.vault === 'removed' ? 'Removed from your account' : 'Setting up…'}
              {ready && status.sync.pending > 0 && `. ${status.sync.pending} waiting to upload`}
            </span>
          </p>
        </div>
        {ready && !renaming && <RenameButton name="account" onClick={() => setRenaming(true)} />}
      </div>
      {ready && (
        <div className="flex gap-2 *:flex-1">
          {!paused && <Button onClick={() => void account.syncNow()}><RefreshCw aria-hidden className={`size-4 ${status.sync.state === 'syncing' ? 'animate-spin' : ''}`} /> Sync now</Button>}
          <Button onClick={() => void account.setSyncPaused(!paused).catch((e: unknown) => onError(message(e)))}>
            {paused ? <><Play aria-hidden className="size-4" /> Resume sync</> : <><Pause aria-hidden className="size-4" /> Pause sync</>}
          </Button>
        </div>
      )}
    </SettingsSection>
  );
}

const fieldClass = 'w-full min-w-0 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm';

/**
 * First device: account name + server password create the account. Any later device: a join code from a
 * connected device, or (none at hand) the account name + server password; it then waits for approval.
 */
function SignInForm({ account, busy, onSignIn, onError }: { account: AccountClient; busy: boolean; onSignIn: (how: SignInInput) => void; onError: (message: string) => void }) {
  const [mode, setMode] = useState<'create' | 'join'>('create');
  // Joining: show this device's QR for a connected phone to scan, or type a join code (a phone joining a desktop has nothing to scan it with).
  const [joinBy, setJoinBy] = useState<'qr' | 'code' | 'password'>('qr');
  const [name, setName] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const usesPassword = mode === 'create' || joinBy === 'password';
  const ready = usesPassword ? !!name.trim() && !!password : !!code.trim();
  const submit = (): void => {
    if (ready && !busy) onSignIn(usesPassword ? { name, password, create: mode === 'create' } : { code });
  };
  const onEnter = (e: { key: string }): void => {
    if (e.key === 'Enter') submit();
  };
  const link = 'underline hover:text-ink';
  return (
    <div className="space-y-3">
      <div role="radiogroup" aria-label="How to sign in" className="flex flex-wrap gap-2">
        {([['create', 'First device: create my account'], ['join', 'Add this device to my account']] as const).map(([value, label]) => (
          <label key={value} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${mode === value ? 'border-accent text-ink' : 'border-line text-muted'}`}>
            <input type="radio" name="sign-in-mode" checked={mode === value} onChange={() => setMode(value)} />
            {label}
          </label>
        ))}
      </div>
      {mode === 'join' && joinBy === 'qr' ? (
        <>
          <QrSignIn account={account} onError={onError} />
          <p className="text-xs text-muted">
            No phone to scan with? <button type="button" className={link} onClick={() => setJoinBy('code')}>Enter a join code instead</button>
          </p>
        </>
      ) : usesPassword ? (
        <>
          <input aria-label="Account name" placeholder="Your name or email" autoComplete="username" value={name} onChange={(e) => setName(e.target.value)} onKeyDown={onEnter} className={fieldClass} />
          <input aria-label="Server password" type="password" placeholder="Server password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} onKeyDown={onEnter} className={fieldClass} />
          <p className="text-xs text-muted">
            {mode === 'create'
              ? 'The server password is SIGNUP_PASSWORD, set when your server was deployed. Choose any account name; your other devices use the same one.'
              : 'This device then waits until a connected device approves it, or you enter your recovery key. '}
            {mode === 'join' && <button type="button" className={link} onClick={() => setJoinBy('code')}>Use a join code instead</button>}
          </p>
        </>
      ) : (
        <>
          <input
            aria-label="Join code" autoCapitalize="characters" autoCorrect="off" autoComplete="off" spellCheck={false} placeholder="ABCDE-FGHJK-MNPQR-STVWX"
            value={code} onChange={(e) => setCode(e.target.value)} onKeyDown={onEnter} className={`${fieldClass} font-mono uppercase`}
          />
          <p className="text-xs text-muted">
            On a connected device: Devices, Add a device, Show a join code.{' '}
            <button type="button" className={link} onClick={() => setJoinBy('qr')}>Show a QR code instead</button>{' · '}
            <button type="button" className={link} onClick={() => setJoinBy('password')}>No other device at hand? Use the account name and server password</button>
          </p>
        </>
      )}
      {!(mode === 'join' && joinBy === 'qr') && (
        <div className="*:w-full sm:*:w-auto">
          <Button tone="primary" busy={busy} disabled={!ready} onClick={submit}>{busy ? 'Signing in…' : mode === 'create' ? 'Create account' : 'Add this device'}</Button>
        </div>
      )}
    </div>
  );
}

const ACTIVITY_REFRESH_MS = 30_000;

/** Account + devices screen shared by desktop and Android. */
export function DevicesPanel({ account }: { account: AccountClient }) {
  const status = useAccountStatus(account);
  const [devices, setDevices] = useState<DeviceInfo[] | null>(null);
  const [recoveryKey, setRecoveryKey] = useState<{ key: string; replaced: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [serverOpen, setServerOpen] = useState(false);

  const ready = status?.vault === 'ready';
  const loadDevices = useCallback(() => {
    if (!status?.signedIn) return;
    account.devices().then(setDevices, (e: unknown) => setError(message(e)));
  }, [account, status?.signedIn]);
  // Reload when a device starts or stops waiting, so it appears here without reopening the screen.
  const requestIds = status?.joinRequests?.map((d) => d.id).join() ?? '';
  useEffect(loadDevices, [loadDevices, status?.vault, requestIds]);
  // Keeps "Active now" true while the screen is open. Unreachable server: nobody is known to be active.
  useEffect(() => {
    if (!status?.signedIn) return;
    const t = setInterval(() => {
      if (document.hidden) return;
      account.devices().then(setDevices, () => setDevices((list) => list?.map((d) => (d.active ? { ...d, active: false } : d)) ?? null));
    }, ACTIVITY_REFRESH_MS);
    return () => clearInterval(t);
  }, [account, status?.signedIn]);

  if (!status) return <div aria-busy="true" className="h-28 animate-pulse rounded-2xl bg-raised" />;
  if (!status.configured) {
    return (
      <Card>
        <p className="flex items-center gap-2 text-sm text-muted"><CloudOff aria-hidden className="size-4" /> Sync is off. History stays on this device until you connect your server.</p>
        <div className="*:w-full sm:*:w-auto"><Button tone="primary" onClick={() => setServerOpen(true)}>Connect a server</Button></div>
        {serverOpen && <ServerDialog account={account} onClose={() => setServerOpen(false)} />}
      </Card>
    );
  }

  const signIn = (how: SignInInput): void => {
    setBusy(true);
    setError(null);
    const attempt = async (): Promise<void> => {
      try {
        const r = await account.signIn(how);
        if (r.recoveryKey) setRecoveryKey({ key: r.recoveryKey, replaced: false });
      } catch (e) {
        // This device still belongs to another account (signed out by an older version, which kept its history).
        if (!errorText(e).endsWith('device_id_taken')) throw e;
        if (!window.confirm('This device still has clipboard history and keys from the account used here before. Signing in with a different account deletes them from this device; clips already synced stay in that account. Continue?')) return;
        await account.signOut();
        await attempt();
      }
    };
    attempt().catch((e: unknown) => setError(message(e))).finally(() => setBusy(false));
  };

  const shown = devices?.filter((d) => d.status !== 'revoked') ?? [];
  // Waiting devices first: they need something from you.
  shown.sort((a, b) => Number(b.status === 'pending') - Number(a.status === 'pending'));

  return (
    <div className="space-y-5">
      {recoveryKey && <RecoveryKeyNotice recoveryKey={recoveryKey.key} replaced={recoveryKey.replaced} onDone={() => setRecoveryKey(null)} />}
      {!status.signedIn ? (
        <Card>
          <span aria-hidden className="pad flex size-10 items-center justify-center"><RefreshCw className="size-5" /></span>
          <div className="space-y-1.5">
            <h2 className="text-lg font-semibold text-ink">Sync your clipboard across devices</h2>
            <p className="text-sm text-muted">
              Your clipboard is end-to-end encrypted: your server only ever sees ciphertext.
            </p>
            {/* Why sync stopped, when it did by itself (the session ran out); history on this device is kept. */}
            {status.sync.error && <p role="status" className="text-sm font-medium text-danger">{status.sync.error} Your clips on this device are kept.</p>}
          </div>
          {status.sync.error && <p className="text-sm text-danger">{friendlyError(status.sync.error)}</p>}
          <SignInForm account={account} busy={busy} onSignIn={signIn} onError={setError} />
          <p className="text-xs text-muted">
            Server: {status.serverUrl} · <button type="button" className="underline hover:text-ink" onClick={() => setServerOpen(true)}>Change</button>
          </p>
          {serverOpen && <ServerDialog account={account} onClose={() => setServerOpen(false)} />}
        </Card>
      ) : (
        <AccountHeader status={status} account={account} onError={setError} />
      )}
      {status.signedIn && status.vault === 'needs_enrollment' && <Enrollment account={account} />}
      {status.vault === 'removed' && (
        <Card><p className="text-sm text-danger">This device was removed from your account. To reconnect it, sign out (this clears the history on this device) and sign in again, then approve it from a connected device.</p></Card>
      )}
      {status.signedIn && devices && (
        <SettingsSection title={`Your devices (${shown.length})`} description="Active means Clipply is running there and connected. Phones count only while the app is open.">
          {/* Removed devices stay on the server as tombstones (blocking re-registration) until purged; not worth showing. */}
          {shown.map((d) => (
            <DeviceRow key={d.id} device={d} account={account} canManage={ready} onChanged={loadDevices} onRecoveryKey={(key) => setRecoveryKey({ key, replaced: true })} />
          ))}
        </SettingsSection>
      )}
      {ready && <AddDevice account={account} onAdded={loadDevices} />}
      {ready && (
        <SettingsSection title="Recovery key" description="The old key stops working and the encryption key is rotated. Do this if the key is lost or someone else may have seen it.">
          <ActionRow
            icon={KeyRound}
            label="Replace recovery key"
            hint="You will save the new one right away"
            busy={busy}
            onClick={() => {
              if (!window.confirm('Replace your recovery key? You will need to save the new one.')) return;
              setBusy(true);
              account.replaceRecoveryKey().then((r) => setRecoveryKey({ key: r.recoveryKey, replaced: true }), (e: unknown) => setError(message(e))).finally(() => setBusy(false));
            }}
          />
        </SettingsSection>
      )}
      {status.signedIn && (
        <SettingsSection title="This device" description="Clips already synced stay in your account and on your other devices.">
          <ActionRow
            icon={LogOut}
            tone="danger"
            label="Sign out"
            hint="Deletes the history and keys on this device"
            onClick={() => confirmSignOut(status.sync.pending) && void account.signOut().catch((e: unknown) => setError(message(e)))}
          />
        </SettingsSection>
      )}
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </div>
  );
}
