import { randomBytes } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { MongoClient } from 'mongodb';

import { connect } from './boot';
import type { Config } from './config';

const CHECK_TIMEOUT_MS = 10_000;

const within = <T>(work: Promise<T>, what: string): Promise<T> =>
  Promise.race([work, new Promise<never>((_, reject) => setTimeout(() => reject(new Error(`${what} timed out`)), CHECK_TIMEOUT_MS).unref())]);

/** Connects, and refuses a MongoDB without transactions (every sync write needs one). */
export async function openDatabase(uri: string, maxPoolSize: number): Promise<MongoClient> {
  const client = await connect(uri, maxPoolSize).catch((error: unknown) => {
    throw new Error(`cannot reach MongoDB (MONGODB_URI): ${(error as Error).message}`);
  });
  let hello: { setName?: string; msg?: string };
  try {
    hello = (await client.db('admin').command({ hello: 1 })) as typeof hello;
  } catch (error) {
    await client.close();
    throw new Error(`MongoDB refused the replica set check (MONGODB_URI): ${(error as Error).message}`);
  }
  if (!hello.setName && hello.msg !== 'isdbgrid') {
    await client.close();
    throw new Error('MongoDB is not a replica set (MONGODB_URI): Clipply needs transactions');
  }
  return client;
}

/**
 * The configured storage works before the server takes requests: the STORAGE_DIR folder can be written,
 * read and cleaned, or Cloudinary accepts the keys. Errors name the variable to fix, never a secret.
 */
export async function checkStorage(config: Config, doFetch: typeof fetch = fetch): Promise<void> {
  if (config.STORAGE === 'disk') {
    const dir = config.STORAGE_DIR;
    const probe = join(dir, `.clipply-probe-${randomBytes(6).toString('hex')}`);
    const linked = `${probe}.link`;
    try {
      // Bounded: a recursive mkdir in pseudo filesystems such as /proc never settles.
      await within((async () => {
        await mkdir(dir, { recursive: true });
        await writeFile(probe, 'ok', { mode: 0o600 });
        if ((await readFile(probe, 'utf8')) !== 'ok') throw new Error('read back differs');
        // Uploads land by hard link (never replacing a blob), which some network filesystems refuse.
        await link(probe, linked);
      })(), 'folder check');
    } catch (error) {
      throw new Error(`STORAGE_DIR ${dir} is not writable: ${(error as Error).message}`);
    } finally {
      await Promise.all([probe, linked].map((p) => rm(p, { force: true }).catch(() => undefined)));
    }
    return;
  }
  // Admin API ping: answers 200 only for a valid cloud name, API key and secret.
  const res = await doFetch(`https://api.cloudinary.com/v1_1/${encodeURIComponent(config.CLOUDINARY_CLOUD_NAME!)}/ping`, {
    headers: { authorization: `Basic ${Buffer.from(`${config.CLOUDINARY_API_KEY}:${config.CLOUDINARY_API_SECRET}`).toString('base64')}` },
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  }).catch(() => null);
  if (!res?.ok) throw new Error(`Cloudinary did not accept CLOUDINARY_CLOUD_NAME / CLOUDINARY_API_KEY / CLOUDINARY_API_SECRET${res ? ` (HTTP ${res.status})` : ''}`);
}
