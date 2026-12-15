import { randomBytes } from 'node:crypto';
import { formatJoinCode, joinCodeFrom, JOIN_CODE_LENGTH } from '@clipply/shared-schemas';

import { isDuplicate, type JoinCodeDoc, type Store } from '../../db';
import { HttpError } from '../../errors';
import { hash } from './tokens';

/** Read off one screen and typed on the next. */
export const JOIN_CODE_TTL_MS = 15 * 60_000;

/**
 * Stores only the code's hash; the code is shown once, formatted for reading. `chosen` (normalized): a code
 * a new device picked for its pairing QR, registered by the connected device that scanned it.
 */
export async function createJoinCode(store: Store, userId: string, now: number, chosen?: string): Promise<{ code: string; expiresAt: number }> {
  const code = chosen ?? joinCodeFrom(randomBytes(JOIN_CODE_LENGTH));
  const expiresAt = now + JOIN_CODE_TTL_MS;
  await store.c.joinCodes.insertOne({ _id: hash(code), userId, expiresAt: new Date(expiresAt), createdAt: new Date(now) }).catch((error: unknown) => {
    throw isDuplicate(error) ? new HttpError(409, 'join_code_taken') : error;
  });
  return { code: formatJoinCode(code), expiresAt };
}

/** `code` is normalized (JoinCode). Expired codes count as missing, even before the TTL index removes them. */
export const findJoinCode = (store: Store, code: string, now: number): Promise<JoinCodeDoc | null> =>
  store.c.joinCodes.findOne({ _id: hash(code), expiresAt: { $gt: new Date(now) } });

/** Spends the code; false when another request spent it first. */
export const spendJoinCode = async (store: Store, doc: JoinCodeDoc): Promise<boolean> =>
  (await store.c.joinCodes.deleteOne({ _id: doc._id })).deletedCount === 1;

export const nameKey = (name: string): string => name.trim().toLowerCase();
