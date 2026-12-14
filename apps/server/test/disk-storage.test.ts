import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';

import { loadConfig } from '../src/config';
import { bearer, encryptedItem, signIn, startHarness, type Harness } from './helpers';

let h: Harness;
let dir: string;
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'clipply-blobs-'));
  h = await startHarness({ STORAGE: 'disk', STORAGE_DIR: dir });
});
afterAll(async () => {
  await h?.close();
  rmSync(dir, { recursive: true, force: true });
});

/** The path + query of an absolute URL the API handed out, to replay it against the in-process app. */
const local = (url: string): string => {
  const u = new URL(url);
  return u.pathname + u.search;
};
const uploadTo = (url: string, fields: Record<string, string>, data: Buffer) => {
  const req = request(h.app).post(local(url));
  for (const [k, v] of Object.entries(fields)) req.field(k, v);
  return req.attach('file', data, 'clip');
};

describe('disk storage', () => {
  it('requires the Cloudinary variables only when STORAGE=cloudinary', () => {
    const env = { MONGODB_URI: 'mongodb://x', JWT_SECRET: 'x'.repeat(40), SIGNUP_PASSWORD: 'p'.repeat(12), CRON_SECRET: 'c'.repeat(20) };
    expect(() => loadConfig(env)).toThrow(/CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET/);
    expect(loadConfig({ ...env, STORAGE: 'disk', CLOUDINARY_CLOUD_NAME: '' }).STORAGE_DIR).toBe('/data/blobs');
  });

  it('stores, serves and deletes ciphertext through signed URLs on this server', async () => {
    const d = await signIn(h, 'dina');
    const item = encryptedItem();
    const data = Buffer.from('CIPHERTEXT'.repeat(100));
    const sig = await request(h.app).post('/v1/storage/upload-signature').set(...bearer(d)).send({ itemId: item.id, size: data.length });
    expect(sig.status).toBe(200);
    const { key, uploadUrl, fields } = sig.body as { key: string; uploadUrl: string; fields: Record<string, string> };
    expect(new URL(uploadUrl).pathname).toBe('/v1/storage/blob');

    // A tampered signature, or one for another key, uploads nothing.
    expect((await uploadTo(uploadUrl, { ...fields, signature: '0'.repeat(64) }, data)).status).toBe(403);
    expect((await uploadTo(uploadUrl, { ...fields, key: `${key}x` }, data)).status).toBe(403);

    const up = await uploadTo(uploadUrl, fields, data);
    expect(up.status).toBe(200);
    expect(up.body).toMatchObject({ public_id: key, bytes: data.length });
    // Never overwritten.
    expect((await uploadTo(uploadUrl, fields, Buffer.from('other'))).status).toBe(409);

    const forged = { ...up.body, signature: 'f'.repeat(40) };
    expect((await request(h.app).post('/v1/storage/confirm').set(...bearer(d)).send({ key, upload: forged })).status).toBe(400);
    expect((await request(h.app).post('/v1/storage/confirm').set(...bearer(d)).send({ key, upload: up.body })).status).toBe(204);

    const { body: _body, ...rest } = item;
    const push = await request(h.app).post('/v1/sync/push').set(...bearer(d))
      .send({ ops: [{ type: 'upsert', opId: randomUUID(), baseRev: 0, item: { ...rest, blob: { key, size: data.length } } }] });
    expect(push.body.results[0]).toMatchObject({ status: 'applied' });

    const dl = await request(h.app).get(`/v1/storage/download-url?itemId=${item.id}`).set(...bearer(d));
    const got = await request(h.app).get(local(dl.body.url)).buffer(true).parse((res, done) => {
      const parts: Buffer[] = [];
      res.on('data', (c: Buffer) => parts.push(c)).on('end', () => done(null, Buffer.concat(parts)));
    });
    expect(got.status).toBe(200);
    expect(Buffer.compare(got.body as Buffer, data)).toBe(0);
    // An upload signature does not open a download, and an expired link is refused.
    expect((await request(h.app).get(`/v1/storage/blob?key=${encodeURIComponent(key)}&expires=${fields.expires}&signature=${fields.signature}`)).status).toBe(403);
    h.clock.now += 3_600_000;
    expect((await request(h.app).get(local(dl.body.url))).status).toBe(403);
    h.clock.now -= 3_600_000;

    await request(h.app).post('/v1/sync/push').set(...bearer(d)).send({ ops: [{ type: 'delete', opId: randomUUID(), itemId: item.id }] });
    const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile());
    expect(files).toHaveLength(0);
  });
});
