export type SqlValue = string | number | null | Uint8Array;

/**
 * The one database seam. Desktop wraps better-sqlite3 (main process), Android wraps
 * @capacitor-community/sqlite, tests wrap node:sqlite. Async because the Capacitor bridge is.
 */
export interface SqlDb {
  execute(sql: string): Promise<void>;
  run(sql: string, params?: SqlValue[]): Promise<{ changes: number }>;
  query<T>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /**
   * The SELECT expression that reads the BLOB `expr` as the column `as`; `query` must still return that
   * column as a Uint8Array (or null). Without it a BLOB is selected as it is.
   */
  selectBlob?(expr: string, as: string): string;
}

const QUOTED = '$quoted';

/**
 * Reads BLOBs as SQLite's quote() text (X'…' in hex, or NULL), for a bridge that is slow with bytes:
 * @capacitor-community/sqlite sends a BLOB to the WebView as a JSON array of numbers, which made
 * Android startup take seconds, while text crosses it quickly.
 */
export const quotedBlobs = {
  selectBlob: (expr: string, as: string): string => `quote(${expr}) AS "${as}${QUOTED}"`,
  /** Turns a row's quoted columns back into bytes under their own names, in place. */
  decode<T>(row: Record<string, unknown>): T {
    for (const key of Object.keys(row)) {
      if (!key.endsWith(QUOTED)) continue;
      const q = row[key] as string;
      delete row[key];
      row[key.slice(0, -QUOTED.length)] = q === 'NULL' ? null : fromQuotedHex(q);
    }
    return row as T;
  },
};

/** X'0A1B…' (upper-case hex) to bytes. */
function fromQuotedHex(q: string): Uint8Array {
  const out = new Uint8Array((q.length - 3) / 2);
  // '0'-'9' are 0x30-0x39 and 'A'-'F' 0x41-0x46: the low four bits, plus 9 for a letter.
  const nibble = (c: number): number => (c & 0xf) + (c >> 6) * 9;
  for (let i = 0, j = 2; i < out.length; i++, j += 2) out[i] = (nibble(q.charCodeAt(j)) << 4) | nibble(q.charCodeAt(j + 1));
  return out;
}

/**
 * Serializes transactions on a single connection. Without this, two async callers could
 * interleave statements inside each other's BEGIN/COMMIT.
 */
export class Transactor {
  private tail: Promise<unknown> = Promise.resolve();

  constructor(readonly db: SqlDb) {}

  transaction<T>(work: (db: SqlDb) => Promise<T>): Promise<T> {
    const result = this.tail.then(async () => {
      await this.db.execute('BEGIN IMMEDIATE');
      try {
        const value = await work(this.db);
        await this.db.execute('COMMIT');
        return value;
      } catch (error) {
        await this.db.execute('ROLLBACK');
        throw error;
      }
    });
    this.tail = result.catch(() => undefined);
    return result;
  }
}
