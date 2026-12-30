/** The secret share link, tested from the owner's request alone: works once, gone after 24 hours, unreadable for the server. */
import { createHash, randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createKeyring, fromUtf8, generateDeviceKeys, unpad, type Keyring } from '@clipply/crypto';
import { migrate } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';
import { createLogger } from '@clipply/logger';
import { MAX_SHARE_BYTES } from '@clipply/shared-schemas';
import { AccountController, ClipLibrary, type AccountDeps, type StoredSession } from '@clipply/sync-engine';

import { createApp } from '../src/app';
import { bearer, config, credentialsFor, signIn, startHarness, type Harness, type TestDevice } from './helpers';

const DAY = 86_400_000;
/** Far ahead of the real clock: MongoDB's own TTL cleanup runs on real time and must not remove documents mid-test. */
const START = Date.UTC(2100, 0, 1, 12);

let h: Harness;
let server: Server;
let origin: string;
/** Everything that reached the server over the network, from the app and from the page: address, headers and body. */
const received: string[] = [];
let sender: TestDevice;

beforeAll(async () => {
  h = await startHarness();
  h.clock.now = START;
  server = createServer((req, res) => {
    const at = received.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} `) - 1;
    req.on('data', (part: Buffer) => void (received[at] += part.toString('utf8')));
    h.app(req, res);
  }).listen(0);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sender = await signIn(h, 'sender');
});
afterEach(() => void (h.clock.now = START));
afterAll(async () => {
  server?.close();
  await h?.close();
});

type App = Harness['app'];
/** A new address per call, so the limit on opens per IP only counts where a test wants it. */
let lastIp = 0;
const newIp = () => `198.51.${Math.floor(++lastIp / 250)}.${(lastIp % 250) + 1}`;
const newBox = () => randomBytes(300).toString('base64url');

const post = (d: TestDevice, body: unknown, app: App = h.app) => request(app).post('/v1/share').set(...bearer(d)).send(body as object);
const open = (id: unknown, ip = newIp(), app: App = h.app) => request(app).post('/v1/share/open').set('x-real-ip', ip).send({ id });
const stored = () => h.store.c.shares.countDocuments({});
async function newShare(box = newBox(), app: App = h.app): Promise<{ id: string; expiresAt: number; box: string }> {
  const res = await post(sender, { box }, app);
  if (res.status >= 300) throw new Error(`no link: ${res.status} ${JSON.stringify(res.body)}`);
  return { ...res.body, box };
}
const unknownId = () => randomBytes(16).toString('base64url');

describe('the link works once', () => {
  it('hands the text out exactly once when 20 people open it at the same moment, on either kind of hosting', async () => {
    const selfHosted = createApp({ config: { ...config, STORAGE: 'disk' }, store: h.store, log: createLogger('disk', { sink: () => {} }), now: () => h.clock.now });
    const before = await stored();
    for (const madeOn of [h.app, selfHosted]) {
      const { id, box } = await newShare(undefined, madeOn);
      const answers = await Promise.all(Array.from({ length: 20 }, (_, i) => open(id, newIp(), i % 2 ? h.app : selfHosted)));
      expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(19).fill(404)]);
      expect(answers.find((a) => a.status === 200)!.body).toEqual({ box });
      expect(await stored()).toBe(before); // gone, not just marked as used
    }
  });

  it('uses nothing up by loading the page or by any request other than the open itself', async () => {
    const { id, box } = await newShare();
    for (const path of ['/v1/share', `/v1/share?id=${id}`, `/v1/share/open?id=${id}`, `/v1/share/${id}`]) {
      await request(h.app).get(path);
      await request(h.app).head(path);
    }
    expect((await open(id)).body).toEqual({ box });
  });
});

describe('the link is gone after 24 hours', () => {
  it('opens one millisecond before, and not at 24 hours or later', async () => {
    const [before, exactly, after] = [await newShare(), await newShare(), await newShare()];
    expect(before.expiresAt).toBe(START + DAY);
    h.clock.now = START + DAY - 1;
    expect((await open(before.id)).body).toEqual({ box: before.box });
    h.clock.now = START + DAY;
    expect((await open(exactly.id)).status).toBe(404);
    h.clock.now = START + DAY + 1;
    expect((await open(after.id)).status).toBe(404);
  });

  it('lets the database delete what nobody opened, at the end of the 24 hours', async () => {
    await newShare();
    const ttl = (await h.store.c.shares.indexes()).find((i) => i.expireAfterSeconds !== undefined);
    expect(ttl).toBeDefined();
    const [field] = Object.keys(ttl!.key);
    const [doc] = await h.store.c.shares.find({}).sort({ $natural: -1 }).limit(1).toArray();
    const from = (doc as unknown as Record<string, unknown>)[field!];
    expect(from).toBeInstanceOf(Date); // MongoDB never expires a number
    expect((from as Date).getTime() + ttl!.expireAfterSeconds! * 1000).toBe(START + DAY);
  });

  it('answers the same for a used, an expired and an unknown link', async () => {
    const used = await newShare();
    const expired = await newShare();
    await open(used.id);
    const answers = [await open(used.id), await open(unknownId())];
    h.clock.now = START + DAY;
    answers.push(await open(expired.id));
    expect(new Set(answers.map((a) => `${a.status} ${a.text}`)).size).toBe(1);
    expect(answers[0]!.status).toBe(404);
  });
});

describe('who may make a link, and how many', () => {
  it('refuses everyone but a connected device, and stores nothing for them', async () => {
    const waiting = await signIn(h, 'sender');
    const removed = await signIn(h, 'sender');
    await request(h.app).post(`/v1/devices/${removed.id}/revoke`).set(...bearer(sender));
    const before = await stored();
    expect((await request(h.app).post('/v1/share').send({ box: newBox() })).status).toBe(401);
    expect((await post({ ...sender, token: `${sender.token}x` }, { box: newBox() })).status).toBe(401);
    expect((await post(waiting, { box: newBox() })).status).toBe(403);
    expect((await post(removed, { box: newBox() })).status).toBe(403);
    h.clock.now += 16 * 60_000; // the access token ran out
    expect((await post(sender, { box: newBox() })).status).toBe(401);
    expect(await stored()).toBe(before);
  });

  it('allows an account 50 links a day, also when all are asked for at once, and again the next day', async () => {
    const busy = await signIn(h, 'busy');
    const before = await stored();
    const answers = await Promise.all(Array.from({ length: 60 }, () => post(busy, { box: newBox() })));
    expect(answers.filter((a) => a.status < 300)).toHaveLength(50);
    expect(answers.filter((a) => a.status === 429)).toHaveLength(10);
    expect(await stored()).toBe(before + 50);
    await newShare(); // another account is not held up

    h.clock.now += DAY;
    const { body } = await request(h.app).post('/v1/auth/refresh').send({ refreshToken: busy.refresh });
    expect((await post({ ...busy, token: body.accessToken }, { box: newBox() })).status).toBeLessThan(300);
  });

  it('stops an address after 30 opens a minute without using up the link it asked for', async () => {
    const { id, box } = await newShare();
    const ip = newIp();
    const tries = await Promise.all(Array.from({ length: 30 }, () => open(unknownId(), ip)));
    expect(tries.every((t) => t.status === 404)).toBe(true);
    expect((await open(id, ip)).status).toBe(429);
    h.clock.now += 60_000;
    expect((await open(id, ip)).body).toEqual({ box });
  });
});

describe('bad input', () => {
  it('refuses broken ids and leaves every link as it was', async () => {
    const { id, box } = await newShare();
    const before = await stored();
    const bad = [undefined, null, '', 22, true, [id], { $ne: null }, { $gt: '' }, id.slice(1), `${id}A`, `${id}\n`, `${id.slice(1)}\0`, '../'.repeat(8).slice(0, 22), '__proto__'];
    for (const value of bad) expect((await open(value)).status, JSON.stringify(value)).toBe(400);
    for (const raw of ['{bad', '[]', 'null', '']) {
      const res = await request(h.app).post('/v1/share/open').set('x-real-ip', newIp()).set('content-type', 'application/json').send(raw);
      expect(res.status, raw).toBe(400);
    }
    expect(await stored()).toBe(before);
    expect((await open(id)).body).toEqual({ box });
  });

  it('refuses broken and oversized content, and stores nothing for it', async () => {
    const before = await stored();
    const bad = [undefined, null, '', 7, ['AAAA'], { $ne: null }, 'not base64!', 'AA+/', 'AAA=', 'A'.repeat(MAX_SHARE_BYTES * 2)];
    for (const box of bad) expect((await post(sender, { box })).status, JSON.stringify(box)?.slice(0, 40)).toBe(400);
    expect(await stored()).toBe(before);
  });

  it('does not let the sender choose the id, the lifetime or the owner', async () => {
    const wanted = unknownId();
    const res = await post(sender, { box: newBox(), id: wanted, _id: wanted, expiresAt: START + 365 * DAY, userId: 'someone' });
    if (res.status < 300) {
      expect(res.body.id).not.toBe(wanted);
      expect(res.body.expiresAt).toBe(START + DAY);
      h.clock.now = START + DAY;
      expect((await open(res.body.id)).status).toBe(404);
    }
    expect((await open(wanted)).status).toBe(404);
  });
});

// ── the real app and the real page ─────────────────────────────────────────────────────────

/** The app of one device: what the desktop and Android apps both run. */
async function startApp(name: string) {
  const db = openTestDb();
  await migrate(db);
  let ring: Keyring = createKeyring();
  let session: StoredSession | null = null;
  const identity = { deviceId: randomUUID(), keys: generateDeviceKeys() };
  const library = new ClipLibrary({ db, keyring: () => ring, deviceId: identity.deviceId, now: () => h.clock.now, fetchBlob: async () => { throw new Error('no blobs here'); } });
  const deps: AccountDeps = {
    baseUrl: origin, db, library, identity, now: () => h.clock.now, newIdentity: async () => identity,
    device: { name, platform: 'ubuntu', appVersion: '0.1.0' },
    getKeyring: () => ring, setKeyring: async (r) => void (ring = r),
    loadSession: async () => session, saveSession: async (s) => void (session = s),
    uploadBlob: async () => { throw new Error('no blobs here'); }, downloadBlob: async () => new Uint8Array(),
    log: createLogger('app', { sink: (r) => h.logs.push(r), level: 'debug' }),
  };
  const account = new AccountController(deps);
  const clip = async (input: Parameters<ClipLibrary['capture']>[0]) => (await library.capture(input))!.id;
  return { account, clip, signIn: async () => account.signIn(await credentialsFor(h, name)) };
}

const partsOf = (url: string) => {
  const [, address, id, key] = /^(.*)#([\w-]{22})\.([\w-]{43})$/.exec(url) ?? [];
  expect(address, 'server address before the #').toBe(`${origin}/v1/share`);
  return { id: id!, key: key! };
};

/** What the holder of the whole link can read. */
async function readLink(url: string): Promise<string> {
  const { id, key } = partsOf(url);
  const res = await open(id);
  expect(res.status).toBe(200);
  const box = Buffer.from(res.body.box, 'base64url');
  const aes = await webcrypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), 'AES-GCM', false, ['decrypt']);
  const plain = await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: Buffer.from('clipply/v1/share') }, aes, box.subarray(12));
  return fromUtf8(unpad(new Uint8Array(plain)));
}

/** jsdom comes with packages/ui and has no types here; only what the page test touches. */
interface Page {
  document: any; // eslint-disable-line @typescript-eslint/no-explicit-any
  copied: string[];
  button(label: RegExp): { click(): void };
  /** The element that shows exactly this text to the reader. */
  showing(text: string): any; // eslint-disable-line @typescript-eslint/no-explicit-any
  close(): void;
}

/** Opens a link as a browser does, with the browser features jsdom lacks. */
async function browse(url: string): Promise<Page> {
  const { JSDOM } = await import('jsdom' as string);
  const copied: string[] = [];
  const html = await (await fetch(url)).text();
  const { window } = new JSDOM(html, {
    url, runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true,
    beforeParse(w: Record<string, unknown> & { navigator: object }) {
      const define = (on: object, name: string, value: unknown) => Object.defineProperty(on, name, { value, configurable: true });
      define(w, 'crypto', webcrypto);
      define(w, 'isSecureContext', true);
      define(w, 'fetch', (input: string | URL, init?: RequestInit) => fetch(new URL(String(input), url), init));
      // Node's fetch and WebCrypto refuse jsdom's own versions of these.
      define(w, 'AbortSignal', AbortSignal);
      define(w, 'Uint8Array', Uint8Array);
      define(w, 'TextEncoder', TextEncoder);
      define(w, 'TextDecoder', TextDecoder);
      define(w.navigator, 'clipboard', { writeText: async (t: string) => void copied.push(t) });
    },
  });
  const { document } = window;
  return {
    document, copied,
    button: (label) => {
      const found = [...document.querySelectorAll('button')].find((b) => label.test(b.textContent));
      if (!found) throw new Error(`no button ${label}`);
      return found;
    },
    showing: (text) => [...document.body.querySelectorAll('*')].reverse().find((e) => e.localName !== 'script' && !e.closest('[hidden]') && (e.value ?? e.textContent) === text),
    close: () => window.close(),
  };
}

const asked = (path: string) => received.filter((r) => r.startsWith(`POST ${path} `)).length;
const opens = () => asked('/v1/share/open');

describe('from the app to a browser', () => {
  let app: Awaited<ReturnType<typeof startApp>>;
  beforeAll(async () => {
    app = await startApp('owner');
    await app.signIn();
  });

  it('shows the text only after "Show text", lets the reader copy it, and is gone for the next reader', async () => {
    const text = 'Two  spaces,\n\ttab and ünï 🔑\n<img src=x onerror="document.title=\'hacked\'">\n</script><b>end</b>';
    const { url } = await app.account.shareClip(await app.clip({ type: 'text', text }));
    const before = opens();

    const first = await browse(url);
    const second = await browse(url); // loaded while the link still works, used after it is gone
    expect(first.showing(text)).toBeUndefined();
    expect(opens()).toBe(before);

    const show = first.button(/show text/i);
    show.click();
    show.click(); // a double click must not answer "gone" over the text it just fetched
    const shown = await vi.waitFor(() => first.showing(text) ?? Promise.reject(new Error('the text is not shown')), { interval: 10 });
    expect(opens()).toBe(before + 1);
    if (shown.localName !== 'textarea') expect(first.document.defaultView.getComputedStyle(shown).whiteSpace).toMatch(/^pre/); // line breaks stay visible
    expect(first.document.querySelector('img[src="x"]')).toBeNull();
    first.button(/copy/i).click();
    await vi.waitFor(() => expect(first.copied).toEqual([text]), { interval: 10 });

    second.button(/show text/i).click();
    await vi.waitFor(() => expect(opens()).toBe(before + 2), { interval: 10 });
    await vi.waitFor(() => {
      const visible = [...second.document.body.querySelectorAll('*')].filter((e) => e.localName !== 'script' && e.localName !== 'style' && !e.children.length && !e.closest('[hidden]'));
      expect(visible.map((e) => e.textContent).join(' ')).toMatch(/gone|expired|already|no longer|any more|not available/i);
    }, { interval: 10 });
    expect(second.showing(text)).toBeUndefined();
    first.close();
    second.close();
  });

  it('serves a page whose own security rules let its script run, and that loads nothing from elsewhere', async () => {
    const res = await request(h.app).get('/v1/share');
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toMatch(/^text\/html/);
    expect(res.text).not.toMatch(/(?:src|href|action)\s*=\s*["']?(?:https?:)?\/\//i); // a foreign script could read the key
    const rules = new Map(String(res.headers['content-security-policy'] ?? '').split(';').map((d) => {
      const [name, ...values] = d.trim().split(/\s+/);
      return [name!, values];
    }));
    const allowed = (name: string) => rules.get(name) ?? rules.get('default-src');
    for (const [, attributes, code] of res.text.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      const list = allowed('script-src');
      if (!list || /\bsrc=/.test(attributes!)) continue;
      const nonce = /\bnonce="([^"]+)"/.exec(attributes!)?.[1];
      const accepted = [`'sha256-${createHash('sha256').update(code!).digest('base64')}'`, `'nonce-${nonce}'`, "'unsafe-inline'"];
      expect(list.some((v) => accepted.includes(v))).toBe(true);
    }
    if (allowed('connect-src')) expect(allowed('connect-src')).toContain("'self'");
  });

  it('never gives the server the text or the key: not in a request, the database or the logs', async () => {
    received.length = 0;
    const text = 'SECRET-MARKER for one reader';
    const { url } = await app.account.shareClip(await app.clip({ type: 'text', text }));
    const { key } = partsOf(url);
    const database = JSON.stringify(await Promise.all(Object.values(h.store.c).map((c) => (c as Harness['store']['c']['shares']).find({}).toArray())));
    const page = await browse(url);
    page.button(/show text/i).click();
    await vi.waitFor(() => expect(page.showing(text)).toBeDefined(), { interval: 10 });
    page.close();

    expect([asked('/v1/share'), opens()]).toEqual([1, 1]);
    const forms = [Buffer.from(text), Buffer.from(key, 'base64url')].flatMap((b) => [b.toString('base64url'), b.toString('base64').replace(/=+$/, ''), b.toString('hex')]);
    for (const [where, content] of Object.entries({ requests: received.join('\n'), database, logs: JSON.stringify(h.logs) })) {
      for (const secret of ['SECRET-MARKER', ...forms]) expect(content.includes(secret), `${secret} in ${where}`).toBe(false);
    }
  });

  it('gives each link of the same clip its own id and key, also after the session had to be renewed', async () => {
    const clip = await app.clip({ type: 'text', text: 'shared twice' });
    const a = await app.account.shareClip(clip);
    h.clock.now += 20 * 60_000; // access tokens last 15 minutes
    const b = await app.account.shareClip(clip);
    expect([a.expiresAt, b.expiresAt]).toEqual([START + DAY, START + 20 * 60_000 + DAY]);
    expect(partsOf(a.url).id).not.toBe(partsOf(b.url).id);
    expect(partsOf(a.url).key).not.toBe(partsOf(b.url).key);
    expect(await readLink(a.url)).toBe('shared twice');
    expect(await readLink(b.url)).toBe('shared twice');
  });

  it('shares every kind of text clip, rich text as plain text', async () => {
    const shared = async (input: Parameters<ClipLibrary['capture']>[0]) => readLink((await app.account.shareClip(await app.clip(input))).url);
    expect(await shared({ type: 'text', text: 'https://example.com/a?b=1#c' })).toBe('https://example.com/a?b=1#c');
    const code = 'const a = 1;\nif (a === 1) {\n  run();\n}';
    expect(await shared({ type: 'text', text: code })).toBe(code);
    expect(await shared({ type: 'html', html: '<p>Hello <b>bold</b> &amp; <a href="https://hidden.example">link</a></p>' })).toBe('Hello bold & link');
  });

  it('refuses images, files and unknown clips, and sends nothing', async () => {
    const image = await app.clip({ type: 'image', mime: 'image/png', data: new Uint8Array([1, 2, 3]) });
    const file = await app.clip({ type: 'file', mime: 'text/plain', name: 'notes.txt', data: new TextEncoder().encode('a text file is still a file') });
    const before = [await stored(), asked('/v1/share')];
    for (const id of [image, file, randomUUID()]) await expect(app.account.shareClip(id)).rejects.toThrow();
    expect([await stored(), asked('/v1/share')]).toEqual(before);
  });

  it('takes 256 KB of text, counted in bytes and after formatting is dropped, and refuses one byte more', async () => {
    const full = 'é'.repeat(MAX_SHARE_BYTES / 2);
    expect(await readLink((await app.account.shareClip(await app.clip({ type: 'text', text: full }))).url)).toBe(full);
    const heavy = `<p style="${'x'.repeat(MAX_SHARE_BYTES)}">short</p>`;
    expect(await readLink((await app.account.shareClip(await app.clip({ type: 'html', html: heavy }))).url)).toBe('short');

    const tooLong = await app.clip({ type: 'text', text: `${full}a` });
    const before = await stored();
    await expect(app.account.shareClip(tooLong)).rejects.toThrow();
    expect(await stored()).toBe(before);
  });

  it('makes no link for a signed-out app', async () => {
    const signedOut = await startApp('nobody');
    const clip = await signedOut.clip({ type: 'text', text: 'not signed in' });
    const before = await stored();
    await expect(signedOut.account.shareClip(clip)).rejects.toThrow();
    expect(await stored()).toBe(before);
  });
});
