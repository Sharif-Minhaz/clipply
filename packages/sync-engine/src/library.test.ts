// @vitest-environment node
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createKeyring, fromUtf8, initCrypto, rotateKeyring, toB64, utf8, type Keyring } from '@clipply/crypto';
import { EncryptedItem, MAX_FILE_BYTES, type ServerItem } from '@clipply/shared-schemas';
import { itemRepo, migrate, outboxRepo, type SqlDb } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';

import { classifyText, saveFileName, uuidv7 } from './content';
import { htmlToText } from './html';
import { memoryChunkStore } from './chunks';
import { ClipLibrary, ContentTooLargeError, fitMetaOcr, fitOcr, ItemNotFoundError, MAX_CAPTURE_BYTES, META_OCR_BYTES } from './library';
import { exportBackup, importBackup } from './backup';

const DEVICE = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
let db: SqlDb;
let ring: Keyring;
let clock: number;
let lib: ClipLibrary;

beforeAll(initCrypto);
beforeEach(async () => {
  db = openTestDb();
  await migrate(db);
  ring = createKeyring();
  clock = 1_000;
  lib = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, now: () => clock++ });
});

describe('content helpers', () => {
  it('classifies urls, code and text', () => {
    expect(classifyText('https://example.com/a?b=1')).toBe('url');
    expect(classifyText('see https://example.com')).toBe('text');
    expect(classifyText('const x = 1;\nif (x) {\n  run();\n}')).toBe('code');
    expect(classifyText('Shopping list:\nmilk\neggs')).toBe('text');
  });

  it('extracts text from html without scripts', () => {
    expect(htmlToText('<p>Hi&nbsp;<b>there</b></p><script>alert(1)</script>')).toBe('Hi there');
  });

  it('makes time-ordered v7 uuids', () => {
    const a = uuidv7(1);
    const b = uuidv7(2);
    expect(a).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(a < b).toBe(true);
  });
});

describe('ClipLibrary', () => {
  it('captures text encrypted at rest and queues it for sync', async () => {
    const res = await lib.capture({ type: 'text', text: 'my secret note' });
    expect(res).toMatchObject({ duplicate: false });
    const row = await itemRepo(db).get(res!.id);
    const stored = Buffer.concat([row!.meta, row!.body!, row!.dek]).toString('latin1');
    expect(stored).not.toContain('my secret note');
    expect(stored).not.toContain('text/plain');
    expect(row).toMatchObject({ syncState: 'pending', keyEpoch: 1 });
    expect(await outboxRepo(db).pendingCount()).toBe(1);
    expect(fromUtf8(await lib.readBody(res!.id))).toBe('my secret note');
    expect(lib.list()[0]).toMatchObject({ preview: 'my secret note', meta: { kind: 'text', originDeviceId: DEVICE } });
  });

  it('ignores empty text and rejects oversize content', async () => {
    expect(await lib.capture({ type: 'text', text: '  \r\n ' })).toBeNull();
    await expect(lib.capture({ type: 'file', mime: 'x/y', name: 'a', data: new Uint8Array(MAX_CAPTURE_BYTES + 1) })).rejects.toThrow(ContentTooLargeError);
  });

  it('moves duplicates to the top instead of storing them twice', async () => {
    const a = await lib.capture({ type: 'text', text: 'same\r\n' });
    await lib.capture({ type: 'text', text: 'other' });
    const again = await lib.capture({ type: 'text', text: 'same  ' });
    expect(again).toEqual({ id: a!.id, duplicate: true });
    expect(lib.list().map((v) => v.preview)).toEqual(['same\r\n', 'other']);
    expect(await itemRepo(db).count()).toBe(2);
  });

  it('dedupes images by pixels when provided, and keeps text and file namespaces apart', async () => {
    const pixels = Uint8Array.of(1, 2, 3, 4);
    const a = await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(9), pixels, thumb: Uint8Array.of(5) });
    const b = await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(8), pixels });
    expect(b!.id).toBe(a!.id);
    expect(await lib.readThumb(a!.id)).toEqual(Uint8Array.of(5));
    const f = await lib.capture({ type: 'file', mime: 'text/plain', name: 'n.txt', data: utf8('hello') });
    const t = await lib.capture({ type: 'text', text: 'hello' });
    expect(f!.id).not.toBe(t!.id);
  });

  it('edits text, re-classifies and updates search', async () => {
    const { id } = (await lib.capture({ type: 'text', text: 'draft' }))!;
    await lib.editText(id, 'https://clipply.dev');
    expect(lib.get(id)?.meta).toMatchObject({ kind: 'url' });
    expect(lib.get(id)?.meta.editedAt).toBeGreaterThan(0);
    expect(lib.list({ query: 'CLIPPLY' }).map((v) => v.id)).toEqual([id]);
    expect(lib.list({ query: 'draft' })).toEqual([]);
    const img = (await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1) }))!;
    await expect(lib.editText(img.id, 'x')).rejects.toThrow(TypeError);
  });

  it('filters by kind and flags, which never reach the database in clear inside meta', async () => {
    const { id } = (await lib.capture({ type: 'text', text: 'pin me' }))!;
    await lib.capture({ type: 'html', html: '<b>bold move</b>' });
    await lib.setFlags(id, { pinned: true, favorite: undefined, title: 'Important' });
    expect(lib.list({ pinned: true }).map((v) => v.id)).toEqual([id]);
    // A legacy pin counts as a favorite.
    expect(lib.list({ favorite: true }).map((v) => v.id)).toEqual([id]);
    expect(lib.list({ favorite: false }).map((v) => v.id)).not.toContain(id);
    expect(lib.list({ kinds: ['html'] })[0]?.preview).toBe('bold move');
    expect(lib.list({ query: 'important' }).map((v) => v.id)).toEqual([id]);
    const row = await itemRepo(db).get(id);
    expect(row?.pinned).toBe(true);
    expect(Buffer.from(row!.meta).toString('latin1')).not.toContain('Important');
  });

  it('purges never-synced deletes and tombstones synced ones', async () => {
    const local = (await lib.capture({ type: 'text', text: 'a' }))!;
    const synced = (await lib.capture({ type: 'text', text: 'b' }))!;
    const row = await itemRepo(db).get(synced.id);
    await itemRepo(db).put({ ...row!, rev: 1, seq: 7, syncState: 'synced' });
    await lib.remove([local.id, synced.id, 'missing']);
    expect(await itemRepo(db).get(local.id)).toBeNull();
    expect(await itemRepo(db).get(synced.id)).toMatchObject({ deleted: true, body: null });
    const ops = await outboxRepo(db).due(Infinity, 10);
    expect(ops).toEqual([expect.objectContaining({ itemId: synced.id, type: 'delete' })]);
    expect(lib.list()).toEqual([]);
    await expect(lib.readBody(synced.id)).rejects.toThrow(ItemNotFoundError);
  });

  const add = async (text: string): Promise<string> => (await lib.capture({ type: 'text', text }))!.id;

  it('names clips, finds them by name, and takes the name away again', async () => {
    const id = await add('Passw0rd-guest');
    await lib.setFlags(id, { title: '  Office Wi-Fi ' });
    expect(lib.list({ query: 'wi-fi' }).map((v) => v.meta.title)).toEqual(['Office Wi-Fi']);
    await lib.setFlags(id, { title: ' ' });
    expect(lib.get(id)!.meta).not.toHaveProperty('title');
    expect(lib.list({ query: 'wi-fi' })).toHaveLength(0);
  });

  it('keeps snippets apart from history, through clearing, retention and a backup', async () => {
    const id = await add('Kind regards');
    const other = await add('something copied');
    await lib.setFlags(id, { expiresAt: 9_999_999 });
    await lib.setFlags(id, { snippet: true, title: 'Sign-off' });
    // An app that does not know snippets keeps it as a favorite; a snippet never deletes itself.
    expect(lib.get(id)!.meta).toMatchObject({ snippet: true, favorite: true });
    expect(lib.get(id)!.meta).not.toHaveProperty('expiresAt');
    await lib.setFlags(id, { favorite: false });
    expect(lib.get(id)!.meta.favorite).toBe(true);
    expect(lib.list({ snippet: true }).map((v) => v.id)).toEqual([id]);
    expect(lib.list({ snippet: false }).map((v) => v.id)).toEqual([other]);

    const { data } = await exportBackup(lib, 'correct horse battery');
    clock = 1e9;
    await lib.applyRetention(1);
    await lib.clear();
    expect(lib.list().map((v) => v.id)).toEqual([id]);
    await lib.remove([id]);
    await importBackup(lib, data, 'correct horse battery');
    expect(lib.list({ snippet: true })[0]).toMatchObject({ preview: 'Kind regards', meta: { title: 'Sign-off', favorite: true } });

    const [back] = lib.list({ snippet: true });
    await lib.setFlags(back!.id, { snippet: false });
    expect(lib.list({ snippet: false }).map((v) => v.preview)).toContain('Kind regards');
    const image = await lib.capture({ type: 'image', mime: 'image/png', data: new Uint8Array([1, 2, 3]) });
    await expect(lib.setFlags(image!.id, { snippet: true })).rejects.toThrow('only text');
  });

  it('trashes and restores once, however often and at the same time it is asked, and leaves other clips alone', async () => {
    const id = await add('asked twenty times');
    const other = await add('never deleted');
    await Promise.all(Array.from({ length: 20 }, () => lib.trash([id, id, 'missing'])));
    const { trashedAt } = lib.get(id)!.meta;
    clock += 86_400_000;
    // Deleting it again does not start its 7 days anew.
    await lib.trash([id]);
    expect(lib.get(id)!.meta.trashedAt).toBe(trashedAt);
    const { createdAt } = lib.get(other)!.meta;
    await Promise.all(Array.from({ length: 20 }, () => lib.restore([id, other])));
    expect(lib.get(other)!.meta.createdAt).toBe(createdAt);
    expect(lib.list().map((v) => v.id)).toEqual([id, other]);
    expect(await lib.emptyTrash([id, other])).toBe(0);
    expect(await lib.emptyTrash()).toBe(0);
    await lib.trash([]);
    expect(lib.list()).toHaveLength(2);
  });

  it('deletes a clip when its time is up, hides it from that moment, and leaves it out of backups', async () => {
    const id = await add('code 493 201');
    const kept = await add('kept');
    await lib.setFlags(id, { expiresAt: 5_000, favorite: true });
    const { count } = await exportBackup(lib, 'correct horse battery');
    expect(count).toBe(1);
    expect(await lib.removeExpired()).toBe(0);
    clock = 5_000;
    expect(lib.list().map((v) => v.id)).toEqual([kept]);
    expect(await lib.removeExpired()).toBe(1);
    expect(lib.get(id)).toBeUndefined();

    const again = await add('second code');
    await lib.setFlags(again, { expiresAt: 6_000 });
    await lib.setFlags(again, { expiresAt: null });
    // Copied again before the sweep: a new copy, which stays.
    const third = await add('third code');
    await lib.setFlags(third, { expiresAt: 7_000 });
    clock = 8_000;
    expect((await lib.capture({ type: 'text', text: 'third code' }))!.id).toBe(third);
    expect(await lib.removeExpired()).toBe(0);
    expect(lib.list()).toHaveLength(3);
  });

  it('keeps a snippet and a deletion time set on another device when both changed the clip at once', async () => {
    const other = new ClipLibrary({ db: openTestDb(), keyring: () => ring, deviceId: uuidv7(1), now: () => clock++ });
    const otherDb = (other as unknown as { deps: { db: SqlDb } }).deps.db;
    await migrate(otherDb);
    const onServer = async (source: ClipLibrary, id: string, rev: number): Promise<ServerItem> => {
      const r = (await source.row(id))!;
      return { deleted: false, rev, seq: rev, updatedAt: 1, item: { id, encVersion: 1, keyEpoch: r.keyEpoch, dek: toB64(r.dek), meta: toB64(r.meta), body: toB64(r.body!) } };
    };
    for (const [text, flags] of [['address', { snippet: true }], ['code', { expiresAt: 9_000 }]] as const) {
      const id = await add(text);
      await lib.ackPush(id, (await outboxRepo(db).forItem(id))!.opId, 1, 1);
      await other.applyRemote(await onServer(lib, id, 1));
      await other.setFlags(id, flags);
      await lib.setFlags(id, { title: 'mine', favorite: false });
      expect(await lib.resolveConflict(id, (await outboxRepo(db).forItem(id))!.opId, await onServer(other, id, 2))).toBe('merged');
      expect(lib.get(id)!.meta).toMatchObject({ ...flags, title: 'mine', favorite: 'snippet' in flags });
    }
  });

  it('filters by the device a clip came from and by when it was copied', async () => {
    const first = await add('early');
    const other = new ClipLibrary({ db, keyring: () => ring, deviceId: uuidv7(1), now: () => clock++ });
    clock = 50_000;
    const { id: phone } = (await other.capture({ type: 'text', text: 'from the phone' }))!;
    await lib.load();
    const phoneId = lib.get(phone)!.meta.originDeviceId;
    expect(lib.list({ devices: [phoneId] }).map((v) => v.id)).toEqual([phone]);
    expect(lib.list({ notDevices: [phoneId] }).map((v) => v.id)).toEqual([first]);
    const { createdAt } = lib.get(phone)!.meta;
    expect(lib.list({ from: createdAt }).map((v) => v.id)).toEqual([phone]);
    expect(lib.list({ to: createdAt }).map((v) => v.id)).toEqual([first]);
    expect(lib.page({ devices: [phoneId], to: createdAt }).total).toBe(0);
  });

  it('applies retention but keeps pinned and favorite items', async () => {
    const old = (await lib.capture({ type: 'text', text: 'old' }))!;
    const keep = (await lib.capture({ type: 'text', text: 'keep' }))!;
    await lib.setFlags(keep.id, { favorite: true });
    clock = 10_000;
    await lib.capture({ type: 'text', text: 'fresh' });
    expect(await lib.applyRetention(5_000)).toBe(1);
    expect(lib.get(old.id)).toBeUndefined();
    expect(lib.list().map((v) => v.preview).sort()).toEqual(['fresh', 'keep']);
  });

  it('reloads from disk, survives key rotation and isolates corrupt rows', async () => {
    const before = (await lib.capture({ type: 'text', text: 'before rotation' }))!;
    ring = rotateKeyring(ring);
    const after = (await lib.capture({ type: 'text', text: 'after rotation' }))!;
    expect((await itemRepo(db).get(after.id))?.keyEpoch).toBe(2);

    const row = await itemRepo(db).get(before.id);
    const meta = row!.meta.slice();
    meta[meta.length - 1]! ^= 1;
    await itemRepo(db).put({ ...row!, meta });

    const fresh = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE });
    await fresh.load();
    expect(fresh.list().map((v) => v.preview)).toEqual(['after rotation']);
    expect(fresh.corruptCount).toBe(1);
  });

  it('loads the newest clips first, and a change made while the rest load is kept', async () => {
    for (let i = 0; i < 130; i++) await lib.capture({ type: 'text', text: `clip ${i}` });
    const oldest = lib.list().at(-1)!;
    const fresh = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, now: () => clock++ });
    let first = 0;
    let favorited: Promise<void> = Promise.resolve();
    const loaded = fresh.load(() => {
      first = fresh.list().length;
      // The oldest clip is not indexed yet; favoriting it now must survive the page that reads it.
      favorited = fresh.setFlags(oldest.id, { favorite: true });
    });
    await loaded;
    await favorited;
    expect(first).toBe(100);
    expect(fresh.list()).toHaveLength(130);
    expect(fresh.list().find((v) => v.id === oldest.id)!.meta.favorite).toBe(true);
  });

  it('downloads a remote body once when a copy races a background prefetch', async () => {
    const { id } = (await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(9, 8, 7) }))!;
    const row = await itemRepo(db).get(id);
    await itemRepo(db).put({ ...row!, body: null, blobKey: 'k', blobSize: row!.body!.length });
    let fetches = 0;
    const remote = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, fetchBlob: async () => (fetches++, row!.body!) });
    await remote.load();
    const [, body] = await Promise.all([remote.cacheBody(id), remote.readBody(id)]);
    expect(body).toEqual(Uint8Array.of(9, 8, 7));
    expect(fetches).toBe(1);
    expect((await itemRepo(db).get(id))!.body).toEqual(row!.body);
  });

  it('re-keys local history into another vault without touching bodies', async () => {
    const { id } = (await lib.capture({ type: 'text', text: 'joins the account' }))!;
    await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) });
    const before = await itemRepo(db).get(id);
    const old = ring;
    ring = createKeyring();
    expect(await lib.adoptKeyring(old)).toBe(2);
    const after = await itemRepo(db).get(id);
    expect(after!.body).toEqual(before!.body);
    expect(after!.dek).not.toEqual(before!.dek);
    expect(after!.contentHash).toBe(lib.hashOf({ type: 'text', text: 'joins the account' }));
    expect(lib.list().map((v) => v.preview)).toContain('joins the account');
    expect(lib.corruptCount).toBe(0);
    expect(await lib.capture({ type: 'text', text: 'joins the account' })).toMatchObject({ id, duplicate: true });
  });

  it('counts clips per hour, oldest first, leaving out older ones', async () => {
    const HOUR = 3_600_000;
    for (const [text, at] of [['too old', 0], ['first', 2.5 * HOUR], ['second', 2.6 * HOUR], ['latest', 4.9 * HOUR]] as const) {
      clock = at;
      await lib.capture({ type: 'text', text });
    }
    clock = 5 * HOUR;
    expect(lib.hourlyCounts(3)).toEqual([2, 0, 1]);
    expect(lib.hourlyCounts(24).reduce((a, b) => a + b)).toBe(4);
  });

  it('notifies subscribers and exposes the hash for self-write detection', async () => {
    let calls = 0;
    const off = lib.subscribe(() => calls++);
    await lib.capture({ type: 'text', text: 'x' });
    off();
    await lib.capture({ type: 'text', text: 'y' });
    expect(calls).toBe(1);
    expect(lib.hashOf({ type: 'text', text: 'x\r\n' })).toBe(lib.list({ query: 'x' })[0]?.meta.contentHash);
  });
});

describe('pulling a page of changes', () => {
  type LiveItem = Extract<ServerItem, { deleted: false }>;
  /** What another device's capture looks like when it comes back from a pull. */
  async function serverItem(source: ClipLibrary, sourceDb: SqlDb, text: string, seq: number): Promise<LiveItem> {
    const { id } = (await source.capture({ type: 'text', text }))!;
    const row = (await itemRepo(sourceDb).get(id))!;
    const item = { id, encVersion: 1 as const, keyEpoch: row.keyEpoch, dek: toB64(row.dek), meta: toB64(row.meta), body: toB64(row.body!) };
    return { deleted: false, rev: 1, seq, updatedAt: seq, item };
  }

  it('applies a whole page in one transaction with one notification, keeping dedupe and deletes', async () => {
    const otherDb = openTestDb();
    await migrate(otherDb);
    const other = new ClipLibrary({ db: otherDb, keyring: () => ring, deviceId: DEVICE });
    const thirdDb = openTestDb();
    await migrate(thirdDb);
    const third = new ClipLibrary({ db: thirdDb, keyring: () => ring, deviceId: DEVICE });
    const page = [
      await serverItem(other, otherDb, 'alpha', 1),
      await serverItem(other, otherDb, 'beta', 2),
      await serverItem(other, otherDb, 'gamma', 3),
      // The same text copied on a third device: the later seq loses.
      await serverItem(third, thirdDb, 'alpha', 4),
    ];
    const gone: ServerItem = { deleted: true, id: page[1]!.item.id, rev: 2, seq: 5, updatedAt: 5 };

    let begins = 0;
    const counting: SqlDb = { ...db, execute: async (sql) => ((begins += sql.startsWith('BEGIN') ? 1 : 0), db.execute(sql)) };
    const fresh = new ClipLibrary({ db: counting, keyring: () => ring, deviceId: DEVICE });
    let notified = 0;
    fresh.subscribe(() => notified++);

    expect(await fresh.applyRemotePage([...page, gone])).toEqual(['applied', 'applied', 'applied', 'applied', 'applied']);
    expect(begins).toBe(1);
    expect(notified).toBe(1);
    expect(fresh.list().map((v) => v.preview).sort()).toEqual(['alpha', 'gamma']);
    const loser = page[3]!.item.id;
    expect((await outboxRepo(db).forItem(loser))?.type).toBe('delete');

    // Pulled again (a retry after a lost response): nothing changes, nobody is notified.
    expect(await fresh.applyRemotePage(page.slice(0, 1))).toEqual(['skipped']);
    expect(notified).toBe(1);
    expect(fresh.hasUnknownEpoch(page)).toBe(false);
    expect(fresh.hasUnknownEpoch([{ ...page[0]!, item: { ...page[0]!.item, keyEpoch: 99 } }])).toBe(true);
  });

  it('does not take a clip in the trash for a duplicate, whichever of the two comes first in the page', async () => {
    const otherDb = openTestDb();
    await migrate(otherDb);
    const other = new ClipLibrary({ db: otherDb, keyring: () => ring, deviceId: DEVICE, now: () => clock++ });
    for (const [text, trashedFirst] of [['one', true], ['two', false]] as const) {
      const trashed = await serverItem(other, otherDb, text, trashedFirst ? 1 : 2);
      await other.trash([trashed.item.id]);
      trashed.item.meta = toB64((await itemRepo(otherDb).get(trashed.item.id))!.meta);
      const thirdDb = openTestDb();
      await migrate(thirdDb);
      const live = await serverItem(new ClipLibrary({ db: thirdDb, keyring: () => ring, deviceId: DEVICE }), thirdDb, text, trashedFirst ? 2 : 1);
      await lib.applyRemotePage(trashedFirst ? [trashed, live] : [live, trashed]);
      expect(lib.list({ query: text }).map((v) => v.id)).toEqual([live.item.id]);
      expect(lib.list({ query: text, trashed: true }).map((v) => v.id)).toEqual([trashed.item.id]);
    }
    expect(await outboxRepo(db).pendingCount()).toBe(0);
  });

  it('builds a delete on the revision of a push that was still under way', async () => {
    const id = (await lib.capture({ type: 'text', text: 'in flight' }))!.id;
    await lib.ackPush(id, (await outboxRepo(db).forItem(id))!.opId, 1, 1);
    await lib.setFlags(id, { title: 'on its way' });
    const { opId } = (await outboxRepo(db).forItem(id))!;
    await lib.remove([id]);
    await lib.ackPush(id, opId, 2, 5);
    expect(await lib.row(id)).toMatchObject({ deleted: true, rev: 2, seq: 5 });
    expect((await outboxRepo(db).forItem(id))?.type).toBe('delete');
  });

  it('keeps a restored clip out of the trash in a merge, although the restoring device has a slow clock', async () => {
    const id = (await lib.capture({ type: 'text', text: 'two clocks' }))!.id;
    await lib.ackPush(id, (await outboxRepo(db).forItem(id))!.opId, 1, 1);
    clock = 900_000;
    await lib.trash([id]);
    const row = (await lib.row(id))!;
    const inTrash: ServerItem = { deleted: false, rev: 2, seq: 2, updatedAt: 1, item: { id, encVersion: 1, keyEpoch: row.keyEpoch, dek: toB64(row.dek), meta: toB64(row.meta), body: toB64(row.body!) } };
    clock = 5_000;
    await lib.restore([id]);
    expect(await lib.resolveConflict(id, (await outboxRepo(db).forItem(id))!.opId, inTrash)).toBe('merged');
    expect(lib.list().map((v) => v.id)).toEqual([id]);
    expect(lib.list({ trashed: true })).toEqual([]);
  });
});

describe('encrypted backup', () => {
  it('exports with a passphrase and imports into another vault, keeping metadata and skipping duplicates', async () => {
    const t = await lib.capture({ type: 'text', text: 'backup me' });
    await lib.setFlags(t!.id, { pinned: true, title: 'Kept' });
    await lib.capture({ type: 'image', mime: 'image/png', data: new Uint8Array([1, 2, 3]), thumb: new Uint8Array([9]) });
    const { data, count } = await exportBackup(lib, 'long enough passphrase');
    expect(count).toBe(2);
    expect(new TextDecoder().decode(data)).not.toContain('backup me');

    const otherDb = openTestDb();
    await migrate(otherDb);
    const otherRing = createKeyring();
    const other = new ClipLibrary({ db: otherDb, keyring: () => otherRing, deviceId: DEVICE });
    await other.capture({ type: 'text', text: 'backup me' });
    await expect(importBackup(other, data, 'wrong passphrase!!')).rejects.toThrow(/wrong passphrase/);
    expect(await importBackup(other, data, 'long enough passphrase')).toEqual({ imported: 1, duplicates: 1, failed: 0 });
    const img = other.list({ kinds: ['image'] })[0]!;
    expect(await other.readBody(img.id)).toEqual(new Uint8Array([1, 2, 3]));
    expect(await other.readThumb(img.id)).toEqual(new Uint8Array([9]));
    expect(img.meta.createdAt).toBe(lib.list({ kinds: ['image'] })[0]!.meta.createdAt);
  });

  it('keeps the recognized text of images, and gives it to a copy that had none', async () => {
    const text = `${'word '.repeat(2000)}last`;
    const scanned = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, recognizeText: async () => text });
    const { id } = (await scanned.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) }))!;
    await scanned.recognize(id);
    const { data } = await exportBackup(scanned, 'long enough passphrase');

    const otherDb = openTestDb();
    await migrate(otherDb);
    const otherRing = createKeyring();
    const other = new ClipLibrary({ db: otherDb, keyring: () => otherRing, deviceId: DEVICE });
    await importBackup(other, data, 'long enough passphrase');
    const [img] = other.list({ query: 'last' });
    expect(await other.readOcr(img!.id)).toBe(text);

    const bareDb = openTestDb();
    await migrate(bareDb);
    const bare = new ClipLibrary({ db: bareDb, keyring: () => otherRing, deviceId: DEVICE });
    const had = (await bare.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) }))!;
    expect(await importBackup(bare, data, 'long enough passphrase')).toEqual({ imported: 0, duplicates: 1, failed: 0 });
    expect(await bare.readOcr(had.id)).toBe(text);
  });
});

describe('saveFileName', () => {
  it('keeps file names and matches image extensions to the mime type', () => {
    expect(saveFileName({ kind: 'file', mime: 'application/pdf', file: { name: 'a.pdf' } } as never)).toBe('a.pdf');
    expect(saveFileName({ kind: 'image', mime: 'image/jpeg' })).toBe('image.jpg');
    expect(saveFileName({ kind: 'image', mime: 'image/WEBP' })).toBe('image.webp');
    expect(saveFileName({ kind: 'image', mime: 'image/x-unknown' })).toBe('image.png');
    expect(saveFileName({ kind: 'text', mime: 'text/plain' })).toBe('clip.txt');
  });
});

describe('text recognition', () => {
  it('never scans on capture; recognizes on demand, stores the text in the meta and makes it searchable', async () => {
    const seen: string[] = [];
    const ocr = new ClipLibrary({
      db, keyring: () => ring, deviceId: DEVICE, now: () => clock++,
      recognizeText: async (image, mime, languages) => (seen.push(`${mime}:${image.length}:${languages?.join('+') ?? 'default'}`), '  Invoice   #42\n\n\nTotal  9.99 '),
    });
    const { id } = (await ocr.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) }))!;
    expect(seen).toEqual([]);
    expect(ocr.get(id)?.meta.ocr).toBeUndefined();
    expect(await ocr.recognize(id)).toBe('Invoice #42\nTotal 9.99');
    expect(seen).toEqual(['image/png:3:default']);
    expect(ocr.get(id)?.meta.ocr).toBe('Invoice #42\nTotal 9.99');
    expect(ocr.list({ query: 'invoice' }).map((v) => v.id)).toEqual([id]);
    // A language picked for one scan reaches the recognizer.
    await ocr.recognize(id, ['jpn']);
    expect(seen.at(-1)).toBe('image/png:3:jpn');
    // Part of an image is read and tidied, but nothing is stored.
    const before = ocr.list().length;
    expect(await ocr.recognizeImage(Uint8Array.of(9), 'image/png', [])).toBe('Invoice #42\nTotal 9.99');
    expect(seen.at(-1)).toBe('image/png:1:');
    expect(ocr.list()).toHaveLength(before);
    const text = (await ocr.capture({ type: 'text', text: 'not an image' }))!;
    await expect(ocr.recognize(text.id)).rejects.toThrow(TypeError);
  });

  it('a failed scan leaves the item untouched; no text found is stored as empty', async () => {
    let fail = true;
    const ocr = new ClipLibrary({
      db, keyring: () => ring, deviceId: DEVICE, now: () => clock++,
      recognizeText: async () => {
        if (fail) throw new Error('engine crashed');
        return '';
      },
    });
    const { id } = (await ocr.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(7) }))!;
    await expect(ocr.recognize(id)).rejects.toThrow('engine crashed');
    expect(ocr.get(id)?.meta.ocr).toBeUndefined();
    fail = false;
    expect(await ocr.recognize(id)).toBe('');
    expect(ocr.get(id)?.meta.ocr).toBe('');
  });

  it('cuts long text so the sealed meta still fits the wire limit, even with a full title', async () => {
    const long = 'অক্ষর '.repeat(2000);
    expect(utf8(JSON.stringify(fitMetaOcr(long))).length - 2).toBeLessThanOrEqual(META_OCR_BYTES);
    const ocr = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, now: () => clock++, recognizeText: async () => long });
    const { id } = (await ocr.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(4) }))!;
    // The caller gets everything to copy; only the stored copy is cut.
    expect(await ocr.recognize(id)).toBe(long.trim());
    expect(ocr.get(id)?.meta.ocr).toBe(fitMetaOcr(long));
    expect(await ocr.readOcr(id)).toBe(fitOcr(long));
    await ocr.setFlags(id, { title: 'শ'.repeat(200), expiresAt: 1_800_000_000_000 });
    clock = 1_790_000_000_000;
    await ocr.trash([id]);
    const row = (await itemRepo(db).get(id))!;
    expect(EncryptedItem.shape.meta.safeParse(toB64(row.meta)).success).toBe(true);
    expect(EncryptedItem.shape.ocr.safeParse(toB64(row.ocr!)).success).toBe(true);
  });

  it('searches all recognized text, not only the part in the meta', async () => {
    const page = `${'lorem ipsum dolor '.repeat(300)}needle at the end`;
    const ocr = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, now: () => clock++, recognizeText: async () => page });
    const { id } = (await ocr.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(5) }))!;
    await ocr.recognize(id);
    expect(ocr.get(id)?.meta.ocr).not.toContain('needle');
    expect(ocr.list({ query: 'needle at' }).map((v) => v.id)).toEqual([id]);
    const fresh = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE });
    await fresh.load();
    expect(fresh.list({ query: 'needle at' }).map((v) => v.id)).toEqual([id]);
    expect((await itemRepo(db).get(id))!.ocr!.toString()).not.toContain('needle');
  });

  it('still reads text an older app stored in the meta only', async () => {
    const { id } = (await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(6) }))!;
    expect(await lib.readOcr(id)).toBeNull();
    const old = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, recognizeText: async () => 'old result' });
    await old.load();
    await old.recognize(id);
    await itemRepo(db).put({ ...(await itemRepo(db).get(id))!, ocr: null });
    expect(await lib.readOcr(id)).toBe('old result');
  });

  it('joins Japanese characters that the engine spaced out, and nothing else', () => {
    expect(fitOcr('日 本 語 の テ ス ト OK 2 回')).toBe('日本語のテスト OK 2 回');
    expect(fitOcr('नमस्ते दुनिया')).toBe('नमस्ते दुनिया');
  });
});

describe('large text', () => {
  const big = `first line\n${'filler text '.repeat(20_000)}\nneedle in the middle\n${'more filler '.repeat(20_000)}`;

  it('has a preview and is searchable, also after a restart', async () => {
    const { id } = (await lib.capture({ type: 'text', text: big }))!;
    expect(lib.get(id)!.preview).toMatch(/^first line/);
    expect(lib.list({ query: 'needle in' }).map((v) => v.id)).toEqual([id]);
    const fresh = new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE });
    await fresh.load();
    await fresh.indexLargeText();
    expect(fresh.get(id)!.preview).toMatch(/^first line/);
    expect(fresh.list({ query: 'needle in' }).map((v) => v.id)).toEqual([id]);
  });

  it('downloads a body that is only on the server, and tries again after being offline', async () => {
    const { id } = (await lib.capture({ type: 'text', text: big }))!;
    const row = (await itemRepo(db).get(id))!;
    await itemRepo(db).put({ ...row, body: null, blobKey: 'k', blobSize: 1 });
    let online = false;
    const remote = new ClipLibrary({
      db, keyring: () => ring, deviceId: DEVICE,
      fetchBlob: async () => {
        if (!online) throw new Error('offline');
        return row.body!;
      },
    });
    await remote.load();
    await remote.indexLargeText();
    expect(remote.list({ query: 'needle in' })).toEqual([]);
    online = true;
    await remote.indexLargeText();
    expect(remote.list({ query: 'needle in' }).map((v) => v.id)).toEqual([id]);
  });
});

describe('files over one upload', () => {
  const store = memoryChunkStore();
  const bytes = (n: number): Uint8Array => Uint8Array.from({ length: n }, (_, i) => (i * 31 + (i >> 8)) & 255);
  const open = (): ClipLibrary => new ClipLibrary({ db, keyring: () => ring, deviceId: DEVICE, now: () => clock++, chunks: store });

  it('keeps them in encrypted chunks, reads them back, and removes the chunks with the item', async () => {
    const l = open();
    const data = bytes(MAX_CAPTURE_BYTES + 5_000_000);
    const { id } = (await l.capture({ type: 'file', mime: 'video/mp4', name: 'a.mp4', data }))!;
    const row = (await itemRepo(db).get(id))!;
    expect(row).toMatchObject({ body: null, chunks: [null, null, null, null] });
    expect(Buffer.compare(await l.readBody(id), data)).toBe(0);
    expect(Buffer.from((await store.get(id, 0))!).includes(Buffer.from(data.subarray(0, 64)))).toBe(false);
    expect(await l.capture({ type: 'file', mime: 'video/mp4', name: 'a.mp4', data })).toEqual({ id, duplicate: true });
    expect(await store.ids()).toEqual([id]);

    // Swapped chunks do not pass as each other.
    await store.put(id, 0, (await store.get(id, 1))!);
    await expect(l.readBody(id)).rejects.toThrow(/authentication/);

    await l.remove([id]);
    expect(await store.ids()).toEqual([]);
  });

  it('sweeps chunks without an item on start, and still refuses oversize text and files', async () => {
    await store.put('orphan', 0, Uint8Array.of(1));
    const l = open();
    await l.load();
    expect(await store.ids()).toEqual([]);
    await expect(l.capture({ type: 'text', text: 'x'.repeat(MAX_CAPTURE_BYTES + 1) })).rejects.toThrow(ContentTooLargeError);
    await expect(l.capture({ type: 'file', mime: 'x/y', name: 'a', data: new Uint8Array(MAX_FILE_BYTES + 1) })).rejects.toThrow(ContentTooLargeError);
  });
});

describe('similar texts', () => {
  it('puts the clip to keep first: a favorite, else the newest', async () => {
    const a = await lib.capture({ type: 'text', text: 'Buy milk, eggs' });
    const b = await lib.capture({ type: 'text', text: 'buy milk eggs' });
    await lib.capture({ type: 'text', text: 'unrelated words' });
    expect((await lib.similarTexts()).map((g) => g.map((v) => v.id))).toEqual([[b!.id, a!.id]]);
    await lib.setFlags(a!.id, { favorite: true });
    expect((await lib.similarTexts())[0]!.map((v) => v.id)).toEqual([a!.id, b!.id]);
  });
});

describe('pagination', () => {
  it('returns one page of matches, newest first, with the total', async () => {
    for (const t of ['one', 'two', 'three', 'four', 'five']) await lib.capture({ type: 'text', text: t });
    expect(lib.page({ limit: 2 })).toMatchObject({ total: 5, items: [{ preview: 'five' }, { preview: 'four' }] });
    expect(lib.page({ offset: 4, limit: 2 }).items.map((v) => v.preview)).toEqual(['one']);
    expect(lib.page({ offset: 10, limit: 2 })).toEqual({ items: [], total: 5 });
    // Filters apply before paging, so the total counts matches only.
    expect(lib.page({ query: 'o', offset: 1, limit: 1 })).toMatchObject({ total: 3, items: [{ preview: 'two' }] });
  });
});
