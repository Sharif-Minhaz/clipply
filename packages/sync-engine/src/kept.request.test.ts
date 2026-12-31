// @vitest-environment node
/** A pinned (favorite) clip is permanent: nothing automatic removes it or its star. */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createKeyring, initCrypto, toB64, type Keyring } from '@clipply/crypto';
import { migrate, outboxRepo, type SqlDb } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';
import type { ServerItem } from '@clipply/shared-schemas';

import { ClipLibrary } from './library';

const DAY = 86_400_000;
const START = Date.UTC(2026, 0, 1);

interface Device { lib: ClipLibrary; db: SqlDb }
let ring: Keyring;
let clock: number;
let desktop: Device;
let phone: Device;

async function device(deviceId: string): Promise<Device> {
  const db = openTestDb();
  await migrate(db);
  return { db, lib: new ClipLibrary({ db, keyring: () => ring, deviceId, now: () => clock }) };
}
beforeAll(initCrypto);
beforeEach(async () => {
  ring = createKeyring();
  clock = START;
  desktop = await device('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b');
  phone = await device('0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5c');
});

const add = async ({ lib }: Device, text: string): Promise<string> => (await lib.capture({ type: 'text', text }))!.id;
/** Pushes the device's pending change of `id`, and returns what the server now holds. */
async function push({ lib, db }: Device, id: string, rev: number, seq = rev): Promise<ServerItem> {
  const r = (await lib.row(id))!;
  await lib.ackPush(id, (await outboxRepo(db).forItem(id))!.opId, rev, seq);
  return { deleted: false, rev, seq, updatedAt: 1, item: { id, encVersion: 1, keyEpoch: r.keyEpoch, dek: toB64(r.dek), meta: toB64(r.meta), body: toB64(r.body!) } };
}

describe('a pinned clip', () => {
  it.each([{ favorite: true }, { pinned: true }])('outlives the age limit and clearing (%o)', async (flags) => {
    const id = await add(desktop, 'address');
    await desktop.lib.setFlags(id, flags);
    clock += 4000 * DAY;
    expect(await desktop.lib.applyRetention(DAY)).toBe(0);
    expect(await desktop.lib.clear()).toBe(0);
    expect(desktop.lib.get(id)).toBeDefined();
  });

  it.each([{ favorite: true }, { pinned: true }])('outlives a deletion time set before it was pinned (%o)', async (flags) => {
    const id = await add(desktop, 'address');
    await desktop.lib.setFlags(id, { expiresAt: START + DAY });
    await desktop.lib.setFlags(id, flags);
    clock += 2 * DAY;
    expect(await desktop.lib.removeExpired()).toBe(0);
    expect(desktop.lib.get(id)).toBeDefined();
  });

  it('stays pinned when another device copied it again at the same time', async () => {
    const id = await add(desktop, 'address');
    await phone.lib.applyRemote(await push(desktop, id, 1));
    await phone.lib.setFlags(id, { favorite: true });
    const pinned = await push(phone, id, 2);
    clock += 1_000;
    await add(desktop, 'address');
    await desktop.lib.resolveConflict(id, (await outboxRepo(desktop.db).forItem(id))!.opId, pinned);
    expect(desktop.lib.get(id)!.meta.favorite).toBe(true);
  });

  it.each([1, 9])('stays pinned when its duplicate from another device is the one kept (seq %i)', async (seq) => {
    const mine = await add(phone, 'address');
    await phone.lib.setFlags(mine, { favorite: true });
    await push(phone, mine, 1, 5);
    const other = await push(desktop, await add(desktop, 'address'), 1, seq);
    await phone.lib.applyRemote(other);
    expect(phone.lib.list().map((v) => v.meta.favorite)).toEqual([true]);
  });
  it('cannot be given a deletion time until it is unpinned', async () => {
    const id = await add(desktop, 'address');
    await desktop.lib.setFlags(id, { favorite: true });
    await desktop.lib.setFlags(id, { expiresAt: START + DAY });
    expect(desktop.lib.get(id)!.meta).not.toHaveProperty('expiresAt');
    await desktop.lib.setFlags(id, { favorite: false, expiresAt: START + DAY });
    clock += DAY;
    expect(await desktop.lib.removeExpired()).toBe(1);
  });

  it('stays pinned when another device edited its text at the same time, and sends that on', async () => {
    const id = await add(desktop, 'address');
    await phone.lib.applyRemote(await push(desktop, id, 1));
    await phone.lib.editText(id, 'new address');
    const edited = await push(phone, id, 2);
    await desktop.lib.setFlags(id, { favorite: true });
    expect(await desktop.lib.resolveConflict(id, (await outboxRepo(desktop.db).forItem(id))!.opId, edited)).toBe('forked');
    expect(desktop.lib.get(id)).toMatchObject({ preview: 'new address', meta: { favorite: true } });
    expect(await outboxRepo(desktop.db).forItem(id)).toMatchObject({ type: 'upsert' });
  });
  it('is not deleted as the duplicate of a clip whose own deletion comes later in the same page', async () => {
    const id = await add(desktop, 'address');
    await push(desktop, id, 1);
    const other = await add(phone, 'address');
    await push(phone, other, 1, 5);
    // The desktop kept its clip, moved the star to it, and deleted the phone's.
    await desktop.lib.setFlags(id, { favorite: true });
    const kept = await push(desktop, id, 2, 6);
    await phone.lib.applyRemotePage([kept, { deleted: true, id: other, rev: 2, seq: 7, updatedAt: 1 }]);
    expect(phone.lib.list()).toMatchObject([{ id, meta: { favorite: true } }]);
    expect(await outboxRepo(phone.db).forItem(id)).toBeNull();
  });
});
