import type { ClipKind, OcrLanguage, ShareLink, SignInInput } from '@clipply/shared-schemas';
import type { AccountStatus, ClipFlags, ClipPage, ClipView, DeviceInfo, LinkPreview, ListFilter, ManualInput, StorageStats, UpdateState } from '@clipply/sync-engine';

import type { Settings, SettingsPatch } from '../main/settings';

/** IPC channel names; the only strings main and renderer must agree on. */
export const CH = {
  list: 'clips:list',
  thumb: 'clips:thumb',
  body: 'clips:body',
  copy: 'clips:copy',
  copyText: 'clips:copy-text',
  pasteInOrder: 'clips:paste-in-order',
  share: 'clips:share',
  copyImage: 'clips:copy-image',
  recognize: 'clips:recognize',
  recognizeImage: 'clips:recognize-image',
  imageText: 'clips:image-text',
  similarTexts: 'clips:similar-texts',
  saveFile: 'clips:save-file',
  saveBytes: 'clips:save-bytes',
  openUrl: 'clips:open-url',
  openLink: 'clips:open-link',
  linkPreview: 'clips:link-preview',
  flags: 'clips:flags',
  edit: 'clips:edit',
  add: 'clips:add',
  remove: 'clips:remove',
  clear: 'clips:clear',
  restore: 'trash:restore',
  removeForGood: 'trash:remove',
  emptyTrash: 'trash:empty',
  storage: 'clips:storage',
  exportBackup: 'clips:export-backup',
  importBackup: 'clips:import-backup',
  changed: 'clips:changed',
  status: 'app:status',
  statusChanged: 'app:status-changed',
  settings: 'app:settings',
  updateSettings: 'app:update-settings',
  installShortcut: 'app:install-shortcut',
  hideWindow: 'app:hide-window',
  resetVault: 'app:reset-vault',
  unlock: 'lock:unlock',
  lockOn: 'lock:on',
  lockOff: 'lock:off',
  lockNow: 'lock:now',
  lockErase: 'lock:erase',
  accountStatus: 'account:status',
  accountChanged: 'account:changed',
  signIn: 'account:sign-in',
  joinCode: 'account:join-code',
  signOut: 'account:sign-out',
  renameAccount: 'account:rename',
  syncNow: 'account:sync-now',
  enrollment: 'account:enrollment',
  acceptEnrollment: 'account:accept-enrollment',
  recover: 'account:recover',
  devices: 'devices:list',
  deviceNames: 'devices:names',
  startApproval: 'devices:start-approval',
  approvalCode: 'devices:approval-code',
  pairingQr: 'devices:pairing-qr',
  checkPairing: 'devices:check-pairing',
  signInByQr: 'account:sign-in-by-qr',
  confirmApproval: 'devices:confirm-approval',
  revoke: 'devices:revoke',
  rename: 'devices:rename',
  replaceRecoveryKey: 'account:replace-recovery-key',
  setSyncPaused: 'account:set-sync-paused',
  setServerUrl: 'account:set-server-url',
  updateState: 'update:state',
  updateCheck: 'update:check',
  updateOpen: 'update:open',
  updateInstall: 'update:install',
  updateProgress: 'update:progress',
  updateChanged: 'update:changed',
} as const;

export type LockState = 'off' | 'unlocked' | 'locked';
/** `waitMs`: too many wrong tries, the next one counts after this long. */
export interface UnlockResult {
  ok: boolean;
  waitMs: number;
}
export const MIN_PASSCODE = 4;

export interface DesktopStatus {
  lock: LockState;
  vault: 'ready' | 'no_keyring' | 'error';
  vaultError?: 'missing' | 'unreadable';
  keyringBackend: string;
  provider: string;
  /** Wayland session with Electron on XWayland, or plain X11. */
  session: 'wayland' | 'x11' | 'unknown';
  monitoring: boolean;
  censorScreenshots: boolean;
  screenshotDir: string | null;
  screenshotWatching: boolean;
  items: number;
  /** Clips per hour over the last 24 hours, oldest first. */
  activity: number[];
  corrupt: number;
  gnomeShortcut: boolean;
  /** Accelerator registered with Electron globalShortcut, if any (works on X11 only). */
  globalShortcut: string | null;
  deviceId: string | null;
}

/** Shape of `window.clipply`, exposed by the preload script. */
export interface DesktopApi {
  list(filter: ListFilter): Promise<ClipPage>;
  readThumb(id: string): Promise<Uint8Array | null>;
  readBody(id: string): Promise<Uint8Array>;
  copy(id: string): Promise<void>;
  copyText(text: string): Promise<void>;
  pasteInOrder(ids: readonly string[]): Promise<string>;
  shareClip(id: string): Promise<ShareLink>;
  /** PNG only: what the Linux clipboard offers other apps. */
  copyImage(png: Uint8Array): Promise<void>;
  recognizeText(id: string, languages?: readonly OcrLanguage[]): Promise<string>;
  recognizeImage(png: Uint8Array, languages?: readonly OcrLanguage[]): Promise<string>;
  imageText(id: string): Promise<string | null>;
  similarTexts(): Promise<ClipView[][]>;
  saveFile(id: string): Promise<boolean>;
  saveBytes(name: string, data: Uint8Array): Promise<boolean>;
  openUrl(id: string): Promise<void>;
  openLink(link: string): Promise<void>;
  linkPreview(id: string): Promise<LinkPreview | null>;
  setFlags(id: string, flags: ClipFlags): Promise<void>;
  editText(id: string, text: string): Promise<void>;
  add(input: ManualInput): Promise<{ duplicate: boolean }>;
  remove(ids: readonly string[]): Promise<void>;
  clear(kinds?: readonly ClipKind[]): Promise<number>;
  restore(ids: readonly string[]): Promise<void>;
  removeForGood(ids: readonly string[]): Promise<void>;
  emptyTrash(): Promise<number>;
  storage(): Promise<StorageStats>;
  /** null when the user cancelled the file dialog. */
  exportBackup(passphrase: string): Promise<{ count: number; skipped: number } | null>;
  importBackup(passphrase: string): Promise<{ imported: number; duplicates: number; failed: number } | null>;
  onChanged(cb: () => void): () => void;
  getStatus(): Promise<DesktopStatus>;
  onStatus(cb: () => void): () => void;
  getSettings(): Promise<Settings>;
  updateSettings(patch: SettingsPatch): Promise<Settings>;
  installGnomeShortcut(): Promise<void>;
  /** Hides the window so the app below gets focus back (after picking a clip with the keyboard). */
  hideWindow(): Promise<void>;
  /** Deletes local history and keys; only offered when the vault cannot be opened. */
  resetVault(): Promise<void>;
  /** The passcode (main/lock.ts). While locked, main answers only what the lock screen needs. */
  lock: {
    unlock(passcode: string): Promise<UnlockResult>;
    turnOn(passcode: string): Promise<void>;
    turnOff(passcode: string): Promise<UnlockResult>;
    now(): Promise<void>;
    /** Forgotten passcode: deletes local history, keys and the sign-in, and starts as new. */
    erase(): Promise<void>;
  };
  /** Update notices (sync-engine/update.ts) and self-update (main/updater.ts). */
  updates: {
    state(): Promise<UpdateState>;
    check(): Promise<UpdateState>;
    openReleasePage(): Promise<void>;
    install(onProgress?: (percent: number) => void): Promise<void>;
    onChange(cb: () => void): () => void;
  };
  account: {
    status(): Promise<AccountStatus>;
    onStatus(cb: () => void): () => void;
    signIn(how: SignInInput): Promise<{ recoveryKey?: string }>;
    joinCode(): Promise<{ code: string; expiresAt: number }>;
    signOut(): Promise<void>;
    renameAccount(name: string): Promise<void>;
    syncNow(): Promise<void>;
    enrollment(): Promise<{ approverName: string; code: string; approved?: boolean; rejoin?: boolean; paired?: boolean } | null>;
    pairingQr(): Promise<string>;
    checkPairing(): Promise<{ name: string } | null>;
  signInByQr(): Promise<boolean>;
    acceptEnrollment(): Promise<void>;
    recover(recoveryKey: string): Promise<void>;
    devices(): Promise<DeviceInfo[]>;
    deviceNames(): Promise<Record<string, string>>;
    startApproval(deviceId: string): Promise<{ code: string }>;
    approvalCode(deviceId: string): Promise<{ code: string }>;
    confirmApproval(deviceId: string): Promise<void>;
    revoke(deviceId: string): Promise<{ recoveryKey?: string }>;
    rename(deviceId: string, name: string): Promise<void>;
    replaceRecoveryKey(): Promise<{ recoveryKey: string }>;
    setSyncPaused(paused: boolean): Promise<void>;
    setServerUrl(url: string | null, discardAccountData?: boolean): Promise<void>;
  };
}
