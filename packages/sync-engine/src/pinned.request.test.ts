// @vitest-environment node
/** "A pinned clip shouldn't auto clear, it will be permanent": tested from the owner's request alone. */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createKeyring, fromUtf8, generateDek, initCrypto, sealMeta, sealPart, toB64, utf8, wrapDek, type Keyring } from '@clipply/crypto';
import { migrate, outboxRepo, type SqlDb } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';
import type { EncryptedItem, ItemMeta, PushOp, PushResult, ServerItem } from '@clipply/shared-schemas';

import { exportBackup, importBackup } from './backup';
import { uuidv7 } from './content';
import { deletesAt, type ClipFlags } from './flags';
import { ClipLibrary } from './library';
import { SyncEngine, type SyncApi, type SyncDeps } from './sync';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
const YEARS = 3_650 * DAY;
const START = Date.UTC(2026, 0, 1);

/** What "pinned" can look like in a stored clip. */
const PINNED: Array<[string, Partial<ItemMeta>]> = [['a star', { favorite: true }], ['the older pinned flag', { pinned: true }], ['a snippet', { favorite: true, snippet: true }]];

let ring: Keyring;
/** Stands still unless a test moves it, so the edges of time are exact. */
let clock: number;
let server: FakeServer;
let a: Device;
let b: Device;

/** The API's rules for revisions (apps/server/src/modules/sync/service.ts), in memory. */
class FakeServer {
  seq = 0;
  readonly items = new Map<string, ServerItem>();

  private put(id: string, item: EncryptedItem | null): ServerItem {
    const base = { rev: (this.items.get(id)?.rev ?? 0) + 1, seq: ++this.seq, updatedAt: clock };
    const next: ServerItem = item ? { ...base, deleted: false, item } : { ...base, deleted: true, id };
    this.items.set(id, next);
    return next;
  }

  /** Writes a clip exactly as given, as an app from before the request could. */
  write(text: string, flags: Partial<ItemMeta> = {}, id = uuidv7(clock)): string {
    const dek = generateDek();
    const contentHash = a.lib.hashOf({ type: 'text', text })!;
    const meta: ItemMeta = { kind: 'text', mime: 'text/plain', createdAt: clock, originDeviceId: uuidv7(1), size: text.length, contentHash, favorite: false, pinned: false, ...flags };
    const wrapped = wrapDek(ring, id, dek);
    this.put(id, { id, encVersion: 1, keyEpoch: wrapped.keyEpoch, dek: toB64(wrapped.dek), meta: toB64(sealMeta(dek, id, meta)), body: toB64(sealPart(dek, id, 'body', utf8(text))) });
    return id;
  }

  live(): string[] {
    return [...this.items].filter(([, i]) => !i.deleted).map(([id]) => id);
  }

  private apply(op: PushOp): PushResult {
    const id = op.type === 'upsert' ? op.item.id : op.itemId;
    const current = this.items.get(id);
    if (op.type === 'delete' && current?.deleted) return { opId: op.opId, status: 'applied', rev: current.rev, seq: current.seq };
    if (current && (current.deleted || (op.baseRev !== undefined && current.rev !== op.baseRev))) return { opId: op.opId, status: 'conflict', current };
    const { rev, seq } = this.put(id, op.type === 'upsert' ? op.item : null);
    return { opId: op.opId, status: 'applied', rev, seq };
  }

  readonly api = {
    syncHead: async () => ({ seq: this.seq, features: [] }),
    push: async ({ ops }: { ops: PushOp[] }) => ({ results: ops.map((op) => this.apply(op)) }),
    pull: async (cursor: number) => ({ changes: [...this.items.values()].filter((i) => i.seq > cursor).sort((x, y) => x.seq - y.seq), cursor: this.seq, hasMore: false }),
  } as unknown as SyncApi;
}

class Device {
  lib!: ClipLibrary;
  private engine!: SyncEngine;
  private constructor(readonly db: SqlDb, private readonly id: string) {}

  static async create(): Promise<Device> {
    const db = openTestDb();
    await migrate(db);
    const device = new Device(db, uuidv7(clock));
    await device.reopen();
    return device;
  }

  /** Starts the app (again) on what is stored. */
  async reopen(): Promise<void> {
    this.lib = new ClipLibrary({ db: this.db, keyring: () => ring, deviceId: this.id, now: () => clock });
    await this.lib.load();
    const none = async (): Promise<never> => Promise.reject(new Error('not used here'));
    const log = { debug() {}, info() {}, warn() {}, error() {} } as unknown as SyncDeps['log'];
    this.engine = new SyncEngine({ db: this.db, api: server.api, library: this.lib, uploadBlob: none, downloadBlob: none, onKeyringStale: none, log, now: () => clock, random: () => 0.5 });
  }

  sync = () => this.engine.sync();
  /** The first half of a sync that is cut off: everything arrives, nothing is sent. */
  pullOnly = () => this.lib.applyRemotePage([...server.items.values()].sort((x, y) => x.seq - y.seq));
  pending = () => outboxRepo(this.db).pendingCount();
  ids = (): string[] => this.lib.list().map((v) => v.id);
  stars = (): string[] => this.lib.list({ favorite: true }).map((v) => v.id);
  meta = (id: string): ItemMeta => this.lib.get(id)!.meta;
  add = async (text: string): Promise<string> => (await this.lib.capture({ type: 'text', text }))!.id;
}

/** Syncs in this order until everybody has everything. */
async function settle(...devices: Device[]): Promise<void> {
  for (let round = 0; round < 4; round++) for (const d of devices) await d.sync();
  const { seq } = server;
  for (const d of devices) await d.sync();
  expect(server.seq, 'the devices keep changing the same clip').toBe(seq);
  for (const d of devices) expect(await d.pending()).toBe(0);
}

/** Everything automatic, ten years on, finds nothing to delete among `ids` on any of the devices. */
async function expectPermanent(ids: string[], ...devices: Device[]): Promise<void> {
  clock += YEARS;
  for (const d of devices) {
    expect(d.stars().sort()).toEqual([...ids].sort());
    await d.lib.removeExpired();
    await d.lib.applyRetention(1);
    expect(d.ids().sort()).toEqual([...ids].sort());
    await d.sync();
  }
  expect(server.live().sort()).toEqual([...ids].sort());
}

beforeAll(initCrypto);
beforeEach(async () => {
  ring = createKeyring();
  clock = START;
  server = new FakeServer();
  a = await Device.create();
  b = await Device.create();
});

describe('a clip that is stored with both a pin and a timer', () => {
  it.each(PINNED)('outlives its timer, the age limit and "Clear history" with %s, while others still go', async (_, flags) => {
    const id = server.write('keep me', { ...flags, expiresAt: START + DAY });
    const code = server.write('code 118 204', { expiresAt: START + DAY });
    const old = server.write('old');
    await a.sync();
    clock = START + DAY - 1;
    expect(await a.lib.removeExpired()).toBe(0);
    expect(a.ids().sort()).toEqual([id, code, old].sort());
    clock += 1;
    expect(a.ids().sort()).toEqual([id, old].sort());
    expect(await a.lib.removeExpired()).toBe(1);
    expect(deletesAt(a.meta(id))).toBeUndefined();

    await a.reopen();
    expect(a.ids().sort()).toEqual([id, old].sort());
    expect(await a.lib.applyRetention(DAY)).toBe(0); // exactly the age is not over it
    clock += 1;
    expect(await a.lib.applyRetention(DAY)).toBe(1);
    expect(await a.lib.clear()).toBe(0);
    expect(fromUtf8(await a.lib.readBody(id))).toBe('keep me');
    await expectPermanent([id], a);
  });

  it('stays when it is renamed, copied again, or no longer pinned after the time has passed', async () => {
    const id = server.write('keep me', { favorite: true, expiresAt: START + DAY });
    await a.sync();
    clock = START + 2 * DAY;
    await a.lib.setFlags(id, { title: 'Door' });
    expect(await a.lib.capture({ type: 'text', text: 'keep me' })).toEqual({ id, duplicate: true });
    expect(a.meta(id)).toMatchObject({ favorite: true, title: 'Door' });
    // Pinning cancelled the timer, so taking the star off cannot make the clip vanish on the spot.
    await a.lib.setFlags(id, { favorite: false });
    expect(await a.lib.removeExpired()).toBe(0);
    expect(a.ids()).toEqual([id]);
  });

  it('goes to the trash by hand and for good 7 days later, whatever its timer says, and is permanent again when restored', async () => {
    const past = server.write('past', { favorite: true, expiresAt: START + DAY });
    const soon = server.write('soon', { pinned: true, expiresAt: START + 3 * DAY });
    const back = server.write('back', { favorite: true, expiresAt: START + 3 * DAY });
    await a.sync();
    clock = START + 2 * DAY;
    await a.lib.trash([past, soon, back]);
    clock += WEEK - 1;
    expect(await a.lib.removeExpired()).toBe(0);
    expect(a.lib.list({ trashed: true }).map((v) => v.id).sort()).toEqual([past, soon, back].sort());
    await a.lib.restore([back]);
    clock += 1;
    expect(await a.lib.removeExpired()).toBe(2);
    expect(a.lib.list({ trashed: true })).toEqual([]);
    await expectPermanent([back], a);
  });

  it('is in a backup, and permanent after an import; a clip that deletes itself still is not', async () => {
    const id = server.write('keep me', { favorite: true, expiresAt: START + DAY });
    server.write('code 118 204', { expiresAt: START + DAY });
    await a.sync();
    const { data, count } = await exportBackup(a.lib, 'correct horse battery');
    expect(count).toBe(1);
    clock = START + 2 * DAY;
    expect(await importBackup(b.lib, data, 'correct horse battery')).toEqual({ imported: 1, duplicates: 0, failed: 0 });
    expect(b.lib.list({ favorite: true }).map((v) => v.preview)).toEqual(['keep me']);
    expect(await b.lib.removeExpired()).toBe(0);
    expect(a.ids()).toEqual([id]);
  });
});

describe('pinning a clip', () => {
  it.each<[string, ClipFlags]>([['favorite', { favorite: true }], ['pinned', { pinned: true }], ['snippet', { snippet: true }]])('as %s cancels its timer on every device, and unpinning does not bring it back', async (_, flags) => {
    const id = await a.add('keep me');
    await a.lib.setFlags(id, { expiresAt: START + DAY });
    await settle(a, b);
    expect(b.meta(id).expiresAt).toBe(START + DAY);
    await a.lib.setFlags(id, flags);
    await settle(a, b);
    for (const d of [a, b]) expect(d.meta(id)).not.toHaveProperty('expiresAt');

    await a.lib.setFlags(id, { favorite: false, pinned: false, snippet: false });
    await settle(a, b);
    clock = START + DAY;
    for (const d of [a, b]) expect([await d.lib.removeExpired(), d.stars(), d.ids()]).toEqual([0, [], [id]]);
  });

  it('wins over a timer set with it or after it; without the pin a timer works to the millisecond', async () => {
    const [together, after, unpinned] = [await a.add('one'), await a.add('two'), await a.add('three')];
    await a.lib.setFlags(together, { favorite: true, expiresAt: START + DAY });
    await a.lib.setFlags(after, { favorite: true });
    await a.lib.setFlags(after, { expiresAt: START + DAY });
    await a.lib.setFlags(unpinned, { favorite: true });
    await a.lib.setFlags(unpinned, { favorite: false, expiresAt: START + DAY });
    clock = START + DAY - 1;
    expect(await a.lib.removeExpired()).toBe(0);
    clock += 1;
    expect(await a.lib.removeExpired()).toBe(1);
    expect(a.lib.get(unpinned)).toBeUndefined();
    await expectPermanent([together, after], a);
  });
});

describe('two devices that change the same clip at once', () => {
  const cases: Array<[string, ClipFlags, ClipFlags, ClipFlags]> = [
    // name, before, one device, the other
    ['a star and a name', {}, { favorite: true }, { title: 'Door' }],
    ['a star and a timer', {}, { favorite: true }, { expiresAt: START + DAY, title: 'Door' }],
    ['the older pinned flag and a timer', {}, { pinned: true }, { expiresAt: START + DAY, title: 'Door' }],
    ['a snippet and a timer', {}, { snippet: true }, { expiresAt: START + DAY, title: 'Door' }],
    ['a star taken off and a name', { favorite: true }, { favorite: false }, { title: 'Door' }],
  ];
  it.each(cases.flatMap(([name, before, x, y]) => [[`${name}, in this order`, before, x, y], [`${name}, the other way round`, before, y, x]] as Array<[string, ClipFlags, ClipFlags, ClipFlags]>))('keep the star: %s', async (_, before, first, second) => {
    const id = await a.add('keep me');
    await a.lib.setFlags(id, before);
    await settle(a, b);
    await a.lib.setFlags(id, first);
    await b.lib.setFlags(id, second);
    await settle(a, b);
    for (const d of [a, b]) expect(d.meta(id).title).toBe('Door');
    await expectPermanent([id], a, b);
  });

  it('keep the star an old app stored together with a timer', async () => {
    const id = server.write('keep me');
    await a.sync();
    await a.lib.setFlags(id, { title: 'Door' });
    server.write('keep me', { favorite: true, expiresAt: START + DAY }, id);
    await settle(a, b);
    expect(b.meta(id).title).toBe('Door');
    await expectPermanent([id], a, b);
  });

  it.each([['first', true], ['last', false]] as const)('keep the star when both changed the text, and the device with the star syncs %s', async (_, starFirst) => {
    const id = await a.add('before');
    await settle(a, b);
    await a.lib.setFlags(id, { favorite: true });
    await a.lib.editText(id, 'text of the starred one');
    await b.lib.editText(id, 'text of the other one');
    await settle(...(starFirst ? [a, b] : [b, a]));
    for (const d of [a, b]) {
      expect(d.lib.list().map((v) => v.preview).sort()).toEqual(['text of the other one', 'text of the starred one']);
      expect(d.stars()).toContain(id);
      expect(d.lib.list({ favorite: true }).map((v) => v.preview)).toContain('text of the starred one');
    }
  });

  it.each<[string, Partial<ItemMeta>, (d: Device) => Promise<number>]>([
    ['timer', { favorite: true }, (d) => d.lib.removeExpired()],
    ['timer, starred by an old app', { favorite: true, expiresAt: START + DAY }, (d) => d.lib.removeExpired()],
    ['age', { favorite: true }, (d) => d.lib.applyRetention(DAY)],
  ])('bring a clip back that one device deleted by %s before it knew of the star', async (how, starred, clean) => {
    const id = server.write('keep me', how === 'age' ? {} : { expiresAt: START + DAY });
    await settle(a, b);
    server.write('keep me', starred, id);
    clock = START + 2 * DAY;
    expect(await clean(a)).toBe(1);
    await settle(a, b);
    await expectPermanent([id], a, b);
  });
});

describe('the same content copied on several devices', () => {
  const star = { favorite: true };
  const timer = { expiresAt: START + DAY };
  it.each<[string, Array<Partial<ItemMeta>>]>([
    ['the second is starred', [{}, star]],
    ['the first is starred', [star, {}]],
    ['the second has the older pinned flag', [{}, { pinned: true }]],
    ['the second is a snippet', [{}, { ...star, snippet: true }]],
    ['the last of three is starred', [{}, {}, star]],
    ['the middle one of three is starred', [{}, star, {}]],
    ['the one that stays has a timer', [timer, star, {}]],
    ['all have a timer', [timer, { ...star, ...timer }, timer]],
  ])('leaves one clip with the star, on every device: %s', async (_, copies) => {
    const [first, ...others] = copies.map((flags, i) => server.write('same', { title: `copy ${i}`, ...flags }));
    const other = server.write('something else');
    await a.sync();
    expect(a.ids().sort()).toEqual([first!, other].sort());
    expect(a.stars()).toEqual([first]);
    expect(a.meta(first!).title).toBe('copy 0');
    expect(others.map((id) => a.lib.get(id))).toEqual(others.map(() => undefined));

    await settle(a, b);
    expect(b.stars()).toEqual([first]);
    clock += 1;
    await expectPermanent([first!], a, b);
  });

  it('does the same when their time was up before they met', async () => {
    const first = server.write('same', timer);
    server.write('same', { ...star, ...timer });
    clock = START + 2 * DAY;
    await a.sync();
    await settle(a, b);
    await expectPermanent([first], a, b);
  });

  it('gives no star, and changes nothing, when none had one', async () => {
    const first = server.write('same', { title: 'copy 0', ...timer });
    server.write('same');
    await settle(a, b);
    for (const d of [a, b]) {
      expect(d.stars()).toEqual([]);
      expect(d.meta(first)).toMatchObject({ title: 'copy 0', ...timer });
    }
    expect(server.items.get(first)!.rev).toBe(1);
    clock = START + DAY;
    expect(await a.lib.removeExpired()).toBe(1);
  });

  it.each([
    ['the starred one syncs first', true, false],
    ['the starred one syncs last', false, false],
    ['the starred one syncs first, the other has a timer', true, true],
    ['the starred one syncs last, the other has a timer', false, true],
  ])('works between two devices: %s', async (_, starFirst, timed) => {
    await a.lib.setFlags(await a.add('same'), star);
    const plain = await b.add('same');
    if (timed) await b.lib.setFlags(plain, timer);
    await settle(...(starFirst ? [a, b] : [b, a]));
    expect(a.ids()).toHaveLength(1);
    await expectPermanent(a.ids(), a, b);
  });

  it('takes a star over that comes later to a copy this device already kept', async () => {
    const first = server.write('same');
    await a.sync();
    await a.lib.setFlags(first, { title: 'Door', ...timer }); // not synced yet
    server.write('same', star);
    await a.pullOnly();
    await settle(a, b);
    for (const d of [a, b]) expect(d.meta(first).title).toBe('Door');
    await expectPermanent([first], a, b);
  });

  it.each([['the newer copy', {}, star], ['the older copy', star, {}]])('never deletes both, when one device knew the older copy before it was renamed and the other did not: star on %s', async (_, older, newer) => {
    const first = server.write('same', older);
    await a.sync();
    server.write('same', newer);
    server.write('same', { ...older, title: 'Door' }, first); // now the last change of the two
    await a.pullOnly();
    await b.pullOnly();
    await settle(a, b);
    expect(server.live()).toHaveLength(1);
    await expectPermanent(server.live(), a, b);
  });

  it('does not lose a star given to the other copy while it was being cleaned up', async () => {
    server.write('same');
    const second = server.write('same');
    await a.pullOnly(); // cleaned up here, but not sent yet
    expect(a.ids()).toHaveLength(1);
    server.write('same', star, second);
    await settle(a, b);
    clock += 1;
    for (const d of [a, b]) {
      await d.lib.applyRetention(1);
      expect(d.lib.list({ favorite: true }).map((v) => v.preview)).toContain('same');
    }
  });
});
