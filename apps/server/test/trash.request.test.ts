/** The trash, tested from the owner's request alone: the same on every device, for 7 days, and nothing restored or just copied is lost. */
import { randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApiClient, type ApiClient } from '@clipply/api-client';
import { createKeyring, generateDeviceKeys, toB64, type Keyring } from '@clipply/crypto';
import { migrate, outboxRepo, type SqlDb } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';
import { createLogger } from '@clipply/logger';
import type { PushOp } from '@clipply/shared-schemas';
import {
  acceptEnrollment, approveDevice, ClipLibrary, createAccountVault, deletesAt, refreshKeyring, SyncEngine, type BlobUploader, type DeviceIdentity,
} from '@clipply/sync-engine';

import { runGc } from '../src/modules/maintenance/gc';
import { signParams } from '../src/modules/storage/cloudinary';
import { credentialsFor, startHarness, type Harness } from './helpers';

const DAY = 86_400_000;
const WEEK = 7 * DAY;
/** Far ahead of the real clock: MongoDB's own TTL cleanup runs on real time and must not remove documents mid-test. */
const START = Date.UTC(2100, 0, 1, 12);
const log = createLogger('trash-test', { sink: () => {} });

interface Sim {
  me: DeviceIdentity;
  pub: { boxPublicKey: string; signPublicKey: string };
  token: string;
  api: ApiClient;
  db: SqlDb;
  ring: Keyring;
  lib: ClipLibrary;
  engine: SyncEngine;
}

let h: Harness;
let server: Server;
let baseUrl: string;
/** The clock of the devices; every look at it is a moment later, so no two things happen at once. */
let time = START;
const now = (): number => ++time;

/** Stands in for Cloudinary, as in sync.test.ts. */
const cloud = new Map<string, Uint8Array>();
const uploadBlob: BlobUploader = async (_url, fields, ciphertext) => {
  cloud.set(fields.public_id!, ciphertext.slice());
  return { public_id: fields.public_id!, version: 1, bytes: ciphertext.length, signature: signParams({ public_id: fields.public_id!, version: 1 }, 'cloud-secret') };
};
const downloadBlob = async (url: string): Promise<Uint8Array> => {
  const blob = cloud.get(new URL(url).searchParams.get('public_id')!);
  if (!blob) throw new Error('404');
  return blob;
};

/** A device is "offline" here simply by not syncing. */
async function device(name: string): Promise<Sim> {
  const keys = generateDeviceKeys();
  const me = { deviceId: randomUUID(), keys };
  const pub = { boxPublicKey: toB64(keys.box.publicKey), signPublicKey: toB64(keys.sign.publicKey) };
  const sim = { me, pub, token: '', ring: createKeyring() } as Sim;
  sim.api = createApiClient({ baseUrl, getAccessToken: async () => sim.token || null, fetch });
  sim.token = (await sim.api.signInWithPassword({
    ...(await credentialsFor(h, name)),
    device: { id: me.deviceId, name: `sim-${name}`, platform: 'ubuntu', appVersion: '0.1.0', keys: pub },
  })).accessToken;
  await openApp(sim);
  return sim;
}

/** The app with nothing on the device yet; the first sync brings what the account has. */
async function openApp(sim: Sim): Promise<void> {
  sim.db = openTestDb();
  await migrate(sim.db);
  sim.lib = new ClipLibrary({ db: sim.db, keyring: () => sim.ring, deviceId: sim.me.deviceId, now, fetchBlob: (id, chunk) => sim.engine.fetchBlob(id, chunk) });
  sim.engine = new SyncEngine({
    db: sim.db, api: sim.api, library: sim.lib, uploadBlob, downloadBlob, log, now,
    onKeyringStale: async () => void (sim.ring = (await refreshKeyring(sim.api, sim.me, sim.ring)).ring),
  });
}

/** One person's laptop and phone. Every test uses its own clips. */
let a: Sim;
let b: Sim;

beforeAll(async () => {
  h = await startHarness();
  h.clock.now = START;
  server = createServer(h.app).listen(0);
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  a = await device('owner');
  a.ring = (await createAccountVault(a.api, a.me, a.ring)).ring;
  b = await device('owner');
  await a.api.claimDevice(b.me.deviceId);
  a.ring = await approveDevice(a.api, a.me, a.ring, { id: b.me.deviceId, keys: b.pub });
  b.ring = await acceptEnrollment(b.api, b.me, { id: a.me.deviceId, keys: a.pub });
});
beforeEach(async () => {
  // Moves the rate-limit window on, and stays within the 15 minutes a token lives.
  h.clock.now += 30_000;
  // One failed test must not leave a device that fails all the others.
  await Promise.all([a, b].map(openApp));
});
afterAll(async () => {
  server?.close();
  await h?.close();
});

/** Syncs in this order until both have seen everything the other did. */
async function settle(first: Sim = a, second: Sim = b): Promise<void> {
  for (const s of [first, second, first, second]) expect((await s.engine.sync()).failed).toBe(0);
}

function where(s: Sim, id: string): string {
  const live = s.lib.list().some((v) => v.id === id);
  const trashed = s.lib.list({ trashed: true }).some((v) => v.id === id);
  return live && trashed ? 'both' : live ? 'history' : trashed ? 'trash' : 'gone';
}
const everywhere = async (id: string) => ({
  a: where(a, id), b: where(b, id),
  server: (await h.store.c.items.findOne({ itemId: id }))?.item ? 'stored' : 'deleted',
  waiting: (await outboxRepo(a.db).pendingCount()) + (await outboxRepo(b.db).pendingCount()),
});
const IN_HISTORY = { a: 'history', b: 'history', server: 'stored', waiting: 0 };
const IN_TRASH = { a: 'trash', b: 'trash', server: 'stored', waiting: 0 };
const GONE = { a: 'gone', b: 'gone', server: 'deleted', waiting: 0 };

const text = async (s: Sim, value: string): Promise<string> => (await s.lib.capture({ type: 'text', text: value }))!.id;
/** Too large to travel inside the item: its contents are only in blob storage and on the device that made it. */
const contents = (n: number): Uint8Array => Uint8Array.from({ length: 60_000 }, (_, i) => (i * 7 + n) % 251);
const file = async (s: Sim, n: number): Promise<string> =>
  (await s.lib.capture({ type: 'file', mime: 'application/pdf', name: `${n}.pdf`, data: contents(n) }))!.id;
const trashedAt = (s: Sim, id: string): number => s.lib.get(id)!.meta.trashedAt!;

describe('the trash is the same on all devices', () => {
  it('takes clips to the trash everywhere, and brings one back whole, on top, when another device restores it', async () => {
    const doc = await file(a, 1);
    const note = await text(a, 'trash me too');
    const newer = await text(a, 'copied later');
    await settle();
    await a.lib.trash([doc, note]);
    await settle();
    for (const id of [doc, note]) {
      expect(await everywhere(id)).toEqual(IN_TRASH);
      expect(deletesAt(a.lib.get(id)!.meta)).toBe(trashedAt(a, id) + WEEK);
      expect(deletesAt(b.lib.get(id)!.meta)).toBe(trashedAt(a, id) + WEEK);
    }
    // The daily cleanup of the server must not take the contents of a clip in the trash.
    await runGc(h.store, async (key) => cloud.delete(key), h.clock.now + WEEK - 1, log);

    await b.lib.restore([doc]);
    await settle(b, a);
    expect(await everywhere(doc)).toEqual(IN_HISTORY);
    expect(await everywhere(note)).toEqual(IN_TRASH);
    for (const s of [a, b]) {
      expect(s.lib.list()[0]!.id).toBe(doc);
      expect(where(s, newer)).toBe('history');
      expect(Buffer.compare(await s.lib.readBody(doc), contents(1))).toBe(0);
    }
  });

  it('also when the clip was deleted before it was ever synced', async () => {
    const id = await text(a, 'deleted before the first sync');
    await a.lib.trash([id]);
    await settle();
    expect(await everywhere(id)).toEqual(IN_TRASH);
  });

  it('deletes one for good, or all of the trash, on every device and on the server', async () => {
    const [one, mine] = [await text(a, 'only this one'), await text(a, 'deleted on A')];
    const [theirs, kept] = [await file(b, 2), await text(b, 'never deleted')];
    await a.lib.trash([one, mine]);
    await b.lib.trash([theirs]);
    await settle();
    await a.lib.remove([one]);
    await settle();
    expect(await everywhere(one)).toEqual(GONE);
    expect(await everywhere(mine)).toEqual(IN_TRASH);

    const inTrash = b.lib.list({ trashed: true }).length;
    expect(await b.lib.emptyTrash()).toBe(inTrash);
    await settle(b, a);
    for (const id of [mine, theirs]) expect(await everywhere(id)).toEqual(GONE);
    expect(a.lib.list({ trashed: true })).toEqual([]);
    expect(await everywhere(kept)).toEqual(IN_HISTORY);
  });

  it('deletes a clip for good after 7 days, not before, when only one device or both notice', async () => {
    const id = await text(a, 'seven days');
    await a.lib.trash([id]);
    await settle();
    const due = trashedAt(a, id) + WEEK;
    time = due - 1_000;
    for (const s of [a, b]) await s.lib.removeExpired();
    await settle();
    expect(await everywhere(id)).toEqual(IN_TRASH);

    const both = await text(a, 'both notice');
    await a.lib.trash([both]);
    await settle();
    time = due;
    await b.lib.removeExpired();
    await settle(b, a);
    expect(await everywhere(id)).toEqual(GONE);

    time = trashedAt(a, both) + WEEK;
    for (const s of [a, b]) await s.lib.removeExpired();
    await settle();
    expect(await everywhere(both)).toEqual(GONE);
  });
});

/** The ways a clip in the trash is deleted for good on a device. */
const forGood: Array<[string, (s: Sim, id: string) => Promise<unknown>]> = [
  ['its 7 days ran out there', async (s, id) => {
    time = trashedAt(s, id) + WEEK;
    return s.lib.removeExpired();
  }],
  ['the trash was emptied there', (s) => s.lib.emptyTrash()],
  ['it was deleted for good there', (s, id) => s.lib.remove([id])],
];

describe('a device that was offline', () => {
  it.each(forGood)('does not destroy a clip restored elsewhere meanwhile: %s', async (way, deleteForGood) => {
    const n = 10 + forGood.findIndex(([w]) => w === way);
    const id = await file(a, n);
    await a.lib.trash([id]);
    await settle();
    await b.lib.restore([id]);
    await b.engine.sync();
    await deleteForGood(a, id);
    await settle();
    expect(await everywhere(id)).toEqual(IN_HISTORY);
    // Its contents too, on the device that had already thrown them away.
    for (const s of [a, b]) expect(Buffer.compare(await s.lib.readBody(id), contents(n))).toBe(0);
  });

  it.each(forGood)('deletes a clip that changed elsewhere but is still in the trash: %s', async (way, deleteForGood) => {
    const id = await text(a, `still in the trash, ${way}`);
    await a.lib.trash([id]);
    await settle();
    await b.lib.setFlags(id, { title: 'renamed' });
    await b.engine.sync();
    await deleteForGood(a, id);
    await settle();
    expect(await everywhere(id)).toEqual(GONE);
  });

  it('deletes a clip that has reached its own deletion time, although it was renamed elsewhere', async () => {
    const id = await text(a, 'code 118 204');
    const expiresAt = time + DAY;
    await a.lib.setFlags(id, { expiresAt });
    await settle();
    await b.lib.setFlags(id, { title: 'renamed' });
    await b.engine.sync();
    time = expiresAt;
    await a.lib.removeExpired();
    await settle();
    expect(await everywhere(id)).toEqual(GONE);
  });
});

describe('the same clip on two devices at once', () => {
  const orders = [['the deleting device', true], ['the other device', false]] as const;
  const settleFrom = (deleterFirst: boolean): Promise<void> => (deleterFirst ? settle(a, b) : settle(b, a));
  /** After its old trash time is over, too: nothing left behind may take it along later. */
  async function staysInHistory(value: string): Promise<void> {
    const ids = (s: Sim): string[] => s.lib.list({ query: value }).map((v) => v.id);
    for (const later of [0, WEEK]) {
      time += later;
      for (const s of [a, b]) await s.lib.removeExpired();
      await settle();
      expect(ids(a)).toHaveLength(1);
      expect(ids(b)).toEqual(ids(a));
    }
  }

  it.each(orders)('keeps a clip just copied while the same text is in the trash elsewhere (%s syncs first)', async (who, deleterFirst) => {
    const value = `copied here, trashed there: ${who}`;
    await a.lib.trash([await text(a, value)]);
    await text(b, value);
    await settleFrom(deleterFirst);
    await staysInHistory(value);
    const inTrash = (s: Sim): string[] => s.lib.list({ trashed: true, query: value }).map((v) => v.id);
    expect(inTrash(a)).toEqual(inTrash(b));
  });

  it.each(orders)('keeps a clip copied again after another device deleted it (%s syncs first)', async (who, deleterFirst) => {
    const value = `copied again later: ${who}`;
    const id = await text(a, value);
    await settle();
    await a.lib.trash([id]);
    expect(await text(b, value)).toBe(id);
    await settleFrom(deleterFirst);
    expect(await everywhere(id)).toEqual(IN_HISTORY);
    await staysInHistory(value);
  });

  it.each(orders)('leaves a deleted clip in the trash when another device only stars it (%s syncs first)', async (who, deleterFirst) => {
    const id = await text(a, `starred while deleted: ${who}`);
    await settle();
    await a.lib.trash([id]);
    await b.lib.setFlags(id, { favorite: true });
    await settleFrom(deleterFirst);
    expect(await everywhere(id)).toEqual(IN_TRASH);
    expect(deletesAt(b.lib.get(id)!.meta)).toBe(deletesAt(a.lib.get(id)!.meta));
  });
});

describe('deleting on the server', () => {
  const push = async (s: Sim, op: object): Promise<{ status: number; result: Record<string, unknown>; raw: string }> => {
    const res = await fetch(`${baseUrl}/v1/sync/push`, {
      method: 'POST', headers: { authorization: `Bearer ${s.token}`, 'content-type': 'application/json' }, body: JSON.stringify({ ops: [{ opId: randomUUID(), ...op }] }),
    });
    const raw = await res.text();
    return { status: res.status, result: (JSON.parse(raw) as { results?: Array<Record<string, unknown>> }).results?.[0] ?? {}, raw };
  };
  const stored = (id: string) => h.store.c.items.findOne({ itemId: id, deleted: false });
  async function synced(value: string) {
    const id = await text(a, value);
    await a.engine.sync();
    await a.lib.setFlags(id, { title: 'second revision' });
    await a.engine.sync();
    return { id, rev: (await stored(id))!.rev };
  }

  it('refuses a delete made from an older revision and hands back the current one; the right revision, or none, deletes', async () => {
    const { id, rev } = await synced('deleted by revision');
    const old = await push(a, { type: 'delete', itemId: id, baseRev: rev - 1 });
    expect(old.result).toMatchObject({ status: 'conflict', current: { deleted: false, rev, item: { id } } });
    expect((await stored(id))!.rev).toBe(rev);
    for (const baseRev of [-1, 1.5, '1', null]) {
      expect((await push(a, { type: 'delete', itemId: id, baseRev })).status).toBe(400);
      expect(await stored(id)).not.toBeNull();
    }
    expect((await push(a, { type: 'delete', itemId: id, baseRev: rev })).result).toMatchObject({ status: 'applied', rev: rev + 1 });
    expect(await stored(id)).toBeNull();

    // What an app from before the trash sends.
    const other = await synced('deleted by an older app');
    expect((await push(a, { type: 'delete', itemId: other.id })).result).toMatchObject({ status: 'applied' });
    expect(await stored(other.id)).toBeNull();
    await settle();
  });

  it('lets exactly one win when a restore and a delete for good arrive at the same moment', async () => {
    const { id } = await synced('restored and deleted at once');
    const current = (await a.api.getItem(id)) as Extract<Awaited<ReturnType<ApiClient['getItem']>>, { deleted: false }>;
    const ops: PushOp[] = [
      { type: 'upsert', opId: randomUUID(), baseRev: current.rev, item: current.item },
      { type: 'delete', opId: randomUUID(), itemId: id, baseRev: current.rev },
    ];
    const answers = await Promise.all(ops.map((op) => a.api.push({ ops: [op] })));
    const [restored, deleted] = answers.map((r) => r.results[0]!.status);
    expect([restored, deleted].sort()).toEqual(['applied', 'conflict']);
    expect((await stored(id)) !== null).toBe(restored === 'applied');
    await settle();
  });

  it("never touches or shows another person's clip", async () => {
    const { id, rev } = await synced('not yours');
    const mine = (await stored(id))!;
    const stranger = await device('stranger');
    stranger.ring = (await createAccountVault(stranger.api, stranger.me, stranger.ring)).ring;
    for (const baseRev of [rev, rev - 1, undefined]) {
      const res = await push(stranger, { type: 'delete', itemId: id, ...(baseRev === undefined ? {} : { baseRev }) });
      expect(res.status).toBeLessThan(500);
      expect(res.raw).not.toContain(mine.item!.meta);
      expect(await h.store.c.items.findOne({ _id: mine._id })).toEqual(mine);
    }
  });
});
