import type { Router } from 'express';

import type { Config } from '../../config';
import { cloudinaryBlobs } from './cloudinary';
import { diskBlobs } from './disk';

/** What a client sends to confirm an upload: the storage's signed receipt for it. */
export interface UploadReceipt {
  public_id: string;
  version: number;
  signature: string;
}

/**
 * Where encrypted blobs live. Clients always upload and download straight to the URLs given here,
 * with the fields given here, so a driver change needs no client change.
 * `origin` is the public origin the request reached (`https://host`), for drivers that serve blobs themselves.
 */
export interface BlobStore {
  uploadFields(key: string, nowSec: number, origin: string): { uploadUrl: string; fields: Record<string, string> };
  /** True when the storage itself signed this receipt, which proves the upload happened. */
  verifyUpload(r: UploadReceipt): boolean;
  downloadUrl(key: string, nowSec: number, origin: string): { url: string; expiresAt: number };
  /** Deletes a blob; one already gone counts as deleted. */
  destroy(key: string): Promise<boolean>;
  /** Server-side copy, for moving blobs to another storage. */
  get(key: string): Promise<Uint8Array>;
  /** Stores a blob under `key`; one already there is kept as it is (same key, same ciphertext). */
  put(key: string, data: Uint8Array): Promise<void>;
  /** Routes the driver serves itself under `/v1/storage`, outside bearer auth (each request carries a signature). */
  routes?: Router;
}

export function blobStore(config: Config, now: () => number, doFetch?: typeof fetch): BlobStore {
  if (config.STORAGE === 'disk') return diskBlobs(config.STORAGE_DIR, config.JWT_SECRET, now);
  // Present: loadConfig requires them when STORAGE=cloudinary.
  const cfg = { cloudName: config.CLOUDINARY_CLOUD_NAME!, apiKey: config.CLOUDINARY_API_KEY!, apiSecret: config.CLOUDINARY_API_SECRET! };
  return cloudinaryBlobs(cfg, now, doFetch);
}
