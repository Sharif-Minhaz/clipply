// @vitest-environment node
/** The trash on one device, tested from the owner's request alone. */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createKeyring, fromUtf8, initCrypto, type Keyring } from '@clipply/crypto';
import { migrate, type SqlDb } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';

import { exportBackup, importBackup } from './backup';
import { deletesAt, TRASH_MS, type ListFilter } from './flags';
import { ClipLibrary } from './library';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const START = Date.UTC(2026, 0, 1);
const PASSPHRASE = 'correct horse battery';

let db: SqlDb;
let ring: Keyring;
/** Stands still unless a test moves it, so the edges of the 7 days are exact. */
let clock: number;
let lib: ClipLibrary;

const open = (): ClipLibrary => new ClipLibrary({ db, keyring: () => ring, deviceId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', now: () => clock });
beforeAll(initCrypto);
beforeEach(async () => {
  db = openTestDb();
  await migrate(db);
  ring = createKeyring();
  clock = START;
  lib = open();
});

/** Copies a text one second after whatever happened before. */
async function add(text: string): Promise<string> {
  clock += 1_000;
  return (await lib.capture({ type: 'text', text }))!.id;
}
const history = (f: ListFilter = {}): string[] => lib.list(f).map((v) => v.id);
const trash = (f: ListFilter = {}): string[] => lib.list({ ...f, trashed: true }).map((v) => v.id);

describe('deleting a clip', () => {
  it('moves it out of the history and into the trash, where it can still be read', async () => {
    const id = await add('buy milk, eggs');
    const other = await add('buy milk eggs');
    await lib.trash([id, 'missing']);
    expect(history()).toEqual([other]);
    expect(lib.page({ query: 'milk' })).toMatchObject({ total: 1, items: [{ id: other }] });
    // Not offered as the twin of a clip that is still there.
    expect(await lib.similarTexts()).toEqual([]);

    expect(lib.page({ trashed: true })).toMatchObject({ total: 1, items: [{ id, preview: 'buy milk, eggs', meta: { kind: 'text', trashedAt: clock } }] });
    expect(fromUtf8(await lib.readBody(id))).toBe('buy milk, eggs');
    expect(trash({ query: 'nothing like it' })).toEqual([]);

    // Still so after the app was closed.
    lib = open();
    await lib.load();
    expect([history(), trash()]).toEqual([[other], [id]]);
    expect(deletesAt(lib.get(id)!.meta)).toBe(clock + WEEK);
  });

  it('counts the trash apart from the history', async () => {
    await lib.trash([await add('12345'), await add('123')]);
    await add('1234567');
    expect(await lib.stats()).toMatchObject({ count: 1, bytes: 7, byKind: { text: { count: 1, bytes: 7 } }, trash: { count: 2, bytes: 8 } });
    const star = await add('starred');
    await lib.setFlags(star, { favorite: true });
    await lib.trash([star]);
    expect(await lib.stats()).toMatchObject({ count: 1, kept: 0, trash: { count: 3 } });
  });

  it('"Clear history" does the same, spares favorites, and leaves the trash as it is', async () => {
    const before = await add('in the trash already');
    await lib.trash([before]);
    const since = clock;
    const [star, link, note] = [await add('starred'), await add('https://clipply.dev'), await add('a note')];
    await lib.setFlags(star, { favorite: true });
    expect(await lib.clear(['url'])).toBe(1);
    expect(trash().sort()).toEqual([before, link].sort());
    expect(await lib.clear()).toBe(1);
    expect(history()).toEqual([star]);
    expect(trash().sort()).toEqual([before, link, note].sort());
    expect(deletesAt(lib.get(before)!.meta)).toBe(since + WEEK);
  });
});

describe('after 7 days', () => {
  it('deletes a clip for good by itself: not a millisecond early, and out of sight from that moment', async () => {
    expect(TRASH_MS).toBe(WEEK);
    const id = await add('gone in a week');
    const kept = await add('stays');
    clock = START + 30 * DAY; // counted from the delete, not from the copy
    await lib.trash([id]);
    clock += DAY;
    await lib.trash([id]); // deleted already: the 7 days do not start again
    clock = START + 37 * DAY - 1;
    expect(await lib.removeExpired()).toBe(0);
    expect(trash()).toEqual([id]);
    clock += 1;
    expect([history(), trash()]).toEqual([[kept], []]);
    expect(await lib.removeExpired()).toBe(1);
    expect(lib.get(id)).toBeUndefined();
    await expect(lib.readBody(id)).rejects.toThrow();
    expect(history()).toEqual([kept]);
  });

  it('includes favorites and snippets, and a sooner deletion time of its own counts, a later one does not', async () => {
    const [star, snippet, sooner, later] = [await add('starred'), await add('Kind regards'), await add('code 1'), await add('code 2')];
    await lib.setFlags(star, { favorite: true });
    await lib.setFlags(snippet, { snippet: true });
    await lib.setFlags(sooner, { expiresAt: START + 2 * DAY });
    await lib.setFlags(later, { expiresAt: START + 60 * DAY });
    clock = START + DAY;
    await lib.trash([star, snippet, sooner, later]);
    expect([sooner, later].map((id) => deletesAt(lib.get(id)!.meta))).toEqual([START + 2 * DAY, START + 8 * DAY]);
    clock = START + 2 * DAY;
    expect(await lib.removeExpired()).toBe(1);
    expect(trash().sort()).toEqual([star, snippet, later].sort());
    clock = START + 8 * DAY;
    expect(await lib.removeExpired()).toBe(3);
    expect(lib.get(star)).toBeUndefined();
  });

  it('"Keep clips for N days" never shortens the 7 days, and still deletes the rest for good', async () => {
    const [deleted, old] = [await add('deleted by hand'), await add('old')];
    clock = START + 20 * DAY;
    await lib.trash([deleted]);
    clock += 7 * DAY - 1;
    expect(await lib.applyRetention(DAY)).toBe(1);
    expect(lib.get(old)).toBeUndefined();
    expect(trash()).toEqual([deleted]);
  });
});

describe('restoring a clip', () => {
  it('puts it on top of the history as it was, and it stays', async () => {
    const id = await add('Kind regards');
    const newer = await add('copied later');
    await lib.setFlags(id, { snippet: true, title: 'Sign-off' });
    clock = START + 30 * DAY;
    await lib.trash([id]);
    clock += DAY;
    await lib.restore([id, 'missing']);
    expect(history()).toEqual([id, newer]);
    expect(trash()).toEqual([]);
    expect(lib.get(id)!.meta).toMatchObject({ snippet: true, favorite: true, title: 'Sign-off' });
    expect(deletesAt(lib.get(id)!.meta)).toBeUndefined();
    clock += WEEK;
    expect(await lib.removeExpired()).toBe(0);
    expect(history()).toEqual([id, newer]);
  });

  it('does not lose an old clip again to "Keep clips for N days"', async () => {
    const id = await add('copied long ago');
    await lib.trash([id]);
    clock = START + 5 * DAY;
    await lib.restore([id]);
    expect(await lib.applyRetention(DAY)).toBe(0);
    expect(history()).toEqual([id]);
  });

  it('happens too when the same content is copied again, also in the last moment, without a second clip', async () => {
    const id = await add('copied twice');
    const image = (await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) }))!.id;
    await lib.trash([id, image]);
    const newer = await add('something else');
    clock += 1_000;
    expect(await lib.capture({ type: 'image', mime: 'image/png', data: Uint8Array.of(1, 2, 3) })).toEqual({ id: image, duplicate: true });
    clock = START + 9 * DAY; // its time is up, but nothing has cleaned up yet
    const again = (await lib.capture({ type: 'text', text: 'copied twice' }))!.id;
    expect(await lib.removeExpired()).toBe(0);
    expect(history()).toEqual([again, image, newer]);
    expect(lib.list({ query: 'copied twice' })).toHaveLength(1);
    expect(trash()).toEqual([]);
  });
});

describe('emptying the trash', () => {
  it('deletes everything in it for good, says how many, and nothing else', async () => {
    const [one, star, alone, kept] = [await add('one'), await add('starred'), await add('deleted alone'), await add('kept')];
    await lib.setFlags(star, { favorite: true });
    await lib.trash([one, star, alone]);
    await lib.remove([alone]);
    expect(lib.get(alone)).toBeUndefined();
    expect(trash().sort()).toEqual([one, star].sort());
    expect(await lib.emptyTrash()).toBe(2);
    expect([history(), trash()]).toEqual([[kept], []]);
    await expect(lib.readBody(one)).rejects.toThrow();
    expect(await lib.emptyTrash()).toBe(0);
  });

  it('leaves a clip alone whose restore, or new copy, is still being saved', async () => {
    const [restored, copied, rest] = [await add('restored'), await add('copied again'), await add('the rest')];
    await lib.trash([restored, copied, rest]);
    await Promise.all([lib.restore([restored]), lib.capture({ type: 'text', text: 'copied again' }), lib.emptyTrash()]);
    lib = open();
    await lib.load();
    expect(lib.list().map((v) => v.preview).sort()).toEqual(['copied again', 'restored']);
    expect(trash()).toEqual([]);
  });
});

describe('backups', () => {
  it('leave the trash out, and bring back a clip that was in one and is in the trash now', async () => {
    const [id, other] = [await add('in the backup'), await add('never in the backup')];
    await lib.trash([other]);
    const { data, count } = await exportBackup(lib, PASSPHRASE);
    expect(count).toBe(1);

    await lib.trash([id]);
    await importBackup(lib, data, PASSPHRASE);
    expect(lib.list().map((v) => v.preview)).toEqual(['in the backup']);
    expect(trash()).toEqual([other]);
    clock += WEEK;
    await lib.removeExpired();
    expect(lib.list().map((v) => v.preview)).toEqual(['in the backup']);
  });
});
