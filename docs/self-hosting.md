# Self-hosting the Clipply server

Everything in `deploy/` runs the API, MongoDB and Caddy (HTTPS) on one machine with Docker Compose.
Only Caddy publishes ports (80, 443). MongoDB is on an internal Docker network with no route in or out
and no published port. The server only ever stores ciphertext; keys never leave the devices.

Database and storage are the deployer's choice, made once in `deploy/.env`. The apps only need the
server's address.

## Setup

1. Point a DNS name (for example `clipply.example.com`) at the machine. Ports 80 and 443 must reach it,
   so Caddy can get a Let's Encrypt certificate.
2. `cp deploy/.env.example deploy/.env` and fill it in:
   - `CLIPPLY_DOMAIN`: the DNS name.
   - `JWT_SECRET`: `openssl rand -base64 48`. `CRON_SECRET`: `openssl rand -hex 24`.
   - `MONGODB_URI`: empty for the bundled MongoDB, or your own replica set or Atlas cluster.
   - `STORAGE`, exactly one: `disk` (the `blobs` volume) or `cloudinary` (plus the three `CLOUDINARY_*` values).
3. From the repository root: `docker compose -f deploy/docker-compose.yml up -d --build`.
4. Check `https://<CLIPPLY_DOMAIN>/v1/health` answers `{"ok":true}`.
5. Create an account and get its one-time invite code (valid 24 hours):
   `docker compose -f deploy/docker-compose.yml exec api node invite.mjs --name "Your name"`
6. In the app: Settings, Server, Configure: `https://<CLIPPLY_DOMAIN>`, Save. Then on the Devices screen,
   enter the invite code. That device is the account's first device and gets the recovery key.

On start the API checks its configuration and stops, naming the variable to fix, when:
- the database is unreachable or not a replica set (every sync write is a transaction);
- `STORAGE=disk` and `STORAGE_DIR` cannot be written, read and cleaned;
- `STORAGE=cloudinary` and Cloudinary does not accept the keys.

See why with `docker compose -f deploy/docker-compose.yml logs api`.

The server cleans up deleted blobs and old tombstones itself every 6 hours.

## Accounts and devices

There is no Google or password sign-in. Every device signs in once with a one-time code (single use, stored
on the server only as a hash):

- **New account:** `node invite.mjs --name "<name>"` on the server (as in Setup). One account per person;
  names are unique, ignoring case.
- **Another device for an account:** on a connected device, Devices, Add a device, **Show a join code**
  (valid 15 minutes). Enter it on the new device, then connect it with the QR code or approve it there.
- **No connected device can show a code** (all signed out or lost): `node invite.mjs --join "<name>"` on the
  server. The device joins as waiting; it reads nothing until another device approves it or you enter the
  recovery key on it.

A code only lets a device into the account. It never unlocks clips: that takes approval by a connected device or the recovery key.

## Switching storage

Changing `STORAGE` alone leaves existing images and files in the old storage, where the server no longer
looks. Copy them first, in this order:

1. `docker compose -f deploy/docker-compose.yml stop api` (no uploads while copying).
2. In `deploy/.env`, set `STORAGE` to the new storage. Keep the old storage's variables
   (`STORAGE_DIR` or `CLOUDINARY_*`) set.
3. `docker compose -f deploy/docker-compose.yml run --rm api node migrate-storage.mjs --from <old: disk|cloudinary>`.
   It checks both storages, then copies every stored blob under the same key. It can be run again.
4. `docker compose -f deploy/docker-compose.yml up -d api`.

The old copies stay where they were. Delete them once everything works.

## Server address in the apps

Until an address is set, Clipply works on the device only: capture and history work, sync and devices
stay off. The first start shows the address dialog once; afterwards it is Settings, Server.

The address changes only while signed out. If the device was connected to an account on the previous
server, its local history and keys are removed when the address changes, like a sign-out. Clips already
synced stay on that server. Addresses must be `https://`; plain `http://` is accepted only for
`localhost` (development).

## Backups

Back up the `mongo` and `blobs` volumes together (or your own MongoDB and Cloudinary). Both hold only
ciphertext, but they are still the account's data. `deploy/.env` holds credentials; keep it private.

## Security notes

- Changing `JWT_SECRET` signs every device out and makes all pending disk upload/download links invalid.
- The bundled MongoDB runs without authentication: it is reachable only by the API container on the
  internal network. Do not publish its port.
- The API trusts `X-Real-IP` from Caddy for rate limiting; Caddy sets it from the connection. Do not
  expose the API container directly.
