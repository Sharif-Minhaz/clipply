import type { SqlDb, SqlValue } from './sqlDb';

export type SyncState = 'local' | 'pending' | 'synced' | 'conflict';

/** Where one chunk of a large body was uploaded; null until it has been. */
export type ChunkRef = { key: string; size: number } | null;

/** A stored item. Every Uint8Array is ciphertext. */
export interface ItemRow {
  id: string;
  keyEpoch: number;
  dek: Uint8Array;
  meta: Uint8Array;
  body: Uint8Array | null;
  thumb: Uint8Array | null;
  blobKey: string | null;
  blobSize: number | null;
  /** All recognized text of an image. */
  ocr: Uint8Array | null;
  /** One entry per chunk of a large body (`body` is then null and its ciphertext is in the ChunkStore). */
  chunks: readonly ChunkRef[] | null;
  contentHash: string;
  createdAt: number;
  pinned: boolean;
  favorite: boolean;
  deleted: boolean;
  rev: number;
  seq: number | null;
  syncState: SyncState;
  updatedAt: number;
}

interface RawRow {
  id: string;
  key_epoch: number;
  dek: Uint8Array;
  meta: Uint8Array;
  body: Uint8Array | null;
  thumb: Uint8Array | null;
  blob_key: string | null;
  blob_size: number | null;
  ocr: Uint8Array | null;
  chunks: string | null;
  content_hash: string;
  created_at: number;
  pinned: number;
  favorite: number;
  deleted: number;
  rev: number;
  seq: number | null;
  sync_state: SyncState;
  updated_at: number;
}

const fromRaw = (r: RawRow): ItemRow => ({
  id: r.id,
  keyEpoch: r.key_epoch,
  dek: r.dek,
  meta: r.meta,
  body: r.body,
  thumb: r.thumb,
  blobKey: r.blob_key,
  blobSize: r.blob_size,
  ocr: r.ocr,
  chunks: r.chunks === null ? null : (JSON.parse(r.chunks) as ChunkRef[]),
  contentHash: r.content_hash,
  createdAt: r.created_at,
  pinned: r.pinned === 1,
  favorite: r.favorite === 1,
  deleted: r.deleted === 1,
  rev: r.rev,
  seq: r.seq,
  syncState: r.sync_state,
  updatedAt: r.updated_at,
});

const COLUMNS =
  'id, key_epoch, dek, meta, body, thumb, blob_key, blob_size, content_hash, created_at, pinned, favorite, deleted, rev, seq, sync_state, updated_at, ocr, chunks';

const BLOBS: ReadonlySet<string> = new Set(['dek', 'meta', 'body', 'thumb', 'ocr']);

/** The SELECT list of COLUMNS, read the way `db` wants BLOBs; `swap` gives a column another expression. */
function selectList(db: SqlDb, swap: Readonly<Record<string, string>> = {}): string {
  return COLUMNS.split(', ')
    .map((c) => {
      const expr = swap[c] ?? c;
      if (BLOBS.has(c) && db.selectBlob) return db.selectBlob(expr, c);
      return expr === c ? c : `${expr} AS ${c}`;
    })
    .join(', ');
}

const toParams = (i: ItemRow): SqlValue[] => [
  i.id, i.keyEpoch, i.dek, i.meta, i.body, i.thumb, i.blobKey, i.blobSize, i.contentHash, i.createdAt,
  i.pinned ? 1 : 0, i.favorite ? 1 : 0, i.deleted ? 1 : 0, i.rev, i.seq, i.syncState, i.updatedAt,
  i.ocr, i.chunks && JSON.stringify(i.chunks),
];

export interface ListCursor {
  createdAt: number;
  id: string;
}

/** Ids per `IN (…)` query: well under SQLite's bound-parameter limit (999 before 3.32). */
export const IN_CHUNK = 400;
const COLUMN_COUNT = COLUMNS.split(',').length;
const ROW_SLOTS = `(${Array.from({ length: COLUMN_COUNT }, () => '?').join(',')})`;
/** Rows per multi-row INSERT, under the same parameter limit. */
const ROWS_PER_INSERT = Math.floor(900 / COLUMN_COUNT);

export function itemRepo(db: SqlDb) {
  return {
    /** Insert or replace the whole row (local capture, edits, and remote changes). */
    async put(item: ItemRow): Promise<void> {
      await db.run(`INSERT OR REPLACE INTO items (${COLUMNS}) VALUES ${ROW_SLOTS}`, toParams(item));
    },

    /** `put` for many rows, a few dozen per statement (later rows win for a repeated id). */
    async putMany(rows: readonly ItemRow[]): Promise<void> {
      for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
        const part = rows.slice(i, i + ROWS_PER_INSERT);
        await db.run(`INSERT OR REPLACE INTO items (${COLUMNS}) VALUES ${part.map(() => ROW_SLOTS).join(',')}`, part.flatMap(toParams));
      }
    },

    async get(id: string): Promise<ItemRow | null> {
      const [row] = await db.query<RawRow>(`SELECT ${selectList(db)} FROM items WHERE id = ?`, [id]);
      return row ? fromRaw(row) : null;
    },

    /** The rows that exist among `ids`, by id: one query per IN_CHUNK ids (each query crosses the bridge on Android). */
    async getMany(ids: readonly string[]): Promise<Map<string, ItemRow>> {
      const out = new Map<string, ItemRow>();
      for (let i = 0; i < ids.length; i += IN_CHUNK) {
        const part = ids.slice(i, i + IN_CHUNK);
        const rows = await db.query<RawRow>(`SELECT ${selectList(db)} FROM items WHERE id IN (${part.map(() => '?').join(',')})`, part);
        for (const r of rows.map(fromRaw)) out.set(r.id, r);
      }
      return out;
    },

    /**
     * Like `list`, for building an in-memory index: thumbnails are left out (only `hasThumb`), and
     * bodies larger than `maxBodyBytes` come back null. On Android every byte crosses the WebView
     * bridge as JSON, so loading image bodies here made startup take seconds.
     */
    async listForIndex(limit: number, after: ListCursor | undefined, maxBodyBytes: number): Promise<Array<ItemRow & { hasThumb: boolean }>> {
      const cols = `${selectList(db, { body: 'CASE WHEN length(body) <= ? THEN body END', thumb: 'NULL' })}, thumb IS NOT NULL AS has_thumb`;
      const rows = after
        ? await db.query<RawRow & { has_thumb: number }>(
            `SELECT ${cols} FROM items WHERE deleted = 0 AND (created_at, id) < (?, ?) ORDER BY created_at DESC, id DESC LIMIT ?`,
            [maxBodyBytes, after.createdAt, after.id, limit],
          )
        : await db.query<RawRow & { has_thumb: number }>(
            `SELECT ${cols} FROM items WHERE deleted = 0 ORDER BY created_at DESC, id DESC LIMIT ?`,
            [maxBodyBytes, limit],
          );
      return rows.map((r) => ({ ...fromRaw(r), hasThumb: r.has_thumb === 1 }));
    },

    /** Newest first, keyset-paginated so pages stay stable while new items arrive. */
    async list(limit: number, after?: ListCursor): Promise<ItemRow[]> {
      const rows = after
        ? await db.query<RawRow>(
            `SELECT ${selectList(db)} FROM items WHERE deleted = 0 AND (created_at, id) < (?, ?)
             ORDER BY created_at DESC, id DESC LIMIT ?`,
            [after.createdAt, after.id, limit],
          )
        : await db.query<RawRow>(
            `SELECT ${selectList(db)} FROM items WHERE deleted = 0 ORDER BY created_at DESC, id DESC LIMIT ?`,
            [limit],
          );
      return rows.map(fromRaw);
    },

    async findLiveByHash(contentHash: string): Promise<ItemRow | null> {
      const [row] = await db.query<RawRow>(
        `SELECT ${selectList(db)} FROM items WHERE deleted = 0 AND content_hash = ? ORDER BY created_at DESC LIMIT 1`,
        [contentHash],
      );
      return row ? fromRaw(row) : null;
    },

    async syncedIds(): Promise<string[]> {
      const rows = await db.query<{ id: string }>('SELECT id FROM items WHERE deleted = 0 AND seq IS NOT NULL');
      return rows.map((r) => r.id);
    },

    /** Id, seq and hash of every live item with one of these keyed hashes; no ciphertext is read. */
    async liveIdsByHash(hashes: readonly string[]): Promise<Array<{ id: string; seq: number | null; contentHash: string }>> {
      const out: Array<{ id: string; seq: number | null; contentHash: string }> = [];
      for (let i = 0; i < hashes.length; i += IN_CHUNK) {
        const part = hashes.slice(i, i + IN_CHUNK);
        const rows = await db.query<{ id: string; seq: number | null; content_hash: string }>(
          `SELECT id, seq, content_hash FROM items WHERE deleted = 0 AND content_hash IN (${part.map(() => '?').join(',')})`,
          part,
        );
        for (const r of rows) out.push({ id: r.id, seq: r.seq, contentHash: r.content_hash });
      }
      return out;
    },

    /** Every live item with this keyed hash (cross-device duplicates). */
    async liveByHash(contentHash: string): Promise<ItemRow[]> {
      const rows = await db.query<RawRow>(`SELECT ${selectList(db)} FROM items WHERE deleted = 0 AND content_hash = ?`, [contentHash]);
      return rows.map(fromRaw);
    },

    /** Tombstone: ciphertext dropped now, row kept until the server acknowledges the delete. */
    async markDeleted(id: string, now: number): Promise<void> {
      await db.run(
        `UPDATE items SET deleted = 1, body = NULL, thumb = NULL, ocr = NULL, chunks = NULL, meta = X'', dek = X'', updated_at = ? WHERE id = ?`,
        [now, id],
      );
    },

    /** The server's revision of an item, for the next push to build on. A tombstone has no ciphertext left to `put` back. */
    async setRevision(id: string, rev: number, seq: number): Promise<void> {
      await db.run('UPDATE items SET rev = ?, seq = ? WHERE id = ?', [rev, seq, id]);
    },

    /** Deletes every row, tombstones included (local only: nothing is queued for sync). */
    async deleteAll(): Promise<void> {
      await db.run('DELETE FROM items');
    },

    /** Removes tombstones nobody needs any more (never synced, or delete acknowledged). */
    async purge(id: string): Promise<void> {
      await db.run('DELETE FROM items WHERE id = ? AND deleted = 1', [id]);
    },

    /** Ids of live, unpinned, non-favorite items older than `cutoff`, for retention. */
    async expiredIds(cutoff: number): Promise<string[]> {
      const rows = await db.query<{ id: string }>(
        'SELECT id FROM items WHERE deleted = 0 AND pinned = 0 AND favorite = 0 AND created_at < ?',
        [cutoff],
      );
      return rows.map((r) => r.id);
    },

    async count(): Promise<number> {
      const [row] = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM items WHERE deleted = 0');
      return row?.n ?? 0;
    },
  };
}

export type ItemRepo = ReturnType<typeof itemRepo>;
