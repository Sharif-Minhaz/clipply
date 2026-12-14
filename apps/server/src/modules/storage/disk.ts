import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import express, { Router } from 'express';
import { MAX_BLOB_BYTES } from '@clipply/shared-schemas';

import { HttpError } from '../../errors';
import type { BlobStore } from './blobs';

/** Keys are made by the storage routes (`clipply/<user>/<item>/<random>`); anything else never names a file. */
const KEY = /^clipply(\/[\w-]+){3}$/;
const UPLOAD_TTL_SEC = 3600;
const DOWNLOAD_TTL_SEC = 600;
/** Room for the multipart framing and the signed fields around the ciphertext. */
const FORM_OVERHEAD = 64 * 1024;

/**
 * Blobs as files under `dir`, served by this server. Same protocol as Cloudinary: the API hands out
 * short-lived signed upload/download URLs, the upload answers with a signed receipt the client then
 * confirms. Signatures use a key derived from JWT_SECRET, one purpose per signature.
 */
export function diskBlobs(dir: string, secret: string, now: () => number): BlobStore {
  const root = resolve(dir);
  const key = createHmac('sha256', secret).update('clipply disk blobs v1').digest();
  const mac = (alg: 'sha1' | 'sha256', ...parts: string[]): string => createHmac(alg, key).update(parts.join('\n')).digest('hex');
  const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const pathOf = (k: string): string => join(root, ...k.split('/'));
  const receipt = (k: string, version: number): string => mac('sha1', 'receipt', k, String(version));

  /** A signed (op, key, expiry) triple that has not expired. */
  const allowed = (op: 'put' | 'get', k: unknown, expires: unknown, signature: unknown): k is string =>
    typeof k === 'string' && typeof expires === 'string' && typeof signature === 'string' && KEY.test(k) && /^\d{1,12}$/.test(expires)
    && Number(expires) >= now() / 1000 && same(mac('sha256', op, k, expires), signature);

  /** Written aside, then linked into place: readers never see a partial file and an existing blob is never replaced. */
  const store = async (k: string, data: Uint8Array): Promise<'stored' | 'exists'> => {
    const path = pathOf(k);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${randomBytes(6).toString('hex')}.tmp`;
    await writeFile(tmp, data, { mode: 0o600 });
    try {
      await link(tmp, path);
      return 'stored';
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return 'exists';
      throw error;
    } finally {
      await rm(tmp, { force: true });
    }
  };

  const routes = Router();
  routes.post('/', express.raw({ type: 'multipart/form-data', limit: MAX_BLOB_BYTES + FORM_OVERHEAD }), async (req, res) => {
    const type = req.headers['content-type'];
    if (!Buffer.isBuffer(req.body) || !type) throw new HttpError(400, 'invalid_request');
    const form = await new Response(req.body as Uint8Array<ArrayBuffer>, { headers: { 'content-type': type } }).formData().catch(() => null);
    const k = form?.get('key');
    const file = form?.get('file');
    if (!allowed('put', k, form?.get('expires'), form?.get('signature'))) throw new HttpError(403, 'invalid_signature');
    if (!(file instanceof Blob) || file.size === 0 || file.size > MAX_BLOB_BYTES) throw new HttpError(400, 'invalid_request');
    if ((await store(k, new Uint8Array(await file.arrayBuffer()))) === 'exists') throw new HttpError(409, 'already_uploaded');
    const version = Math.floor(now() / 1000);
    res.json({ public_id: k, version, signature: receipt(k, version), bytes: file.size });
  });

  routes.get('/', (req, res, next) => {
    const { key: k, expires, signature } = req.query;
    if (!allowed('get', k, expires, signature)) throw new HttpError(403, 'invalid_signature');
    res.type('application/octet-stream');
    res.sendFile(pathOf(k), { cacheControl: false, dotfiles: 'deny' }, (error) => {
      if (error) next((error as { status?: number }).status === 404 ? new HttpError(404, 'blob_not_found') : error);
    });
  });

  return {
    uploadFields: (k, nowSec, origin) => {
      const expires = String(nowSec + UPLOAD_TTL_SEC);
      return { uploadUrl: `${origin}/v1/storage/blob`, fields: { key: k, expires, signature: mac('sha256', 'put', k, expires) } };
    },
    verifyUpload: (r) => KEY.test(r.public_id) && same(receipt(r.public_id, r.version), r.signature),
    downloadUrl: (k, nowSec, origin) => {
      const expires = String(nowSec + DOWNLOAD_TTL_SEC);
      const qs = new URLSearchParams({ key: k, expires, signature: mac('sha256', 'get', k, expires) });
      return { url: `${origin}/v1/storage/blob?${qs}`, expiresAt: Number(expires) * 1000 };
    },
    // shortcut: empty per-item directories stay behind; prune them if inode use ever matters.
    destroy: (k) => (KEY.test(k) ? rm(pathOf(k), { force: true }).then(() => true, () => false) : Promise.resolve(false)),
    get: async (k) => {
      if (!KEY.test(k)) throw new Error('invalid blob key');
      return new Uint8Array(await readFile(pathOf(k)));
    },
    put: async (k, data) => {
      if (!KEY.test(k)) throw new Error('invalid blob key');
      await store(k, data);
    },
    routes,
  };
}
