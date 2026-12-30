import { randomBytes } from 'node:crypto';
import { SHARE_TTL_MS, type CreateShareResponse } from '@clipply/shared-schemas';

import type { Store } from '../../db';
import { hash } from '../auth/tokens';

/** Keeps the ciphertext of a secret link. Only the id's hash is stored, and not who made it. */
export async function createShare(store: Store, box: string, now: number): Promise<CreateShareResponse> {
  const id = randomBytes(16).toString('base64url');
  const expiresAt = now + SHARE_TTL_MS;
  await store.c.shares.insertOne({ _id: hash(id), box, expiresAt: new Date(expiresAt) });
  return { id, expiresAt };
}

/**
 * Hands the ciphertext out and deletes it in one step, so of many readers at once only one gets it. null: used,
 * expired (even before the TTL index removes it) or never made.
 */
export const openShare = async (store: Store, id: string, now: number): Promise<string | null> =>
  (await store.c.shares.findOneAndDelete({ _id: hash(id), expiresAt: { $gt: new Date(now) } }))?.box ?? null;
