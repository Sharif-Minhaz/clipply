import type { ClientSession, Collection, Db, MongoClient } from 'mongodb';
import type { Device, EncryptedItem, KeyEnvelope, PushResult, RecoveryEnvelope } from '@clipply/shared-schemas';

/** A unique index refused the insert (MongoDB E11000). */
export const isDuplicate = (error: unknown): boolean => (error as { code?: number }).code === 11000;

export interface UserDoc {
  _id: string;
  /** Chosen when the account is created; shown on every device. */
  name: string;
  /** `name` lowercased: account names are unique regardless of case. */
  nameKey: string;
  /** Per-user change counter; every accepted write takes the next value inside a transaction. */
  seq: number;
  keyEpoch: number;
  /** Tombstones at or below this seq were purged; older cursors must resync from 0. */
  purgeFloor: number;
  /** Set by the first device's vault init; `version` bumps on every envelope change. */
  vault?: { version: number; recovery: RecoveryEnvelope };
  createdAt: Date;
}

export type DeviceDoc = Omit<Device, 'id' | 'createdAt' | 'lastSeenAt' | 'lastSyncAt'> & {
  _id: string;
  userId: string;
  createdAt: Date;
  lastSeenAt: Date;
  lastSyncAt?: Date;
  /** Pending device claimed by an authorized device that will enroll it. */
  /** `proof`: the pairing-QR proof (from the approver, or from this device when it scanned). Kept after approval so the new device can still read it. */
  enrollment?: { approverId: string; at: Date; proof?: string };
  /** Set on revoke; the TTL index purges the tombstone after REVOKED_DEVICE_TTL_SECONDS. */
  revokedAt?: Date;
};

/** How long a revoked device row is kept, refusing re-registration under its id, before it is purged. */
export const REVOKED_DEVICE_TTL_SECONDS = 30 * 86_400;

export type EnvelopeDoc = KeyEnvelope & { _id: string; userId: string; updatedAt: Date };

/** Every envelope ever published to a device, keyed `${deviceId}:${version}`, so a device that missed several roster changes can replay them. */
export type EnvelopeHistoryDoc = KeyEnvelope & { _id: string; userId: string; version: number; createdAt: Date };

/** A device away longer than this (and through more than one roster change) re-joins instead of replaying. */
export const ENVELOPE_HISTORY_TTL_SECONDS = 365 * 86_400;

export interface SessionDoc {
  _id: string;
  userId: string;
  deviceId: string;
  tokenHash: string;
  /** The hash this one replaced; presenting it again, except right after (a lost answer), means the token was stolen. */
  previousHash: string | null;
  /** Hashes given out but replaced by such a retry; presenting one means two parties held the old token. */
  replacedHashes?: string[];
  revoked: boolean;
  expiresAt: Date;
  createdAt: Date;
}

export interface ItemDoc {
  _id: string;
  userId: string;
  itemId: string;
  rev: number;
  seq: number;
  deleted: boolean;
  item: EncryptedItem | null;
  updatedAt: Date;
}

export interface SyncEventDoc {
  _id: string;
  result: PushResult;
  createdAt: Date;
}

export interface ObjectDoc {
  _id: string;
  userId: string;
  itemId: string;
  size: number;
  /** pending → uploaded (confirmed) → attached (an item references it) → delete_pending (released).
   * An `uploaded` object that never gets attached is an orphan and is swept by the GC. */
  status: 'pending' | 'uploaded' | 'attached' | 'delete_pending';
  createdAt: Date;
  updatedAt: Date;
}

/** A connected device's one-time code that adds a device to `userId`. */
export interface JoinCodeDoc {
  /** sha256 of the normalized code; the code itself is never stored. */
  _id: string;
  userId: string;
  expiresAt: Date;
  createdAt: Date;
}

/** The text or file behind a secret link: ciphertext whose key only the link has. Deleted when opened. */
export interface ShareDoc {
  /** sha256 of the link's id. */
  _id: string;
  box: string;
  expiresAt: Date;
}

export interface RateDoc {
  _id: string;
  n: number;
  expiresAt: Date;
}

export interface Collections {
  users: Collection<UserDoc>;
  devices: Collection<DeviceDoc>;
  sessions: Collection<SessionDoc>;
  items: Collection<ItemDoc>;
  syncEvents: Collection<SyncEventDoc>;
  objects: Collection<ObjectDoc>;
  rateLimits: Collection<RateDoc>;
  joinCodes: Collection<JoinCodeDoc>;
  shares: Collection<ShareDoc>;
  envelopes: Collection<EnvelopeDoc>;
  envelopeHistory: Collection<EnvelopeHistoryDoc>;
}

export interface Store {
  client: MongoClient;
  c: Collections;
  /** Runs `work` in a transaction with MongoDB's automatic retry on transient write conflicts. */
  tx<T>(work: (session: ClientSession) => Promise<T>): Promise<T>;
}

export function createStore(client: MongoClient, db: Db): Store {
  const c: Collections = {
    users: db.collection('users'),
    devices: db.collection('devices'),
    sessions: db.collection('sessions'),
    items: db.collection('clipboard_items'),
    syncEvents: db.collection('sync_events'),
    objects: db.collection('encrypted_objects'),
    rateLimits: db.collection('rate_limits'),
    joinCodes: db.collection('join_codes'),
    shares: db.collection('shares'),
    envelopes: db.collection('device_key_envelopes'),
    envelopeHistory: db.collection('device_key_envelope_history'),
  };
  return {
    client,
    c,
    async tx(work) {
      const session = client.startSession();
      try {
        return await session.withTransaction(() => work(session), {
          readConcern: { level: 'snapshot' },
          writeConcern: { w: 'majority' },
        });
      } finally {
        await session.endSession();
      }
    },
  };
}

/** Idempotent; called once per cold start. */
export async function ensureIndexes(c: Collections): Promise<void> {
  await Promise.all([
    // Partial: accounts from Google sign-in, before names, have no nameKey.
    c.users.createIndex({ nameKey: 1 }, { unique: true, partialFilterExpression: { nameKey: { $exists: true } } }),
    // Google sign-in is gone; its unique index would refuse a second account without googleSub.
    c.users.dropIndex('googleSub_1').catch(() => undefined),
    c.joinCodes.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.shares.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.devices.createIndex({ userId: 1 }),
    // Only docs with a Date `revokedAt` expire, so live devices are never touched.
    c.devices.createIndex({ revokedAt: 1 }, { expireAfterSeconds: REVOKED_DEVICE_TTL_SECONDS }),
    // Backfill for devices revoked before `revokedAt` existed (their revoke stamped lastSeenAt).
    c.devices.updateMany({ status: 'revoked', revokedAt: { $exists: false } }, [{ $set: { revokedAt: '$lastSeenAt' } }]),
    c.sessions.createIndex({ tokenHash: 1 }, { unique: true }),
    c.sessions.createIndex({ previousHash: 1 }, { sparse: true }),
    c.sessions.createIndex({ replacedHashes: 1 }, { sparse: true }),
    c.sessions.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.items.createIndex({ userId: 1, seq: 1 }),
    c.items.createIndex({ deleted: 1, updatedAt: 1 }),
    c.syncEvents.createIndex({ createdAt: 1 }, { expireAfterSeconds: 7 * 86_400 }),
    c.objects.createIndex({ userId: 1, itemId: 1 }),
    c.objects.createIndex({ status: 1, updatedAt: 1 }),
    c.rateLimits.createIndex({ expiresAt: 1 }, { expireAfterSeconds: 0 }),
    c.envelopes.createIndex({ userId: 1 }),
    c.envelopeHistory.createIndex({ deviceId: 1, version: 1 }),
    c.envelopeHistory.createIndex({ createdAt: 1 }, { expireAfterSeconds: ENVELOPE_HISTORY_TTL_SECONDS }),
  ]);
}
