import { randomBytes } from 'node:crypto';
import { formatJoinCode, JOIN_CODE_ALPHABET, JOIN_CODE_LENGTH } from '@clipply/shared-schemas';

import type { JoinCodeDoc, Store } from '../../db';
import { hash } from './tokens';

/** Read off one screen and typed on the next. */
export const JOIN_CODE_TTL_MS = 15 * 60_000;

/** 20 symbols, 5 random bits each (256 is a multiple of 32, so every symbol is equally likely). */
function newCode(): string {
  return [...randomBytes(JOIN_CODE_LENGTH)].map((b) => JOIN_CODE_ALPHABET[b % JOIN_CODE_ALPHABET.length]).join('');
}

/** Stores only the code's hash; the code is shown once, formatted for reading. */
export async function createJoinCode(store: Store, userId: string, now: number): Promise<{ code: string; expiresAt: number }> {
  const code = newCode();
  const expiresAt = now + JOIN_CODE_TTL_MS;
  await store.c.joinCodes.insertOne({ _id: hash(code), userId, expiresAt: new Date(expiresAt), createdAt: new Date(now) });
  return { code: formatJoinCode(code), expiresAt };
}

/** `code` is normalized (JoinCode). Expired codes count as missing, even before the TTL index removes them. */
export const findJoinCode = (store: Store, code: string, now: number): Promise<JoinCodeDoc | null> =>
  store.c.joinCodes.findOne({ _id: hash(code), expiresAt: { $gt: new Date(now) } });

/** Spends the code; false when another request spent it first. */
export const spendJoinCode = async (store: Store, doc: JoinCodeDoc): Promise<boolean> =>
  (await store.c.joinCodes.deleteOne({ _id: doc._id })).deletedCount === 1;

export const nameKey = (name: string): string => name.trim().toLowerCase();
