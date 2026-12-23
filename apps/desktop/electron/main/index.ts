import { app, dialog, BrowserWindow, clipboard, ClipboardItem, globalShortcut, ipcMain, nativeImage, Notification, powerMonitor, safeStorage, shell } from 'electron';
import { closeSync, existsSync, mkdirSync, openSync, rmSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { generateDeviceKeys, initCrypto } from '@clipply/crypto';
import { itemRepo, kvRepo, migrate } from '@clipply/database';
import { openNodeSqlite } from '@clipply/database/node';
import { createLogger } from '@clipply/logger';
import { DEFAULT_OCR_LANGUAGES, MAX_THUMB_BYTES } from '@clipply/shared-schemas';
import { AccountController, ClipLibrary, LinkPreviewer, RELEASES_LATEST, UpdateChecker, uuidv7 } from '@clipply/sync-engine';

import { CH, type DesktopStatus } from '../shared/api';
import { setAutostart } from './autostart';
import { fileChunkStore } from './chunkStore';
import { fileSink } from './logFile';
import { ElectronClipboardProvider, type ClipboardProvider, type DecodedImage } from './clipboard/provider';
import { HelperClipboardProvider } from './clipboard/helper';
import { runClipboardHelper } from './clipboard/helperProcess';
import { DesktopCore, isPng, type ClipboardWrite, type QueueStep } from './core';
import { activeAppClasses } from './clipboard/activeApp';
import { tesseractRecognizer } from './ocr/tesseract';
import { registerIpc } from './ipc';
import { AppLock } from './lock';
import { defaultScreenshotDir, watchScreenshots } from './screenshot/watcher';
import type { Settings } from './settings';
import { GNOME_BINDING, gnomeNextShortcutInstalled, gnomeShortcutInstalled, installGnomeNextShortcut, installGnomeShortcut } from './shortcuts/gnome';
import { createTray } from './tray/tray';
import { installUpdate } from './updater';
import { relaunchAfterExit } from './relaunch';
import { keyringBackend, openVault, writeVault, type VaultState } from './vault';
import { downloadBlob, sessionStore, uploadBlob } from './account/transport';
import { previewGet } from './preview';
import { hostname } from 'node:os';
import { createMainWindow, showWindow, toggleWindow } from './window/window';

const log = createLogger('main', {
  level: app.isPackaged ? 'info' : 'debug',
  sink: fileSink(join(app.getPath('userData'), 'logs', 'main.log')),
});
const isWaylandSession = process.env.XDG_SESSION_TYPE === 'wayland';
// The window is a native Wayland client (sharp under fractional scaling); background clipboard reads
// need XWayland, so on Wayland they run in a helper process (clipboard/helper.ts, docs/desktop.md).
const useClipboardHelper = process.platform === 'linux' && isWaylandSession && app.commandLine.getSwitchValue('ozone-platform') !== 'x11';

const DESKTOP_OS = process.platform === 'win32' ? { os: 'windows', label: 'Windows' } as const
  : process.platform === 'darwin' ? { os: 'macos', label: 'Mac' } as const
  : { os: 'linux', label: 'Linux' } as const;

// Windows reserves Win+V for its own clipboard history.
const GLOBAL_SHORTCUT = process.platform === 'win32' ? 'Alt+Shift+V' : 'Super+V';
/** The next clip of a paste queue. */
const NEXT_SHORTCUT = process.platform === 'win32' ? 'Alt+Shift+N' : 'Super+Shift+V';

app.setName('Clipply');


if (process.argv.includes('--clipboard-helper')) {
  app.disableHardwareAcceleration();
  void runClipboardHelper();
} else if (!app.requestSingleInstanceLock()) {
  // A second launch (`clipply --toggle` from a GNOME shortcut) is forwarded to the first instance.
  app.quit();
} else {
  // Only recorded: the monitor event leaves Electron's own handling of the error as it is.
  process.on('uncaughtExceptionMonitor', (error) => log.error('uncaught error', { error }));
  process.on('unhandledRejection', (error) => log.error('unhandled rejection', { error }));
  app.on('render-process-gone', (_e, _w, { reason, exitCode }) => log.error('window process gone', { reason, exitCode }));
  app.on('child-process-gone', (_e, { type, reason, exitCode }) => log.warn('helper process gone', { type, reason, exitCode }));
  // A failed start must not leave a window up with nothing behind it: report it and exit.
  main().catch((error: unknown) => {
    log.error('startup failed', { error });
    dialog.showErrorBox('Clipply could not start', error instanceof Error ? (error.stack ?? error.message) : String(error));
    app.exit(1);
  });
}

async function main(): Promise<void> {
  await app.whenReady();
  await initCrypto();

  const userData = app.getPath('userData');
  const dbPath = join(userData, 'clipply.db');
  const vaultPath = join(userData, 'vault.v1');
  const chunkDir = join(userData, 'chunks');
  const sessionPath = join(userData, 'session.v1');
  const appRoot = app.getAppPath();
  const icon = join(appRoot, 'resources', 'icon.png');
  const startHidden = process.argv.includes('--hidden');
  // Absolute: APPIMAGE is the path as typed (relative when launched as ./Clipply…), and the GNOME
  // shortcut and autostart entry run from the home folder.
  const launchCommand = app.isPackaged ? [resolve(process.env.APPIMAGE ?? process.execPath)] : [process.execPath, appRoot];
  // Electron's login items are a no-op on Linux, where the XDG autostart entry is the standard.
  const applyAutostart = (on: boolean): void => {
    if (process.platform === 'linux') setAutostart(on, launchCommand);
    else app.setLoginItemSettings({ openAtLogin: on, args: ['--hidden'] });
  };
  const shellCommand = launchCommand.map((x) => `'${x.replace(/'/g, "'\\''")}'`).join(' ');
  const installShortcut = async (): Promise<void> => {
    await installGnomeShortcut(`${shellCommand} --toggle`, GNOME_BINDING);
    await installGnomeNextShortcut(`${shellCommand} --next-clip`);
  };

  // History is ciphertext, but it is still nobody else's business: SQLite gives -wal/-shm the
  // database file's permissions, so the file is created 0600 before SQLite opens it.
  mkdirSync(userData, { recursive: true });
  if (!existsSync(dbPath)) closeSync(openSync(dbPath, 'a', 0o600));
  const db = openNodeSqlite(dbPath);
  await migrate(db);
  const vaultState: VaultState = await openVault(safeStorage, vaultPath, (await itemRepo(db).count()) > 0, () => uuidv7());
  if (vaultState.status !== 'ready') log.warn('vault unavailable', { status: vaultState.status });

  let quitting = false;
  let win: BrowserWindow | null = null;
  let screenshotWatch: { close(): void } | null = null;
  let tray: ReturnType<typeof createTray> | null = null;
  let screenshotDir: string | null = null;
  let globalShortcutActive: string | null = null;
  let nextShortcutActive = false;

  const decodeImage = (png: Uint8Array): DecodedImage | null => {
    const img = nativeImage.createFromBuffer(Buffer.from(png));
    if (img.isEmpty()) return null;
    const { width } = img.getSize();
    // Busy screenshots compress poorly: step quality, then size, down until the thumbnail fits.
    let thumb = new Uint8Array(0);
    for (const [w, q] of [[320, 80], [320, 60], [240, 60], [180, 50], [120, 50]] as const) {
      thumb = new Uint8Array(img.resize({ width: Math.min(w, width), quality: 'good' }).toJPEG(q));
      if (thumb.length <= MAX_THUMB_BYTES) break;
    }
    return { pixels: new Uint8Array(img.toBitmap()), thumb };
  };

  const provider: ClipboardProvider = useClipboardHelper
    ? new HelperClipboardProvider({
        // execPath (inside the AppImage mount when packaged) lives exactly as long as this process.
        command: [
          ...(app.isPackaged ? [process.execPath] : [process.execPath, appRoot]),
          '--clipboard-helper', '--ozone-platform=x11',
          ...process.argv.filter((a) => a.startsWith('--user-data-dir=')),
        ],
        decodeImage,
        log: log.child('clipboard'),
      })
    : new ElectronClipboardProvider({
        clipboard,
        decodeImage,
        captureImages: () => core?.settings.captureImages ?? false,
        log: log.child('clipboard'),
      });

  const writeClipboard = async (data: ClipboardWrite): Promise<void> => {
    if ('png' in data) {
      // Images added by hand (or JPEG screenshots) may be JPEG/WebP; the clipboard entry must be real PNG.
      const png = isPng(data.png) ? data.png : new Uint8Array(nativeImage.createFromBuffer(Buffer.from(data.png)).toPNG());
      await clipboard.write([new ClipboardItem({ 'image/png': new Blob([png as Uint8Array<ArrayBuffer>], { type: 'image/png' }) })]);
    } else if (data.html !== undefined) {
      await clipboard.write([new ClipboardItem({ 'text/plain': data.text, 'text/html': data.html })]);
    } else {
      await clipboard.writeText(data.text);
    }
  };

  const applyScreenshots = (s: Settings): void => {
    screenshotWatch?.close();
    screenshotWatch = null;
    screenshotDir = s.screenshotDir ?? defaultScreenshotDir();
    if (!s.monitoring || !s.screenshots || !s.captureImages) return;
    screenshotWatch = watchScreenshots({
      dir: screenshotDir,
      log: log.child('screenshots'),
      onImage: ({ data, mime }) => {
        const decoded = decodeImage(data);
        if (decoded) void core?.capture({ type: 'image', mime, data, pixels: decoded.pixels, thumb: decoded.thumb }, 'screenshot');
      },
    });
  };

  const ocr = tesseractRecognizer(import.meta.dirname);
  // The keyring changes when this device joins an account vault or a key rotation arrives.
  let vault = vaultState.status === 'ready' ? vaultState.vault : null;
  let account: AccountController | null = null;
  const library = vault
    ? new ClipLibrary({
        db, keyring: () => vault!.keyring, deviceId: vault.deviceId, fetchBlob: (id, chunk) => account!.engine.fetchBlob(id, chunk), chunks: fileChunkStore(chunkDir),
        recognizeText: (image, _mime, languages) => ocr.recognize(image, languages ?? core?.settings.ocrLanguages ?? DEFAULT_OCR_LANGUAGES),
      })
    : null;
  if (library && vault) {
    const env = import.meta.env;
    const sessions = sessionStore(safeStorage, sessionPath);
    account = new AccountController({
      baseUrl: env.MAIN_VITE_API_URL || undefined,
      db,
      library,
      identity: { deviceId: vault.deviceId, keys: vault.deviceKeys },
      newIdentity: async () => {
        vault = { ...vault!, deviceId: uuidv7(), deviceKeys: generateDeviceKeys() };
        await writeVault(safeStorage, vaultPath, vault);
        return { deviceId: vault.deviceId, keys: vault.deviceKeys };
      },
      // `platform: 'ubuntu'` is the desktop family, also on Windows (see DevicePlatform); `os` says which.
      device: { name: hostname().slice(0, 64) || DESKTOP_OS.label, platform: 'ubuntu', os: DESKTOP_OS.os, appVersion: app.getVersion() },
      getKeyring: () => vault!.keyring,
      setKeyring: async (ring) => {
        vault = { ...vault!, keyring: ring };
        await writeVault(safeStorage, vaultPath, vault);
      },
      loadSession: sessions.load,
      saveSession: sessions.save,
      uploadBlob,
      downloadBlob,
      log: log.child('account'),
    });
  }
  const previewer = new LinkPreviewer(previewGet);
  const core: DesktopCore | null = library
    ? new DesktopCore({
        db,
        library,
        provider,
        writeClipboard,
        ...(provider instanceof HelperClipboardProvider ? { writeUnfocused: (text: string) => provider.writeText(text) } : {}),
        openExternal: (url) => shell.openExternal(url),
        chooseSavePath: async (defaultName) => {
          const r = await dialog.showSaveDialog({ title: 'Save', defaultPath: join(app.getPath('downloads'), defaultName) });
          return r.canceled || !r.filePath ? null : r.filePath;
        },
        applyScreenshots,
        decodeImage,
        linkPreview: (url) => previewer.preview(url),
        applyAutostart: (on) => applyAutostart(on),
        activeApp: activeAppClasses,
        log: log.child('core'),
      })
    : null;

  const send = (channel: string): void => {
    if (win && !win.isDestroyed()) win.webContents.send(channel);
  };

  const lock = new AppLock({ kv: kvRepo(db), onChange: () => send(CH.statusChanged) });
  await lock.load();

  const status = async (): Promise<DesktopStatus> => ({
    lock: lock.state,
    vault: vaultState.status,
    ...(vaultState.status === 'error' ? { vaultError: vaultState.reason } : {}),
    keyringBackend: keyringBackend(safeStorage),
    provider: provider.name,
    session: isWaylandSession ? 'wayland' : process.env.XDG_SESSION_TYPE === 'x11' ? 'x11' : 'unknown',
    monitoring: core?.settings.monitoring ?? false,
    censorScreenshots: core?.settings.censorScreenshots ?? true,
    screenshotDir,
    screenshotWatching: screenshotWatch !== null,
    items: library?.page({ snippet: false }).total ?? 0,
    activity: library?.hourlyCounts() ?? [],
    corrupt: library?.corruptCount ?? 0,
    gnomeShortcut: await gnomeShortcutInstalled(),
    globalShortcut: globalShortcutActive,
    deviceId: vaultState.status === 'ready' ? vaultState.vault.deviceId : null,
  });

  // Update check: one anonymous GET to GitHub on every start, then at most daily on window focus (never polled).
  const updateKv = kvRepo(db);
  const updates = new UpdateChecker({
    currentVersion: app.getVersion(),
    fetchLatest: async () => {
      const res = await fetch(RELEASES_LATEST, { redirect: 'manual', headers: { 'user-agent': 'Clipply' }, signal: AbortSignal.timeout(10_000) });
      if (res.status < 300 || res.status >= 400) throw new Error(`GitHub answered ${res.status}`);
      return res.headers.get('location');
    },
    store: { get: () => updateKv.get('update.check'), set: (v) => updateKv.set('update.check', v) },
  });
  const autoCheckUpdates = (force = false): void => {
    if (!(core?.settings.checkUpdates ?? true)) return;
    updates.check({ force }).then(
      (s) => {
        if (s.available) log.info('update available', { latest: s.latest });
        send(CH.updateChanged);
      },
      (error: unknown) => log.debug('update check failed', { error }),
    );
  };

  let queueNotice: Notification | null = null;
  /** After each step of a paste queue. Says nothing about the text: notifications show on the lock screen. */
  const announceStep = (step: QueueStep | null): void => {
    tray?.refresh();
    if (!Notification.isSupported()) return;
    queueNotice?.close();
    queueNotice = new Notification({
      title: step ? `${step.n} of ${step.total} is ready to paste` : 'No clips are waiting',
      body: !step ? 'Select clips in Clipply and choose Paste in order.' : step.n === step.total ? 'That is the last one.' : 'Paste it, then get the next one.',
      icon, silent: true,
    });
    queueNotice.show();
  };
  const nextClip = (): void => void core?.nextInQueue().then(announceStep).catch((error: unknown) => log.error('paste queue failed', { error }));
  const pasteInOrder = async (ids: readonly string[]): Promise<string> => {
    const step = await core?.pasteInOrder(ids);
    tray?.refresh();
    if (!step) throw new Error('those clips are gone');
    const shortcut = nextShortcutActive || (await gnomeNextShortcutInstalled());
    return `1 of ${step.total} copied. Paste it, then ${shortcut ? `press ${NEXT_SHORTCUT.replaceAll('+', ' + ')} for the next one.` : 'choose Copy next clip in the tray menu. For a keyboard shortcut, see Settings, Desktop.'}`;
  };

  const wipeAndRestart = (...more: string[]): void => {
    db.close();
    rmSync(dbPath, { force: true });
    rmSync(`${dbPath}-wal`, { force: true });
    rmSync(`${dbPath}-shm`, { force: true });
    for (const path of [vaultPath, ...more]) rmSync(path, { force: true });
    rmSync(chunkDir, { recursive: true, force: true });
    if (process.platform === 'linux') relaunchAfterExit(process.argv.slice(1));
    else app.relaunch();
    quitting = true;
    app.exit(0);
  };

  const devUrl = !app.isPackaged ? process.env.ELECTRON_RENDERER_URL : undefined;
  registerIpc({
    ipcMain,
    allowedOrigin: devUrl ?? 'file://',
    core: () => core,
    library: () => library,
    status,
    installShortcut,
    pasteInOrder,
    hideWindow: () => win?.hide(),
    chooseBackupFile: async (mode) => {
      const filters = [{ name: 'Clipply backup', extensions: ['clipply'] }];
      if (mode === 'save') {
        const r = await dialog.showSaveDialog({ title: 'Export encrypted backup', defaultPath: `clipply-${new Date().toISOString().slice(0, 10)}.clipply`, filters });
        return r.canceled || !r.filePath ? null : r.filePath;
      }
      const r = await dialog.showOpenDialog({ title: 'Import backup', properties: ['openFile'], filters });
      return r.canceled ? null : (r.filePaths[0] ?? null);
    },
    resetVault: async () => {
      if (vaultState.status === 'ready') throw new Error('vault is healthy; refusing to reset');
      wipeAndRestart();
    },
    lock,
    eraseDevice: async () => wipeAndRestart(sessionPath),
    account: () => account,
    updates,
    openReleasePage: async () => shell.openExternal((await updates.state()).url),
    installUpdate: () => installUpdate(log.child('updater'), (percent) => win?.webContents.send(CH.updateProgress, percent)),
    log: log.child('ipc'),
  });

  win = createMainWindow({
    preload: join(import.meta.dirname, '../preload/index.cjs'),
    devUrl,
    indexHtml: join(import.meta.dirname, '../renderer/index.html'),
    icon,
    shouldHideOnClose: () => !quitting && (core?.settings.closeToTray ?? false),
  });
  win.once('ready-to-show', () => {
    if (!startHidden) win?.show();
  });

  win.on('blur', () => lock.away());
  win.on('hide', () => lock.away());
  win.on('focus', () => lock.back());
  powerMonitor.on('suspend', () => lock.lockNow());
  // macOS and Windows; on Linux the window losing focus starts the clock.
  powerMonitor.on('lock-screen', () => lock.lockNow());

  library?.subscribe(() => {
    send(CH.changed);
    account?.notifyLocalChange();
  });
  account?.onStatus(() => send(CH.accountChanged));
  // A device asking to join: tell the user once per device, even while the window is hidden in the tray.
  const notifiedJoins = new Set<string>();
  account?.onStatus(() => {
    for (const d of account?.getStatus().joinRequests ?? []) {
      if (notifiedJoins.has(d.id) || !Notification.isSupported()) continue;
      notifiedJoins.add(d.id);
      const n = new Notification({ title: 'Approve new device?', body: `${d.name} wants to join your Clipply account. Open Clipply to review it.`, icon });
      n.on('click', () => win && showWindow(win));
      n.show();
    }
  });

  if (core) {
    await core.start();
    await account?.init();
    account?.startScheduler();
    log.info('clipboard history ready', { items: library!.list().length, corrupt: library!.corruptCount });
  }

  // An AppImage update lands under a new versioned file name, and a switch between AppImage and .deb
  // changes the path entirely: point autostart and the shortcut at this binary.
  // After core.start(): core.settings throws until settings are loaded.
  if (app.isPackaged) {
    if (core?.settings.launchAtLogin) applyAutostart(true);
    if (process.platform === 'linux') void gnomeShortcutInstalled().then((on) => (on ? installShortcut() : undefined)).catch((error: unknown) => log.debug('shortcut refresh failed', { error }));
  }

  tray = createTray({
    icon,
    isMonitoring: () => core?.settings.monitoring ?? false,
    toggleWindow: () => win && toggleWindow(win),
    showWindow: () => win && showWindow(win),
    setMonitoring: (on) => void core?.updateSettings({ monitoring: on }),
    queued: () => core?.queued ?? 0,
    nextClip,
    quit: () => {
      quitting = true;
      app.quit();
    },
  });
  core?.onStatusChange(() => {
    tray?.refresh();
    send(CH.statusChanged);
    autoCheckUpdates();
  });
  autoCheckUpdates(true);

  // X11 key grab: works on X11 sessions; on GNOME Wayland the GNOME custom shortcut is used instead.
  try {
    if (globalShortcut.register(GLOBAL_SHORTCUT, () => win && toggleWindow(win))) globalShortcutActive = GLOBAL_SHORTCUT;
    nextShortcutActive = globalShortcut.register(NEXT_SHORTCUT, nextClip);
  } catch (error) {
    log.warn('global shortcut unavailable', { error });
  }

  app.on('second-instance', (_e, argv) => {
    if (argv.includes('--next-clip')) return nextClip();
    if (!win) return;
    if (argv.includes('--toggle')) toggleWindow(win);
    else showWindow(win);
  });
  app.on('window-all-closed', () => {
    // Background operation: the tray keeps the app alive.
  });
  app.on('before-quit', () => {
    quitting = true;
  });
  app.on('browser-window-focus', () => {
    void account?.sync();
    autoCheckUpdates();
  });
  app.on('will-quit', () => {
    if (provider instanceof HelperClipboardProvider) provider.dispose();
    account?.stopScheduler();
    globalShortcut.unregisterAll();
    screenshotWatch?.close();
    void core?.stop();
    void ocr.stop();
    tray?.destroy();
    db.close();
  });
}
