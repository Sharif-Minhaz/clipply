# Ubuntu desktop

Status: **Phase 2 implemented** (`apps/desktop`). Verified on Ubuntu 24.04 / GNOME 46 Wayland unless marked otherwise.

## Environment measured (2026-11-22)

Ubuntu 24.04.5, GNOME Shell 46.0, Wayland session (`XDG_SESSION_TYPE=wayland`, XWayland on `:0`), AppIndicator extension enabled.

Probe: from a background shell (no focused window), `xclip -o -selection clipboard -t TARGETS` returned the targets of content copied in a Wayland/XWayland app. Mutter mirrors the Wayland clipboard into the XWayland selection, so **an X11 client can read the clipboard without focus on GNOME 46**. `wl-paste` also worked but steals focus with a helper surface — unsuitable for monitoring.

## Clipboard providers

`ClipboardProvider` interface (start, stop, onClipboardChanged, readCurrentClipboard) with:

1. **ElectronClipboardProvider** (implemented, `electron/main/clipboard/provider.ts`): polls Electron 45's async clipboard (`clipboard.read()`, ~4–5 ms) every 750 ms in the main process. Change detection compares SHA-256 digests (no plaintext kept between polls); image bytes are re-read only when the X `TIMESTAMP` target changes. Precedence: image → copied files (`text/uri-list` with only `file://` URIs: the contents of each, ≤ 100 MB each, at most 20 files and 200 MB per copy; the helper passes paths, the main process reads them) → plain text → HTML-only. With **Keep formatting of copied text** on (off by default), a copy that has both and real formatting (`hasFormatting`: emphasis, links, lists, tables, headings, images; not styled spans or syntax colours) is kept as rich text, unless its text is a link or code or the HTML is over 512 KB. The provider always offers both; `DesktopCore` applies the setting. Folders, oversize files or too many files are captured as their paths (text). The first poll after start only records a baseline.
   - **XWayland is needed for background reads on GNOME Wayland**: a native Wayland client can read the clipboard only while focused. But an XWayland window is drawn at 1x and stretched under fractional scaling (measured blurry at 125% on GNOME 46, which lacks `xwayland-native-scaling`). So the window runs as a native Wayland client and a windowless helper — the same binary with `--clipboard-helper --ozone-platform=x11` (`clipboard/helper.ts`, `helperProcess.ts`) — polls the clipboard and streams captures over stdio (JSON lines, bytes base64; images as PNG, decoded in the main process). It exits when the main process closes its stdin and is restarted with backoff if it dies. Verified live: main process native Wayland, helper on XWayland, a `wl-copy` from another client captured. X11 sessions use the in-process provider.
   - Verified: with the window hidden and unfocused, three xclip text copies were captured; an item flagged `x-kde-passwordManagerHint` was skipped; database + WAL contained no plaintext.
   - Trade-off: XWayland windows may look blurry with fractional scaling.
2. **XFixesProvider** (not built): event-driven selection-owner notifications instead of polling would need a native helper. Polling costs ~4–5 ms per 750 ms and was kept.
3. **GnomeShellExtensionProvider** (fallback): a bundled extension listens to `Meta.Selection` `owner-changed` and forwards over session D-Bus. Needed if a future GNOME stops mirroring to XWayland, or for native-Wayland Electron.

Pure X11 sessions use provider 1 unchanged. KDE and wlroots compositors also bridge the clipboard to XWayland, so the same provider should work there, but only GNOME 46 was tested. A `wl-paste --watch` provider (data-control protocol) would make native-Wayland capture event-driven on KDE/wlroots; GNOME 46 lacks that protocol, so it was not built.

Privacy: content whose targets include `x-kde-passwordManagerHint` (KeePassXC and others) is skipped (verified). When the clipboard holds both plain text and HTML, plain text is captured; HTML is kept only when no text is offered (copied back as HTML + text).

**Excluded apps** (`excludedApps`, window classes): when a change is seen, `xprop` reads the focused window's `WM_CLASS`; matches are skipped. Works on X11 sessions and for XWayland windows. On GNOME Wayland a focused native Wayland window reports `_NET_ACTIVE_WINDOW = 0x0` (measured), so its copies cannot be attributed and are captured. The focused app is a proxy for the source: a copy made and followed by a focus switch within one poll (750 ms) may be misattributed.

**Files**: file items cannot be put back on the clipboard (that would need a plaintext file on disk); “Save” writes the contents to a location the user picks.

## Screenshots

GNOME's screenshot UI saves to `$(xdg-user-dir PICTURES)/Screenshots` and copies the image to the clipboard. Watch that directory with `fs.watch` (inotify, no scanning) and capture image clipboard events. Dedupe by hashing decoded pixels (`nativeImage.toBitmap()`), because the file (PNG) and the clipboard image encode the same pixels differently. Verified live: a file dropped in the watched folder was imported (`source: screenshot`), and the same image then copied to the clipboard was recognised as a duplicate. The folder is configurable (`screenshotDir`); the default uses the English folder name, so localized systems need the setting. Only files written after start are imported. If the folder does not exist yet (GNOME creates it with the first screenshot), the watcher waits on the parent and starts when it appears, including the file that created it.

## Text in images (OCR)
Languages are chosen in Settings (English always; Bengali by default; Arabic, Hindi, Japanese). Each gets its own pass (`<lang>+eng`) and the one with the highest page confidence wins, stopping early at 85: measured, the right language reads at 91–95 and a wrong one below 60, while all languages in a single pass turned Arabic words into Bengali digits.

OCR runs only when the user presses **Copy text** in the image viewer, or the scan button on an image card, which opens the viewer and starts at once (a scan animation covers the image meanwhile): `ClipLibrary.recognize` passes the image to `recognizeText`, stores the result in the item and the viewer copies it. The text then opens in an editable box under the image (Close hides it): edits change only what **Copy text** (or Ctrl+Enter) copies next, not the stored text. **Scan again** replaces a stored result. Desktop uses tesseract.js 7 (English after the other language; the order matters) in a worker thread (`electron/main/ocr/`): `ocr-worker.js` is its own electron-vite entry, and the build copies the tesseract core `.wasm` files and every language's `.traineddata.gz` next to it, so nothing is downloaded. In Node, tesseract.js 7 always loads the full (non-LSTM-only) core, so those are the `.wasm` files shipped. The worker starts on first use and stops after 60 s idle. `out/main/**` is unpacked from the asar because worker threads need real files. The viewer copies all of the text; the stored copy (trimmed to 1400 bytes, about 460 Bengali characters) lives in the encrypted item `meta` and is searchable.

Electron 45 downloads its binary on first use instead of at `npm install`. If `npm run desktop:dev` fails with `Electron uninstall`, run `npx install-electron`. Ubuntu then needs the sandbox helper owned by root, again after every Electron download: `sudo chown root:root node_modules/electron/dist/chrome-sandbox && sudo chmod 4755 node_modules/electron/dist/chrome-sandbox`.

## Keyboard
Opening the window focuses the search; Ctrl+F (or `/` outside a text field) focuses it any time, and the empty field shows the Ctrl F hint. ↓ moves from the search into the list, ↑/↓ move between clips (←/→ too in the Media grid), Enter/Space act on the focused clip. Enter in the search copies the first match. A copy started from the keyboard hides the window, so the previous app has focus again for pasting.

## Paste in order

Select text clips, then **Paste in order**: the first goes on the clipboard, and **Super+Shift+V** (Windows: Alt+Shift+N) or the tray's **Copy next clip** puts the next one there. No desktop tells an app that something was pasted, so Clipply cannot advance by itself.

- The queue (`DesktopCore.pasteInOrder`, `nextInQueue`) holds clip ids in memory only. Clips deleted meanwhile are passed over, formatting is dropped, and nothing is captured again.
- Clipply is in the background at that moment, where a Wayland client may not set the clipboard. The X11 helper process writes it instead (`HelperClipboardProvider.writeText`). Checked on 2026-12-23 in a headless GNOME Shell 46: with no window and no focus, GNOME's clipboard held each text.
- On GNOME the shortcut is a second custom keybinding (`clipply-next`, runs `--next-clip`), added together with Super+V; packaged builds add it on start where Super+V is already set up.

## App lock

Settings, App lock: a passcode asked for on start and after 5 minutes without the window in focus, and at once on suspend (also on screen lock on macOS and Windows). `main/lock.ts` keeps a salted scrypt hash in `kv`; five wrong tries make each further one wait 30 seconds.

- While locked, `ipc.ts` refuses every channel but the few in `WHILE_LOCKED`, and the renderer mounts only the lock screen. Capture, sync, the tray and the paste queue go on.
- A forgotten passcode cannot be recovered: the lock screen offers to erase Clipply on this computer (history, keys, sign-in) and start as new.

## Background, tray, autostart, shortcuts

- Window close hides; app keeps running in tray (Ubuntu ships the AppIndicator extension; vanilla GNOME has no tray — the app then stays reachable through the shortcut / launcher). Single-instance lock; `clipply --toggle` from a second instance shows/hides the window.
- Start on login: `~/.config/autostart/clipply.desktop` (Electron's `setLoginItemSettings` does nothing on Linux).
- Global shortcut: `Super+Shift+V` via Electron `globalShortcut` on X11. On GNOME 46 Wayland, X11 key grabs only fire while an X11 window is focused and the GlobalShortcuts portal is not available (expected in GNOME 48+, verify). Settings → "Add GNOME shortcut" registers a GNOME custom keybinding (gsettings `custom-keybindings`, existing bindings preserved) that runs `clipply --toggle`. Unit-tested with a fake gsettings runner; **not executed on this machine** because it edits the user's keybindings.

## Key storage

Electron async `safeStorage` (`gnome_libsecret` here). The vault file (`vault.v1`: device id, keyring, device keys) is written 0600 via atomic rename and re-sealed when the OS reports `shouldReEncrypt`. If the backend is `basic_text`/`unknown`, Clipply refuses to store keys and shows a blocking explanation; capture stays off. A missing or unreadable vault while encrypted history exists is never silently replaced — the user is offered an explicit "delete and start fresh". A passphrase fallback for keyring-less systems (Argon2id, needs `libsodium-wrappers-sumo`) is not implemented.

Database: `clipply.db` via Electron's built-in `node:sqlite` (SQLite 3.54), created 0600 before first open so `-wal`/`-shm` inherit it. No native addons ship with the app.

Logs: redacted JSON lines in `<userData>/logs/main.log` (0600, rotated at 2 MB).

## Windows (preview)

Built as an NSIS installer on a Windows runner (docs/release.md); not yet tried by hand on a Windows machine. The code paths that differ:

- **Clipboard**: `ElectronClipboardProvider` in the main process (`electron-win32`); any Windows process may read the clipboard unfocused, so there is no helper process. Password-manager copies are skipped when they carry `ExcludeClipboardContentFromMonitorProcessing` or `Clipboard Viewer Ignore`, or `CanIncludeInClipboardHistory` = 0. Files copied in Explorer come from `text/uri-list` when Chromium lists one, else from `FileNameW` (the first file only). With no X `TIMESTAMP`, an unchanged image entry is re-hashed at most every 3 s (`IMAGE_RECHECK_MS`), so a second image copied within 3 s of the first shows up a little late.
- **Keys**: safeStorage uses DPAPI (`keyringBackend()` reports `dpapi`; `getSelectedStorageBackend` exists on Linux only).
- **Shortcut** Alt+Shift+V (Win+V belongs to Windows' clipboard history); **autostart** through `app.setLoginItemSettings`; **updates** through electron-updater's NSIS updater, which restarts the app itself.
- **Device**: registers as `platform: 'ubuntu'` (the desktop family; older apps reject other values) with `os: 'windows'`.
- **Not on Windows yet**: per-app exclusions (`activeApp.ts` returns null; finding the focused app needs a native call).

## Packaging

electron-builder (Phase 9) → AppImage and .deb, both auto-updated by electron-updater from GitHub Releases (AppImage replaces itself; .deb installs through a `pkexec` password prompt — verify in Phase 9). better-sqlite3 rebuilt for Electron's ABI.

## Development on Ubuntu 24.04+

On Ubuntu 24.04+ (AppArmor restricts unprivileged user namespaces), `desktop:dev` aborts with "The SUID sandbox helper binary was found, but is not configured correctly". The `.deb` installs an AppArmor profile for `/opt/Clipply/clipply` only; give the development Electron binary the same profile once (repeat if the repo moves):

```sh
E="$PWD/node_modules/electron/dist/electron"
printf 'abi <abi/4.0>,\ninclude <tunables/global>\nprofile clipply-dev "%s" flags=(unconfined) {\n  userns,\n}\n' "$E" | sudo tee /etc/apparmor.d/clipply-dev
sudo apparmor_parser -r /etc/apparmor.d/clipply-dev
```
