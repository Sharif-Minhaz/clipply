import { randomBytes } from 'node:crypto';
import { formatInviteCode, INVITE_CODE_ALPHABET, INVITE_CODE_LENGTH } from '@clipply/shared-schemas';

import type { InviteDoc, Store } from '../../db';
import { hash } from './tokens';

/** The owner's invites live a day: long enough to reach the person, short enough not to linger. */
export const ACCOUNT_INVITE_TTL_MS = 24 * 3_600_000;
/** A join code is read off one screen and typed on the next. */
export const JOIN_CODE_TTL_MS = 15 * 60_000;

export type NewInvite = { kind: 'account'; name: string } | { kind: 'device'; userId: string };

/** An unexpired account invite for this name, if the owner already made one. */
export const pendingAccountInvite = (store: Store, name: string, now: number): Promise<InviteDoc | null> =>
  store.c.invites.findOne({ kind: 'account', nameKey: nameKey(name), expiresAt: { $gt: new Date(now) } });

/** 20 symbols, 5 random bits each (256 is a multiple of 32, so every symbol is equally likely). */
function newCode(): string {
  return [...randomBytes(INVITE_CODE_LENGTH)].map((b) => INVITE_CODE_ALPHABET[b % INVITE_CODE_ALPHABET.length]).join('');
}

/** Stores only the code's hash; the code is shown once, formatted for reading. */
export async function createInvite(store: Store, invite: NewInvite, ttlMs: number, now: number): Promise<{ code: string; expiresAt: number }> {
  const code = newCode();
  const expiresAt = now + ttlMs;
  const named = invite.kind === 'account' ? { nameKey: nameKey(invite.name) } : {};
  const doc: InviteDoc = { _id: hash(code), ...invite, ...named, expiresAt: new Date(expiresAt), createdAt: new Date(now) };
  await store.c.invites.insertOne(doc);
  return { code: formatInviteCode(code), expiresAt };
}

/** `code` is normalized (InviteCode). Expired invites count as missing, even before the TTL index removes them. */
export const findInvite = (store: Store, code: string, now: number): Promise<InviteDoc | null> =>
  store.c.invites.findOne({ _id: hash(code), expiresAt: { $gt: new Date(now) } });

/** Spends the invite; false when another request spent it first. */
export const spendInvite = async (store: Store, invite: InviteDoc): Promise<boolean> =>
  (await store.c.invites.deleteOne({ _id: invite._id })).deletedCount === 1;

export const nameKey = (name: string): string => name.trim().toLowerCase();
