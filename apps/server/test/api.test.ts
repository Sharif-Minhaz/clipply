import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createKeyring, generateDeviceKeys, rotateKeyring, toB64 } from '@clipply/crypto';
import { Device } from '@clipply/shared-schemas';

import { REVOKED_DEVICE_TTL_SECONDS } from '../src/db';
import { loadConfig } from '../src/config';
import { signParams } from '../src/modules/storage/cloudinary';
import { restorePath } from '../src/vercel';
import { bearer, credentialsFor, encryptedItem, signIn, SIGNUP_PASSWORD, startHarness, type Harness } from './helpers';

let h: Harness;
beforeAll(async () => {
  h = await startHarness();
});
afterAll(async () => h?.close());

const push = (d: Awaited<ReturnType<typeof signIn>>, ops: unknown[]) => request(h.app).post('/v1/sync/push').set(...bearer(d)).send({ ops });
const upsert = (item: ReturnType<typeof encryptedItem>, baseRev = 0, opId = randomUUID()) => ({ type: 'upsert', opId, baseRev, item });

describe('auth', () => {
  it('stores the device os, learns it on a later sign-in, and stays readable for apps without it', async () => {
    const keys = generateDeviceKeys();
    const id = randomUUID();
    const signInAs = async (os?: string) => request(h.app).post('/v1/auth/password').send({
      ...(await credentialsFor(h, 'dora')),
      device: { id, name: 'desk', platform: 'ubuntu', ...(os ? { os } : {}), appVersion: '0.1.18', keys: { boxPublicKey: toB64(keys.box.publicKey), signPublicKey: toB64(keys.sign.publicKey) } },
    });
    const before = await signInAs();
    expect(before.body.device).not.toHaveProperty('os');
    const after = await signInAs('windows');
    expect(after.body.device).toMatchObject({ platform: 'ubuntu', os: 'windows' });
    expect((await signInAs('beos')).status).toBe(400);
    const list = await request(h.app).get('/v1/devices').set('authorization', `Bearer ${after.body.accessToken}`);
    expect(list.body.devices[0]).toMatchObject({ id, os: 'windows' });
    // Apps before 0.1.18 parse devices with a schema that has no `os`: it is dropped, not rejected.
    const { os: _new, ...legacyShape } = Device.shape;
    expect(z.object(legacyShape).safeParse(list.body.devices[0]).success).toBe(true);
  });

  it('authorizes the first device only; later devices stay pending', async () => {
    const a = await signIn(h, 'alice');
    const b = await signIn(h, 'alice');
    expect(a.auth.device.status).toBe('authorized');
    expect(b.auth.device.status).toBe('pending');
    expect((await request(h.app).get('/v1/sync/head').set(...bearer(b))).body).toEqual({ error: 'device_not_authorized' });
    const devices = await request(h.app).get('/v1/devices').set(...bearer(b));
    expect(devices.body.devices.map((d: { status: string }) => d.status)).toEqual(['authorized', 'pending']);
  });

  it('creates accounts and adds devices only with the server password, by account name', async () => {
    const newKeys = () => ({ boxPublicKey: toB64(generateDeviceKeys().box.publicKey), signPublicKey: toB64(generateDeviceKeys().sign.publicKey) });
    const newDevice = () => ({ id: randomUUID(), name: 'd', platform: 'ubuntu', appVersion: '1', keys: newKeys() });
    const send = (body: object) => request(h.app).post('/v1/auth/password').send({ password: SIGNUP_PASSWORD, device: newDevice(), ...body });

    expect((await send({ name: 'carol', create: true, password: 'wrong' })).body).toEqual({ error: 'wrong_server_password' });
    expect((await send({ name: 'carol', create: false })).body).toEqual({ error: 'unknown_account' });
    const first = await send({ name: 'Carol', create: true });
    expect(first.body).toMatchObject({ user: { name: 'Carol' }, device: { status: 'authorized' } });
    expect((await send({ name: 'CAROL', create: true })).body).toEqual({ error: 'account_name_taken' });
    // Any later device waits for approval, even if no device of the account is authorized any more.
    await h.store.c.devices.updateMany({ userId: first.body.user.id }, { $set: { status: 'revoked' } });
    expect((await send({ name: 'carol', create: false })).body).toMatchObject({ user: { id: first.body.user.id }, device: { status: 'pending' } });

    // Foreign device ids and reinstalls with new keys are refused before anything is created.
    const dave = await signIn(h, 'dave');
    expect((await send({ name: 'mallory', create: true, device: { ...newDevice(), id: dave.id } })).body).toEqual({ error: 'device_id_taken' });
    expect(await h.store.c.users.findOne({ nameKey: 'mallory' })).toBeNull();
    expect((await send({ name: 'dave', create: false, device: { ...newDevice(), id: dave.id } })).body).toEqual({ error: 'device_keys_mismatch' });

    // Two devices creating the same account at once: one account, the other is told the name is taken.
    const results = await Promise.all([1, 2].map(() => send({ name: 'Race', create: true })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body).toEqual({ error: 'account_name_taken' });

    // An account from Google sign-in, before names: its sessions end with "sign in again", not a reply the app rejects.
    const old = await signIn(h, 'google-era');
    await h.store.c.users.updateOne({ _id: old.auth.user.id }, { $unset: { name: '', nameKey: '' } });
    expect((await request(h.app).post('/v1/auth/refresh').send({ refreshToken: old.refresh })).body).toEqual({ error: 'invalid_refresh_token' });
    // /v1/auth allows 30 requests a minute: start the next tests in a fresh window.
    h.clock.now += 60_000;
  });

  it('lets a connected device hand out a one-time join code that adds a waiting device to its account', async () => {
    const first = await signIn(h, 'jules');
    const { body } = await request(h.app).post('/v1/devices/join-code').set(...bearer(first));
    expect(body.code).toMatch(/^[0-9A-Z]{5}(-[0-9A-Z]{5}){3}$/);
    const keys = generateDeviceKeys();
    const device = { id: randomUUID(), name: 'phone', platform: 'android', appVersion: '1', keys: { boxPublicKey: toB64(keys.box.publicKey), signPublicKey: toB64(keys.sign.publicKey) } };
    const join = (code: string, d: object = device) => request(h.app).post('/v1/auth/join').send({ code, device: d });

    expect((await join('ABC')).status).toBe(400);
    expect((await join('ABCDE-FGHJK-MNPQR-STVWX')).body).toEqual({ error: 'invalid_join_code' });
    // Refused before the code is spent: the same code then works for an acceptable device.
    expect((await join(body.code, { ...device, id: first.id })).body).toEqual({ error: 'device_keys_mismatch' });
    // Typed loosely: lower case, spaces, O for 0.
    const joined = await join(` ${body.code.toLowerCase().replace(/-/g, ' ').replace(/0/g, 'o')} `);
    expect(joined.body).toMatchObject({ user: { id: first.auth.user.id, name: 'jules' }, device: { status: 'pending' } });
    expect((await join(body.code)).body).toEqual({ error: 'invalid_join_code' });
    // A waiting device cannot hand out codes; codes expire after 15 minutes.
    expect((await request(h.app).post('/v1/devices/join-code').set('authorization', `Bearer ${joined.body.accessToken}`)).body).toEqual({ error: 'device_not_authorized' });
    const late = (await request(h.app).post('/v1/devices/join-code').set(...bearer(first))).body.code;
    h.clock.now += 16 * 60_000;
    expect((await join(late, { ...device, id: randomUUID() })).body).toEqual({ error: 'invalid_join_code' });
    h.clock.now += 60_000;
  });

  const refresh = (refreshToken: string) => request(h.app).post('/v1/auth/refresh').send({ refreshToken });

  it('rotates refresh tokens and revokes the session when an old one is replayed', async () => {
    const d = await signIn(h, 'dave');
    const r1 = await refresh(d.refresh);
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(d.refresh);
    h.clock.now += 5 * 60_000 + 1;
    expect((await refresh(d.refresh)).status).toBe(401);
    expect((await refresh(r1.body.refreshToken)).status).toBe(401);
  });

  it('lets a device whose renewal answer got lost renew again with the old token, for five minutes', async () => {
    const d = await signIn(h, 'lost-answer');
    expect((await refresh(d.refresh)).status).toBe(200); // the answer never reaches the device
    h.clock.now += 3 * 60_000;
    expect((await refresh(d.refresh)).status).toBe(200); // nor does this one
    h.clock.now += 60_000;
    const received = await refresh(d.refresh);
    expect(received.status).toBe(200);
    const next = await refresh(received.body.refreshToken);
    expect(next.status).toBe(200);

    // A retry does not extend the five minutes.
    const e = await signIn(h, 'lost-answer-late');
    await refresh(e.refresh);
    h.clock.now += 4 * 60_000;
    expect((await refresh(e.refresh)).status).toBe(200);
    h.clock.now += 2 * 60_000;
    expect((await refresh(e.refresh)).status).toBe(401);
  });

  it('still revokes a session whose old token was stolen and used within the five minutes', async () => {
    const d = await signIn(h, 'stolen');
    const owner = await refresh(d.refresh);
    const thief = await refresh(d.refresh);
    const thiefNext = await refresh(thief.body.refreshToken);
    expect(thiefNext.status).toBe(200);
    // The owner's token was replaced behind its back: showing it proves two parties held the old one.
    expect((await refresh(owner.body.refreshToken)).status).toBe(401);
    expect((await refresh(thiefNext.body.refreshToken)).status).toBe(401);
  });

  it('rejects missing, forged and expired access tokens', async () => {
    const d = await signIn(h, 'erin');
    expect((await request(h.app).get('/v1/sync/head')).status).toBe(401);
    expect((await request(h.app).get('/v1/sync/head').set('authorization', `Bearer ${d.token}x`)).status).toBe(401);
    h.clock.now += 16 * 60_000;
    expect((await request(h.app).get('/v1/sync/head').set(...bearer(d))).status).toBe(401);
    h.clock.now -= 16 * 60_000;
  });

  it('revocation cuts a device off immediately, including its refresh token', async () => {
    const a = await signIn(h, 'frank');
    const b = await signIn(h, 'frank');
    expect((await request(h.app).post(`/v1/devices/${a.id}/revoke`).set(...bearer(b))).status).toBe(403);
    expect((await request(h.app).post(`/v1/devices/${b.id}/revoke`).set(...bearer(a))).body.status).toBe('revoked');
    expect((await request(h.app).get('/v1/devices').set(...bearer(b))).status).toBe(403);
    expect((await request(h.app).post('/v1/auth/refresh').send({ refreshToken: b.refresh })).body).toEqual({ error: 'device_revoked' });
    const renamed = await request(h.app).patch(`/v1/devices/${a.id}`).set(...bearer(a)).send({ name: 'Laptop' });
    expect(renamed.body.name).toBe('Laptop');
  });

  it('stamps revoked devices for TTL purge and leaves live devices alone', async () => {
    const a = await signIn(h, 'frida');
    const b = await signIn(h, 'frida');
    await request(h.app).post(`/v1/devices/${b.id}/revoke`).set(...bearer(a));
    expect((await h.store.c.devices.findOne({ _id: b.id }))?.revokedAt).toBeInstanceOf(Date);
    expect((await h.store.c.devices.findOne({ _id: a.id }))?.revokedAt).toBeUndefined();
    const ttl = (await h.store.c.devices.indexes()).find((i) => i.key.revokedAt === 1);
    expect(ttl?.expireAfterSeconds).toBe(REVOKED_DEVICE_TTL_SECONDS);
  });
});

describe('sync', () => {
  it('stores ciphertext only, assigns seq/rev, and replays ops idempotently', async () => {
    const d = await signIn(h, 'grace');
    const item = encryptedItem(undefined, 'PLAINTEXT-MARKER');
    const op = upsert(item);
    const first = await push(d, [op]);
    expect(first.body.results).toEqual([{ opId: op.opId, status: 'applied', rev: 1, seq: 1 }]);
    const again = await push(d, [op]);
    expect(again.body.results).toEqual(first.body.results);
    expect((await request(h.app).get('/v1/sync/head').set(...bearer(d))).body).toMatchObject({ seq: 1, keyEpoch: 1 });

    const raw = JSON.stringify(await h.store.c.items.find({}).toArray()) + JSON.stringify(h.logs);
    expect(raw).not.toContain('PLAINTEXT-MARKER');
    expect(raw).not.toContain('text/plain');
  });

  it('detects edit conflicts, lets delete win, and blocks resurrection', async () => {
    const d = await signIn(h, 'heidi');
    const item = encryptedItem();
    await push(d, [upsert(item)]);
    expect((await push(d, [upsert(item, 1)])).body.results[0]).toMatchObject({ status: 'applied', rev: 2 });
    const stale = (await push(d, [upsert(item, 1)])).body.results[0];
    expect(stale).toMatchObject({ status: 'conflict', current: { rev: 2, deleted: false } });
    const del = (await push(d, [{ type: 'delete', opId: randomUUID(), itemId: item.id }])).body.results[0];
    expect(del).toMatchObject({ status: 'applied', rev: 3 });
    expect((await push(d, [{ type: 'delete', opId: randomUUID(), itemId: item.id }])).body.results[0]).toMatchObject({ status: 'applied', rev: 3, seq: del.seq });
    expect((await push(d, [upsert(item, 3)])).body.results[0]).toMatchObject({ status: 'conflict', current: { deleted: true, id: item.id } });

    // Deleting an id the server never saw still leaves a tombstone, so a late upsert cannot create it.
    const ghost = encryptedItem();
    await push(d, [{ type: 'delete', opId: randomUUID(), itemId: ghost.id }]);
    expect((await push(d, [upsert(ghost)])).body.results[0]).toMatchObject({ status: 'conflict' });
    expect((await push(d, [upsert(encryptedItem(), 5)])).body.results[0]).toMatchObject({ status: 'rejected', reason: 'unknown_base_revision' });
  });

  it('orders concurrent pushes without gaps and pages pulls by cursor', async () => {
    const a = await signIn(h, 'ivan');
    const items = Array.from({ length: 12 }, () => encryptedItem());
    await Promise.all(items.map((it) => push(a, [upsert(it)])));
    const seqs = (await h.store.c.items.find({ itemId: { $in: items.map((i) => i.id) } }).toArray()).map((d) => d.seq).sort((x, y) => x - y);
    expect(seqs).toEqual(Array.from({ length: 12 }, (_, i) => i + 1));

    const p1 = await request(h.app).get('/v1/sync/pull?cursor=0&limit=5').set(...bearer(a));
    expect(p1.body).toMatchObject({ cursor: 5, hasMore: true });
    const p3 = await request(h.app).get('/v1/sync/pull?cursor=10&limit=5').set(...bearer(a));
    expect(p3.body).toMatchObject({ cursor: 12, hasMore: false });
    expect(p3.body.changes).toHaveLength(2);
    expect((await request(h.app).get('/v1/sync/pull?cursor=-1').set(...bearer(a))).status).toBe(400);
  });

  it('isolates users completely', async () => {
    const a = await signIn(h, 'judy');
    const b = await signIn(h, 'ken');
    const item = encryptedItem();
    await push(a, [upsert(item)]);
    expect((await request(h.app).get(`/v1/items/${item.id}`).set(...bearer(b))).status).toBe(404);
    expect((await request(h.app).get('/v1/sync/pull?cursor=0').set(...bearer(b))).body.changes).toEqual([]);
    expect((await push(b, [upsert(item, 1)])).body.results[0]).toMatchObject({ status: 'rejected' });
    expect((await request(h.app).get(`/v1/items/${item.id}`).set(...bearer(a))).body.item.id).toBe(item.id);
  });

  it('rejects items under a retired key epoch and oversized or malformed batches', async () => {
    const d = await signIn(h, 'leo');
    const user = await h.store.c.users.findOne({ nameKey: 'leo' });
    await h.store.c.users.updateOne({ _id: user!._id }, { $set: { keyEpoch: 2 } });
    expect((await push(d, [upsert(encryptedItem(createKeyring()))])).body.results[0]).toMatchObject({ status: 'stale_epoch', currentEpoch: 2 });
    expect((await push(d, [upsert(encryptedItem(rotateKeyring(createKeyring())))])).body.results[0]).toMatchObject({ status: 'applied' });
    expect((await push(d, Array(51).fill(upsert(encryptedItem())))).status).toBe(400);
    expect((await push(d, [{ ...upsert(encryptedItem()), item: { id: 'x' } }])).status).toBe(400);
    const big = await request(h.app).post('/v1/sync/push').set(...bearer(d)).set('content-type', 'application/json').send(`{"ops":"${'a'.repeat(5_000_000)}"}`);
    expect(big.status).toBe(413);
  });
});

describe('storage + maintenance', () => {
  it('signs uploads, verifies Cloudinary responses, serves signed downloads and cleans up', async () => {
    const d = await signIn(h, 'mia');
    const base = encryptedItem();
    const sig = await request(h.app).post('/v1/storage/upload-signature').set(...bearer(d)).send({ itemId: base.id, size: 1000 });
    expect(sig.status).toBe(200);
    const { key, fields, uploadUrl } = sig.body;
    expect(uploadUrl).toBe('https://api.cloudinary.com/v1_1/demo/raw/upload');
    expect(fields).toMatchObject({ type: 'private', public_id: key, api_key: '1234', overwrite: 'false' });
    expect(fields.signature).toBe(signParams({ public_id: key, timestamp: fields.timestamp, type: 'private', overwrite: 'false' }, 'cloud-secret'));

    const withBlob = { ...base, body: undefined, blob: { key, size: 1000 } };
    delete (withBlob as { body?: string }).body;
    expect((await push(d, [upsert(withBlob)])).body.results[0]).toMatchObject({ status: 'rejected', reason: 'blob_not_uploaded' });

    const forged = { public_id: key, version: 7, signature: 'f'.repeat(40), bytes: 1000 };
    expect((await request(h.app).post('/v1/storage/confirm').set(...bearer(d)).send({ key, upload: forged })).status).toBe(400);
    const genuine = { ...forged, signature: signParams({ public_id: key, version: 7 }, 'cloud-secret') };
    expect((await request(h.app).post('/v1/storage/confirm').set(...bearer(d)).send({ key, upload: genuine })).status).toBe(204);
    const other = await signIn(h, 'nick');
    expect((await request(h.app).post('/v1/storage/confirm').set(...bearer(other)).send({ key, upload: genuine })).status).toBe(404);

    expect((await push(d, [upsert(withBlob)])).body.results[0]).toMatchObject({ status: 'applied' });
    const dl = await request(h.app).get(`/v1/storage/download-url?itemId=${base.id}`).set(...bearer(d));
    const url = new URL(dl.body.url);
    expect(url.pathname).toBe('/v1_1/demo/raw/download');
    expect(url.searchParams.get('signature')).toBe(signParams({ public_id: key, timestamp: url.searchParams.get('timestamp')!, type: 'private', expires_at: url.searchParams.get('expires_at')! }, 'cloud-secret'));
    expect((await request(h.app).get(`/v1/storage/download-url?itemId=${base.id}`).set(...bearer(other))).status).toBe(404);

    // Deleting the item destroys its blob right away, not at the next cron.
    h.fetchCalls.length = 0;
    await push(d, [{ type: 'delete', opId: randomUUID(), itemId: base.id }]);
    expect(h.fetchCalls.filter((u) => u.endsWith('/raw/destroy'))).toHaveLength(1);
    expect(await h.store.c.objects.findOne({ _id: key })).toBeNull();

    expect((await request(h.app).get('/v1/internal/gc')).status).toBe(401);
    h.clock.now += 31 * 86_400_000;
    const gc = await request(h.app).get('/v1/internal/gc').set('authorization', `Bearer ${'c'.repeat(20)}`);
    expect(gc.body.tombstonesPurged).toBeGreaterThanOrEqual(1);
    const refreshed = await request(h.app).post('/v1/auth/refresh').send({ refreshToken: d.refresh });
    const auth = ['authorization', `Bearer ${refreshed.body.accessToken}`] as const;
    expect((await request(h.app).get('/v1/sync/pull?cursor=1').set(...auth)).body).toEqual({ error: 'cursor_expired' });
    expect((await request(h.app).get('/v1/sync/pull?cursor=0').set(...auth)).status).toBe(200);
    h.clock.now -= 31 * 86_400_000;
  });

  it('destroys uploads no item ever referenced, keeps attached ones, and makes a late push re-upload', async () => {
    const d = await signIn(h, 'olga');
    const upload = async (itemId: string): Promise<string> => {
      const { key } = (await request(h.app).post('/v1/storage/upload-signature').set(...bearer(d)).send({ itemId, size: 10 })).body;
      const upload = { public_id: key, version: 1, signature: signParams({ public_id: key, version: 1 }, 'cloud-secret'), bytes: 10 };
      expect((await request(h.app).post('/v1/storage/confirm').set(...bearer(d)).send({ key, upload })).status).toBe(204);
      return key;
    };
    const blobItem = (key: string, base = encryptedItem()) => {
      const { body: _body, ...rest } = base;
      return { ...rest, blob: { key, size: 10 } };
    };

    const kept = encryptedItem();
    const keptKey = await upload(kept.id);
    expect((await push(d, [upsert(blobItem(keptKey, kept))])).body.results[0]).toMatchObject({ status: 'applied' });
    expect((await h.store.c.objects.findOne({ _id: keptKey }))?.status).toBe('attached');

    // Uploaded, then the item was deleted locally before its first push: nothing references it.
    const lost = encryptedItem();
    const lostKey = await upload(lost.id);

    h.clock.now += 4 * 86_400_000;
    const gc = await request(h.app).get('/v1/internal/gc').set('authorization', `Bearer ${'c'.repeat(20)}`);
    expect(gc.body.orphansReleased).toBeGreaterThanOrEqual(1);
    expect(await h.store.c.objects.findOne({ _id: lostKey })).toBeNull();
    expect((await h.store.c.objects.findOne({ _id: keptKey }))?.status).toBe('attached');

    // The device comes back online and pushes anyway: rejected, so the client re-uploads.
    const refreshed = await request(h.app).post('/v1/auth/refresh').send({ refreshToken: d.refresh });
    const late = await request(h.app).post('/v1/sync/push').set('authorization', `Bearer ${refreshed.body.accessToken}`).send({ ops: [upsert(blobItem(lostKey, lost))] });
    expect(late.body.results[0]).toMatchObject({ status: 'rejected', reason: 'blob_not_uploaded' });
    h.clock.now -= 4 * 86_400_000;
  });

  it('matches Cloudinary’s documented signature example', () => {
    expect(signParams({ eager: 'w_400,h_300,c_pad|w_260,h_200,c_crop', public_id: 'sample_image', timestamp: 1315060510 }, 'abcd'))
      .toBe('bfd09f95f331f558cbd1320e67aa8d488770583e');
  });
});

describe('platform', () => {
  it('rate-limits sign-in attempts per IP', async () => {
    let last = 0;
    for (let i = 0; i < 31; i++) {
      last = (await request(h.app).post('/v1/auth/refresh').set('x-real-ip', '203.0.113.9').send({ refreshToken: 'a'.repeat(43) })).status;
    }
    expect(last).toBe(429);
  });

  it('answers CORS preflight for allowed origins only, and hides internals', async () => {
    const ok = await request(h.app).options('/v1/sync/push').set('origin', 'https://localhost');
    expect(ok.headers['access-control-allow-origin']).toBe('https://localhost');
    const bad = await request(h.app).options('/v1/sync/push').set('origin', 'https://evil.test');
    expect(bad.headers['access-control-allow-origin']).toBeUndefined();
    const health = await request(h.app).get('/v1/health');
    expect(health.body).toEqual({ ok: true });
    expect(health.headers['x-powered-by']).toBeUndefined();
    expect((await request(h.app).get('/nope')).body).toEqual({ error: 'not_found' });
    expect((await request(h.app).post('/v1/auth/password').set('content-type', 'application/json').send('{bad')).body).toEqual({ error: 'invalid_json' });
  });

  it('restores the original path behind the Vercel rewrite', () => {
    expect(restorePath('/api?__path=sync/pull&cursor=3')).toBe('/v1/sync/pull?cursor=3');
    expect(restorePath('/v1/health')).toBe('/v1/health');
  });

  it('reports missing configuration by name only', () => {
    expect(() => loadConfig({ JWT_SECRET: 'short-but-secret-value' })).toThrow(/MONGODB_URI.*JWT_SECRET/);
    expect(() => loadConfig({ JWT_SECRET: 'short-but-secret-value' })).not.toThrow(/short-but-secret-value/);
  });
});
