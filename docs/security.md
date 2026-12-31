# Security and privacy in detail

What the server sees, how the encryption works, what a real server holds, and the known limits. The short
version is in the [README](../README.md#privacy).

## What the server sees

- Keys are created on your devices and never reach the server in readable form. Your server, its database and its blob storage only receive ciphertext.
- Signing in (the server password or a join code) identifies the account only; it does not derive or unlock any key. Taking over the server or its password does not decrypt your history.
- A new device gets your keys only after you pair it with an existing one (QR code, or a 12-digit code between two computers). The server cannot add a device by itself.
- No analytics, ads, crash reporting or third-party SDKs. Network traffic goes to your Clipply server, Cloudinary if your server stores blobs there, GitHub (update check, see [below](#in-app-update-check)) and, if link previews are on, the linked page's preview image.

| Data | Server can read? | Notes |
|---|---|---|
| Clip content, images, files, thumbnails | No | Per-item key, XChaCha20-Poly1305; blobs go to the server's disk or Cloudinary as opaque private files |
| Type, title, favorite, pinned, text recognized in images, source device, timestamps | No | Inside the encrypted `meta` field; filtering and search run locally |
| Text, image or file behind a secret link, with its name and type | No | AES-256-GCM; the key is only in the part of the link after the `#`. Deleted when opened, or after 24 hours |
| Vault keys, device private keys, recovery key | Never sent | Only public keys and sealed keyrings reach the server |
| Exact content length | No | Padded to size buckets (256 B / 4 KiB / 64 KiB steps) |
| Account name, device names, platform, app version, last-seen time | Yes | Needed for the account and the Devices screen before unlock |
| Item count, padded sizes, sync timing, number of secret links made per day | Yes | Unavoidable for any sync service |
| IP address | Yes | Seen by your host; the API keeps it only in rate-limit counters (sign-in, opening a secret link), deleted within ~2 minutes |

The server orders, stores and authorizes. It never holds a key that could decrypt your data.

## Architecture

```text
 Ubuntu PC — Electron (apps/desktop)                Android phone — Capacitor + Kotlin (apps/mobile)
 ┌───────────────────────────────────────┐          ┌───────────────────────────────────────┐
 │ renderer: shared React UI (packages/ui)│          │ WebView: shared React UI (packages/ui) │
 │        ▲ IPC (fixed channels, Zod)     │          │  + sync-engine + crypto (TypeScript)   │
 │ main process:                          │          │  + SQLite (capacitor-sqlite)           │
 │  clipboard helper (XWayland) ─┐        │          ├───────────────────────────────────────┤
 │  screenshot watcher ──────────┤        │          │ Kotlin (runs without the WebView):     │
 │  sync-engine + crypto (TS) ◄──┘        │          │  share / tile / text-select / screenshot│
 │  SQLite (node:sqlite)                  │          │  → encrypt → Keystore inbox → WorkManager│
 │  keys: safeStorage → GNOME Keyring     │          │  keys: Android Keystore                │
 └──────────────────┬────────────────────┘          └──────────────────┬────────────────────┘
                    │        HTTPS · JSON · ciphertext only            │
                    └──────────────────────┬───────────────────────────┘
                                           ▼
                    ┌─────────────────────────────────────────────────┐
                    │ Clipply API — Express 5, your server (apps/server)│
                    │ stateless · auth · devices · vault · sync ·      │
                    │ storage signatures · scheduled cleanup           │
                    └──────────┬──────────────────────────┬───────────┘
                               ▼                          ▼
                    MongoDB                      server disk or Cloudinary (private)
                    encrypted items, sealed      encrypted image / file blobs (> ~48 KB),
                    keyrings, minimal metadata   via short-lived signed links
```

Both apps run the same TypeScript core (`packages/sync-engine`, `crypto`, `database`, `ui`); each platform supplies only clipboard access, secure key storage and the UI shell. Sync is offline-first: local SQLite holds the same ciphertext as the server and is the source of truth, changes go through an outbox, the server numbers each accepted change (`seq`) and devices pull everything after their cursor. Details: [docs/architecture.md](architecture.md), [docs/synchronization.md](synchronization.md).

## Encryption

All cryptography is [libsodium](https://doc.libsodium.org/), except WebCrypto for backup passphrases (PBKDF2) and secret links (AES-256-GCM, which the reader's browser has built in); no custom ciphers. Code: [packages/crypto](../packages/crypto/src). Full specification and threat model: [docs/encryption.md](encryption.md).

- **Content and key wrapping:** XChaCha20-Poly1305 (256-bit key, random 192-bit nonce).
- **Keyring delivery to a device:** X25519 sealed boxes. **Signatures** on keyrings and recovery proofs: Ed25519.
- **Sub-keys:** BLAKE2b KDF. **Duplicate detection:** BLAKE2b keyed hash with a key derived from the vault key.
- **Length hiding:** ISO/IEC 7816-4 padding to size buckets.

Key hierarchy:

- **Device key-pair** (X25519 + Ed25519): created on each device, never leaves its secure storage.
- **Keyring** (only on your devices): vault keys per epoch (random 256-bit, a new one after each device removal), the roster of authorized devices and their public keys, and the recovery public keys.
- **Per item:** a fresh random 256-bit DEK encrypts `meta`, `body`, `thumb` and recognized text (`ocr`); files over 10 MB (up to 100 MB) are encrypted and uploaded in 4 MB chunks; the DEK is stored encrypted with the current vault key. Each ciphertext is bound to `clipply/v1/<itemId>/<field>` as associated data, so the server cannot swap fields or items.
- **Recovery key** (256-bit, 55 characters, shown once): derives a key-pair that opens a server-held copy of the keyring sealed to it.

Flow: the copying device encrypts locally, writes the ciphertext and an outbox row in one SQLite transaction, then pushes. Images and files upload to blob storage (the server's disk or Cloudinary) with an API-issued signature. Other devices pull, unwrap the DEK with the vault key of the item's `keyEpoch`, and decrypt `meta` and text into an in-memory index. Blobs are fetched on demand via a 10-minute signed URL and decrypted in memory; plaintext is never written to disk.

In short: private keys never move. The vault key travels only inside an envelope sealed to one device's public key and signed by the device it paired with.

## Real server data

Screenshots of the developer's own MongoDB Atlas database and Cloudinary account, i.e. what a server operator sees. (Self-hosted servers with disk storage keep the same ciphertext as files instead of Cloudinary assets.)

- **`clipboard_items`:** `dek`, `meta` and `body` are ciphertext; only ids, key epoch, rev/seq counters, a `deleted` flag and server timestamps are readable.
  ![MongoDB Atlas clipboard_items collection: dek, meta and body fields are long random-looking base64 strings](screenshots/mongodb-clipboard-items.png)
- **`device_key_envelopes`:** keyrings sealed to one device each, with an Ed25519 signature and `signerDeviceId`; `epoch: 2` shows a rotation after a device removal. Earlier envelopes live in `device_key_envelope_history` (365 days).
  ![MongoDB Atlas device_key_envelopes collection: sealed keyrings with signatures](screenshots/mongodb-key-envelopes.png)
- **`users`:** account name, `seq` counter, `keyEpoch`, and `vault.recovery` (recovery public keys plus the keyring sealed to them).
  ![MongoDB Atlas users collection: account name, seq counter, keyEpoch and a sealed recovery envelope (older screenshot, still showing the googleSub and email fields from Google sign-in)](screenshots/mongodb-users.png)
- **`devices`:** name, platform, app version, status (`pending` / `authorized` / `revoked`) and public keys only; revoked records are deleted after 30 days.
  ![MongoDB Atlas devices collection: device name, platform, app version, status and public keys](screenshots/mongodb-devices.png)
- **`encrypted_objects`:** which Cloudinary blob belongs to which item, padded size and lifecycle state; no content or file names.
  ![MongoDB Atlas encrypted_objects collection: itemId, size and upload status per Cloudinary blob](screenshots/mongodb-encrypted-objects.png)
- **`sessions`:** refresh tokens stored only as SHA-256 hashes; `previousHash` detects replay of a rotated token. The old token still renews for 5 minutes, so a device that lost the answer on a bad connection is not signed out; the token replaced that way is kept in `replacedHashes`, and presenting it revokes the session.
  ![MongoDB Atlas sessions collection: SHA-256 token hashes, previous hash, revoked flag, expiry](screenshots/mongodb-sessions.png)
- **`sync_events`:** push results keyed by `opId` so retries are idempotent; deleted after 7 days.
- **`shares`:** ciphertext behind secret links, under the SHA-256 of the link's id, with its end time; nothing says who made it. (`join_codes` and `rate_limits` are the only other collections.)
  ![MongoDB Atlas sync_events collection: op ids with their push result, expiring after 7 days](screenshots/mongodb-sync-events.png)
- **Cloudinary folders:** `clipply/<userId>/<itemId>/`, no thumbnails because nothing is decodable.
  ![Cloudinary media library: folders named by random ids, no image thumbnails](screenshots/cloudinary-folders.png)
- **Cloudinary asset:** "No preview available", Format N/A, Delivery type Private; downloads need a 10-minute signed URL from the API.
  ![Cloudinary asset details: Format N/A, No preview available, Delivery type Private](screenshots/cloudinary-asset.png)

A full dump yields account names, device names and encrypted blobs, not clipboard content.

## Devices, recovery key and removal

- **First device:** creating the account creates the vault, the device key-pair and a **recovery key** (shown once). Save it; it cannot be shown again or reset.
- **Adding a device:** sign in as in [Get started](../README.md#get-started); the new device stays `pending` with no access to items, and your other devices show "*Device* wants to join your account". Pair by QR code (either device shows it, the phone scans: **Devices → Scan its QR code** or **Devices → Show this device's QR code**; a new device shows its QR on the sign-in screen, and scanning it there signs it in too). The code carries a fingerprint of the showing device's public keys and a one-time secret valid 10 minutes that never passes through the server. Two computers without a camera: tap **Approve** and compare the 12-digit code on both screens. The approving device then seals the keyring to the new device and signs it.
- **Lost every device:** enter the recovery key on a new device. It proves possession with a signature (the key is never sent) and opens the recovery copy of the keyring. Losing all devices and the recovery key means nobody, including the developer, can decrypt the history.
- **Removing a device:** its sessions and keyring copy are revoked immediately. A remaining device rotates the vault key, so later items use a key the removed device never had; if it ever held the recovery key, a new one is generated. You can also replace the recovery key at any time.
- **Signing out** deletes this device's keys and local history only; the server copy is untouched.

Protocol details: [docs/encryption.md §5](encryption.md#5-protocols).

## Protection on the device

- **Keys:** Android wraps the keyring, device keys and session with a non-exportable AES-256-GCM key in the Android Keystore. Ubuntu uses Electron `safeStorage` (GNOME Keyring / libsecret) and refuses to store keys if no keyring is available.
- **Local database:** the same ciphertext as the server; no plaintext index on disk (desktop file is `0600`). Search decrypts into memory after unlock.
- **Images:** shown and copied from memory (`blob:` URLs, Android content provider); no plaintext file is written.
- **Android backups:** `allowBackup="false"`, cloud backup and device transfer excluded.
- **Logs:** content and secrets redacted; desktop log at `~/.config/Clipply/logs/main.log` (`0600`, rotated at 2 MB).
- **App lock** (optional): keeps out someone holding the unlocked phone or sitting at the unlocked computer. It is not another layer of encryption: whoever can read this login's files and keyring on the desktop does not need the passcode.
- **Home screen widget** (Android, only if you place it): shows clip text to anyone who sees the home screen. Its copy of the texts is Keystore-encrypted, and removed with the widget, on sign-out and by the app lock.
- **Microphone:** used only while you record a voice clip, and released when you stop or Clipply is hidden. The desktop window refuses every other browser permission, the camera included.
- **Password-manager clips** are skipped (Android `EXTRA_IS_SENSITIVE`, Linux `x-kde-passwordManagerHint`).

## Android permissions

From [AndroidManifest.xml](../apps/mobile/android/app/src/main/AndroidManifest.xml):

| Permission | Why |
|---|---|
| `INTERNET` | Sync, sign-in, encrypted blob upload/download |
| `POST_NOTIFICATIONS` (13+) | Only when you first choose "Paste in order"; its notification offers the next clip and never shows any text |
| `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS` | Only when you first record a voice clip; the microphone is released when you stop, close the recorder or leave Clipply |
| `READ_MEDIA_IMAGES` (13+) / `READ_EXTERNAL_STORAGE` (12 and below) | Only if you enable "Import new screenshots"; only new files in `Screenshots` |
| `REQUEST_INSTALL_PACKAGES` | Only to open the installer for Clipply's own APK when you tap **Update** |

QR scanning uses Google Play services' code scanner, so no camera permission is needed. Android 10+ blocks background clipboard reads and Clipply does not bypass it: capture happens on app open (optional), share sheet, text selection "Save to Clipply", the Quick Settings tile, and opt-in screenshot import. No foreground service, polling or wake locks. Details: [docs/android.md](android.md).

## In-app update check

On start, then at most once a day on focus, each app sends one anonymous `GET https://github.com/Sharif-Minhaz/clipply/releases/latest` and reads only the version from the redirect; drafts and pre-releases are ignored, and the release link is built from the version, not taken from the response. Nothing downloads until you tap **Update**: the AppImage and deb are checked against the SHA-512 in `latest-linux.yml` (deb installs via `dpkg` and asks for your admin password); Android opens the system installer. Turn off automatic checks in **Settings → Updates**. Code: [update.ts](../packages/sync-engine/src/update.ts), [updater.ts](../apps/desktop/electron/main/updater.ts), `installUpdate` in [ClipplyNativePlugin.kt](../apps/mobile/android/app/src/main/java/co/lazycoders/clipply/ClipplyNativePlugin.kt).

## Known limitations
- **Clips that delete themselves:** the time is encrypted, so the server cannot act on it. The first of your devices that is running Clipply deletes the clip everywhere; until then its ciphertext stays on the server. Lists hide it at once on every device. A device on a version from before this feature ignores the time, and drops it if it edits the clip. The system clipboard and other apps keep what was already pasted.
- **Trash:** a deleted clip stays for 7 days, encrypted like every other clip, on your devices and the server. Use "Delete for good" in the trash for something secret. The server cannot tell what is in the trash, so a device running Clipply has to do the final delete.
- Malware running as you on an unlocked device can read what you can read.
- The metadata in [the table above](#what-the-server-sees) is visible to the server and its hosts.
- The server can withhold changes or replay an older item version; it cannot read or forge content.
- A removed device colluding with the server could briefly target a device that has not synced since the removal.
- A pairing QR code seen by someone else is as sensitive as the 12-digit code; it expires after 10 minutes and is single-use.
- Whoever has a secret link first can open it, and whoever runs the server could change the page that decrypts it. It cannot be taken back once sent; it ends after 24 hours. A photo is sent unchanged, with any location saved in it.
- Backups (export/import) use PBKDF2-SHA256 with 600,000 iterations; a weak passphrase is the weak point. Files over 10 MB are not included.
- Files over 10 MB need a server of at least this version and reach other devices only on this app version or newer; older apps list them but cannot open them.
- Android: no push notifications; new items appear when you open the app. Text, images and files up to 10 MB captured while the app is closed upload in the background; larger files and very large photos (over 24 megapixels) upload when you open it.
- GNOME Wayland: copies from native Wayland apps cannot be attributed, so "excluded apps" works only for X11/XWayland windows.

Full threat model: [docs/encryption.md §8](encryption.md#8-threat-model).
