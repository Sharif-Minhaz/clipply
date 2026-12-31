# Clipply

**End-to-end encrypted clipboard history, synced between Ubuntu and Android. Self-hosted.**

Copy text, links, code, images or files on one device and find them on the other. Everything is encrypted on the device before it leaves, so your server only ever stores ciphertext.

- **Apps:** ready to install from [GitHub Releases](https://github.com/Sharif-Minhaz/clipply/releases/latest). No server address is built in; each app asks for yours.
- **Server:** you run it, once, with Docker or on free tiers (Vercel, MongoDB Atlas, Cloudinary). There is no Clipply cloud and no account with the developer.
- **No server?** Clipply still works on one device, encrypted at rest.

| Platform | Download |
|---|---|
| Android 7.0+ | `Clipply-<version>.apk` |
| Ubuntu / Debian (x64) | `clipply_<version>_amd64.deb` or `Clipply-<version>-x86_64.AppImage` |
| Windows 10/11 (x64, preview) | `Clipply-Setup-<version>.exe` |

Not on the Play Store: GitHub Releases is the only official channel for the apps.

| Ubuntu (desktop) | Android |
|---|---|
| ![Clipply on Ubuntu: sidebar, search field with the Ctrl F hint, type filters and the clip list; the image clip under the pointer shows its buttons, including text scan](docs/screenshots/desktop-ui.png) | ![Clipply on Android: search, type filters, clip list with a scan button on the image clip, and bottom navigation](docs/screenshots/android-ui.png) |

Search, keyboard navigation, on-device text recognition in images (OCR), text transforms, rich text and file previews (PDF, images, audio, video, CSV), voice clips, near-duplicate finder, favorites, named clips, reusable snippets with blanks to fill in, undo for deletes, a trash that keeps deleted clips for 7 days, an app lock, an Android home screen widget, QR codes for sharing a text, secret links that open a text, image or file once for someone without Clipply, clips that delete themselves, filters by device and date, and pasting several clips in order. Capture on Android: share sheet, text selection, Quick Settings tile, screenshots.

## Get started

1. **Run your server:** with Docker on your own machine ([docs/self-hosting.md](docs/self-hosting.md)) or on Vercel ([docs/deployment.md](docs/deployment.md)). You set a **server password** (`SIGNUP_PASSWORD`) there; keep it private.
2. **Install the apps** ([below](#install-and-verify)) and enter your server's address when asked (later: **Settings → Server**).
3. **First device:** **Devices → First device: create my account**, enter an account name and the server password. Save the **recovery key** it shows once.
4. **More devices:** **Devices → Add this device to my account** shows a QR code; scan it from your connected phone (**Devices → Add a device → Scan its QR code**) and the device is signed in and connected. Without a camera: a join code from a connected device (**Devices → Add a device → Show a join code**), or the account name and server password. Then connect it from a device you already use (QR code or matching codes), or enter the recovery key on it.

Neither the server password nor a join code unlocks your clips: only your devices and your recovery key do.

## Privacy

- Keys are created on your devices and never reach the server in readable form; [libsodium](https://doc.libsodium.org/) only (XChaCha20-Poly1305, X25519, Ed25519).
- The server sees account and device names, item counts, padded sizes and timing; never content, titles, types or keys.
- A new device gets your keys only from one of your devices or the recovery key. The server cannot add one.
- No analytics, ads or crash reporting.

Details, real server data and known limitations: [docs/security.md](docs/security.md). Specification and threat model: [docs/encryption.md](docs/encryption.md).

## Install and verify

```sh
sha256sum -c SHA256SUMS --ignore-missing                              # checksums
gh attestation verify Clipply-<version>.apk --repo Sharif-Minhaz/clipply  # CI-built releases only
apksigner verify --print-certs Clipply-<version>.apk
# Signer #1 certificate SHA-256 digest: a85db1c3d51077d20c3cc775b2a1942d87def0fa1ad3979e928c8f87e9ba1293
```

- **Android:** open the APK, allow "Install unknown apps", and choose "Install anyway" if Play Protect warns. Updates install only if signed with the certificate above.
- **Ubuntu** (24.04 / GNOME 46): `sudo apt install ./clipply_<version>_amd64.deb`, or run the AppImage. **Settings → Add shortcut** registers `Super+V`.
- **Updates:** each app checks GitHub Releases at most once a day and installs only when you tap **Update** (turn off in **Settings → Updates**).

## Development

```text
apps/
  desktop/   Electron 45 + React 19: clipboard capture, tray, shortcuts, safeStorage
  mobile/    Capacitor 8 + React 19 + Kotlin: capture entry points, Keystore, WorkManager
  server/    Express 5 (Docker or Vercel): auth, devices, vault, sync, storage, cleanup
packages/
  shared-schemas  Zod schemas for every wire format
  crypto          libsodium: item encryption, keyring, envelopes, recovery, backups
  sync-engine     capture, dedupe, encrypt, store, push/pull, vault protocol
  database        SQLite migrations and repositories
  api-client      typed HTTP client
  ui              shared React UI for both apps
  logger          logger with recursive redaction of content and secrets
scripts/          release pipeline (release.mjs)
```

Node 24+; Android builds need JDK 21+ and the Android SDK. Copy the `.env.example` in each app.

```sh
npm install
npm run gate                 # typecheck + tests in every workspace
npm run desktop:dev          # desktop with hot reload
npm run desktop:dist         # AppImage + deb in apps/desktop/dist/
npm run server:dev           # local API (server:build for the Vercel bundle)
npm run android:debug        # debug APK (android:install:usb / android:install:wifi to install)
npm run android:live         # live reload on the phone via adb reverse (android:live:wifi too)
npm run android:logs         # WebView console, Kotlin and WorkManager logs
npm run android:release      # release APK, signed when apps/mobile/android/keystore.properties exists
npm run icons:android -w @clipply/mobile   # regenerate launcher icons from apps/mobile/assets/
```

Releases: `npm run publish:ci [-- patch|minor|major]` ([docs/release.md](docs/release.md)). Ubuntu 24.04 development setup (AppArmor): [docs/desktop.md](docs/desktop.md#development-on-ubuntu-2404).

## Documentation

[Self-hosting](docs/self-hosting.md) · [Deployment](docs/deployment.md) · [Security](docs/security.md) · [Encryption](docs/encryption.md) · [Code overview](docs/code-overview.md) · [Architecture](docs/architecture.md) · [Synchronization](docs/synchronization.md) · [Backend](docs/backend.md) · [Desktop](docs/desktop.md) · [Android](docs/android.md) · [Release](docs/release.md) · [Roadmap](docs/development-roadmap.md)

## License

[MIT](LICENSE)
