import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { checkStorage, openDatabase } from '../src/checks';
import { loadConfig } from '../src/config';
import { diskBlobs } from '../src/modules/storage/disk';
import { copyBlobs } from '../src/modules/storage/migrate';
import { startHarness, type Harness } from './helpers';

let root: string;
let h: Harness;
beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'clipply-checks-'));
  h = await startHarness({ STORAGE: 'disk', STORAGE_DIR: join(root, 'old') });
});
afterAll(async () => {
  await h?.close();
  rmSync(root, { recursive: true, force: true });
});

const base = { MONGODB_URI: 'mongodb://x', JWT_SECRET: 'x'.repeat(40), SIGNUP_PASSWORD: 'p'.repeat(12), CRON_SECRET: 'c'.repeat(20) };
const cloudinary = loadConfig({ ...base, CLOUDINARY_CLOUD_NAME: 'demo', CLOUDINARY_API_KEY: 'key', CLOUDINARY_API_SECRET: 'top-secret' });
const answer = (status: number) => (async () => new Response('{}', { status })) as unknown as typeof fetch;

describe('start-up checks', () => {
  it('accepts a writable folder and names STORAGE_DIR when it is not', async () => {
    await checkStorage(loadConfig({ ...base, STORAGE: 'disk', STORAGE_DIR: join(root, 'fine') }));
    writeFileSync(join(root, 'a-file'), 'x');
    await expect(checkStorage(loadConfig({ ...base, STORAGE: 'disk', STORAGE_DIR: join(root, 'a-file', 'blobs') }))).rejects.toThrow(/STORAGE_DIR .* is not writable/);
    expect(readdirSync(join(root, 'fine'))).toEqual([]);
  });

  it('checks the Cloudinary keys without ever printing the secret', async () => {
    await checkStorage(cloudinary, answer(200));
    const error = await checkStorage(cloudinary, answer(401)).catch((e: Error) => e);
    expect(String(error)).toMatch(/Cloudinary did not accept .* \(HTTP 401\)/);
    expect(String(error)).not.toContain('top-secret');
  });

  it('refuses a MongoDB without transactions', async () => {
    const standalone = await MongoMemoryServer.create({ instance: { args: ['--nounixsocket'] } });
    try {
      await expect(openDatabase(standalone.getUri(), 2)).rejects.toThrow(/not a replica set/);
    } finally {
      await standalone.stop();
    }
  });
});

describe('migrate-storage', () => {
  it('copies every live blob to the new storage and skips ones waiting for deletion', async () => {
    const old = diskBlobs(join(root, 'old'), 'x'.repeat(40), Date.now);
    const next = diskBlobs(join(root, 'new'), 'x'.repeat(40), Date.now);
    const now = new Date();
    for (const [i, status] of (['attached', 'uploaded', 'delete_pending'] as const).entries()) {
      const key = `clipply/u/i${i}/k${i}`;
      await old.put(key, new TextEncoder().encode(`blob ${i}`));
      await h.store.c.objects.insertOne({ _id: key, userId: 'u', itemId: `i${i}`, size: 6, status, createdAt: now, updatedAt: now });
    }
    const seen: number[] = [];
    await copyBlobs(h.store, old, next, (done) => seen.push(done));
    expect(new TextDecoder().decode(await next.get('clipply/u/i0/k0'))).toBe('blob 0');
    expect(new TextDecoder().decode(await next.get('clipply/u/i1/k1'))).toBe('blob 1');
    await expect(next.get('clipply/u/i2/k2')).rejects.toThrow();
    expect(seen.at(-1)).toBe(2);
    // Rerunnable: blobs already there are kept.
    await copyBlobs(h.store, old, next, () => {});
  });
});
