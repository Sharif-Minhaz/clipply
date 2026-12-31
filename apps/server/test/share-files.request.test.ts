/** Secret links for images and files, tested from the owner's request and plan alone. What text links share with them is in share.request.test.ts. */
import { randomBytes, randomUUID, webcrypto } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createKeyring, generateDeviceKeys, pad, unpad, type Keyring } from '@clipply/crypto';
import { migrate } from '@clipply/database';
import { openTestDb } from '@clipply/database/testing';
import { createLogger } from '@clipply/logger';
import { MAX_SHARE_BYTES } from '@clipply/shared-schemas';
import { AccountController, ClipLibrary, type AccountDeps, type StoredSession } from '@clipply/sync-engine';

import { bearer, credentialsFor, signIn, startHarness, type Harness, type TestDevice } from './helpers';

const DAY = 86_400_000;
/** Far ahead of the real clock, so MongoDB's own TTL cleanup stays out of the tests. */
const START = Date.UTC(2100, 0, 1, 12);
const MAX_FILE = 3_000_000; // the number the owner approved, on purpose not the constant
const NONCE_AND_TAG = 28;
/** The largest box a text link can have, and the next size padding allows. */
const TEXT_BOX = pad(new Uint8Array(MAX_SHARE_BYTES)).length + NONCE_AND_TAG;
const LARGE_BOX = TEXT_BOX + 4096;

let h: Harness;
let server: Server;
let origin: string;
/** Everything that reached the server over the network: address, headers and body. */
const received: string[] = [];
/** While true, the server reports what one from before this feature reports. */
let oldServer = false;
let sender: TestDevice;
let app: Awaited<ReturnType<typeof startApp>>;

beforeAll(async () => {
  h = await startHarness();
  h.clock.now = START;
  server = createServer((req, res) => {
    const at = received.push(`${req.method} ${req.url} ${JSON.stringify(req.headers)} `) - 1;
    if (oldServer && req.url === '/v1/sync/head') {
      void request(h.app).get(req.url).set('authorization', req.headers.authorization ?? '').then(({ status, body }) => {
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ...body, features: (body.features ?? []).filter((f: string) => f !== 'share-files') }));
      });
      return;
    }
    req.on('data', (part: Buffer) => void (received[at] += part.toString('latin1')));
    h.app(req, res);
  }).listen(0);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  sender = await signIn(h, 'sender');
  app = await startApp('owner');
});
afterEach(() => {
  h.clock.now = START;
  oldServer = false;
});
afterAll(async () => {
  server?.close();
  await h?.close();
});

/** The app of one signed-in device: what the desktop and Android apps both run. */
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
  await account.signIn(await credentialsFor(h, name));
  const share = async (input: Parameters<ClipLibrary['capture']>[0]) => account.shareClip((await library.capture(input))!.id);
  return { share };
}

let lastIp = 0;
const newIp = () => `198.51.${Math.floor(++lastIp / 250)}.${(lastIp % 250) + 1}`;
const post = (d: TestDevice, box: string) => request(h.app).post('/v1/share').set(...bearer(d)).send({ box });
const open = (id: string) => request(h.app).post('/v1/share/open').set('x-real-ip', newIp()).send({ id });
const stored = () => h.store.c.shares.countDocuments({});
const asked = (path: string) => received.filter((r) => r.startsWith(`POST ${path} `)).length;
const boxOf = (bytes: number) => randomBytes(bytes).toString('base64url');
const same = (a: Uint8Array, b: Uint8Array) => Buffer.compare(a, b) === 0; // toEqual takes seconds on 3 MB
/** Bytes that differ per call, so the library never takes two clips for one. */
const some = (text = '') => Buffer.concat([Buffer.from(text), randomBytes(16)]);

const partsOf = (url: string) => {
  const [, address, id, key] = /^(.*)#([\w-]{22})\.([\w-]{43})\.file$/.exec(url) ?? [];
  expect(address, `the link ${url}`).toBe(`${origin}/v1/share`);
  return { id: id!, key: key! };
};

/** What the holder of a file link can read, by the envelope the plan fixes. */
async function decryptFile(box: string, key: string) {
  const sealed = Buffer.from(box, 'base64url');
  const aes = await webcrypto.subtle.importKey('raw', Buffer.from(key, 'base64url'), 'AES-GCM', false, ['decrypt']);
  const plain = unpad(new Uint8Array(await webcrypto.subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12), additionalData: Buffer.from('clipply/v1/share-file') }, aes, sealed.subarray(12))));
  const line = plain.indexOf(10);
  return { header: JSON.parse(Buffer.from(plain.subarray(0, line)).toString('utf8')), data: plain.subarray(line + 1) };
}

/** A link made without the app's own code: by an app from before the update, or by somebody with bad intentions. */
async function handmadeLink(plain: string, aad: string, ending = ''): Promise<string> {
  const [key, iv] = [randomBytes(32), randomBytes(12)];
  const aes = await webcrypto.subtle.importKey('raw', key, 'AES-GCM', false, ['encrypt']);
  const sealed = await webcrypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: Buffer.from(aad) }, aes, new Uint8Array(pad(Buffer.from(plain))));
  const res = await post(sender, Buffer.concat([iv, Buffer.from(sealed)]).toString('base64url'));
  expect(res.status).toBeLessThan(300);
  return `${origin}/v1/share#${res.body.id}.${key.toString('base64url')}${ending}`;
}

/** Opens a link as a browser does, with the browser features jsdom lacks. */
async function browse(url: string) {
  const { JSDOM } = await import('jsdom' as string);
  const blobs = new Map<string, Blob>();
  const revoked = new Set<string>();
  const { window } = new JSDOM(await (await fetch(url)).text(), {
    url, runScripts: 'dangerously', pretendToBeVisual: true,
    beforeParse(w: Record<string, unknown> & { URL: object }) {
      const define = (on: object, name: string, value: unknown) => Object.defineProperty(on, name, { value, configurable: true });
      // Node's own: its fetch and WebCrypto refuse jsdom's versions.
      for (const [name, value] of Object.entries({ crypto: webcrypto, isSecureContext: true, AbortSignal, Uint8Array, TextEncoder, TextDecoder, Blob })) define(w, name, value);
      define(w, 'fetch', (path: string, init: RequestInit) => fetch(new URL(path, url), { ...init, headers: { ...(init.headers as Record<string, string>), 'x-real-ip': newIp() } }));
      define(w.URL, 'createObjectURL', (blob: Blob) => {
        const address = `blob:${origin}/${randomUUID()}`;
        blobs.set(address, blob);
        return address;
      });
      define(w.URL, 'revokeObjectURL', (address: string) => void revoked.add(address));
    },
  });
  const { document } = window;
  const el = (id: string) => document.getElementById(id);
  const visible = (id: string): boolean => !!el(id) && !el(id).closest('[hidden]');
  const blobAt = (address: string) => {
    expect(revoked.has(address), 'the address still works').toBe(false);
    const blob = blobs.get(address);
    if (!blob) throw new Error(`no blob at ${address}`);
    return blob;
  };
  return {
    document, el, visible, blobAt, blobs,
    /** Everything the reader can read, the tab's title included. */
    words: () => [document.title, ...[...document.body.querySelectorAll('*')].filter((e) => !e.children.length && !/^(script|style|noscript)$/.test(e.localName) && !e.closest('[hidden], noscript')).map((e) => e.textContent)].join(' | '),
    async open(timeout = 3000) {
      el('open').click();
      await vi.waitFor(() => expect({ hidden: el('open').hidden, status: el('status').textContent }).toMatchObject({ hidden: true }), { interval: 10, timeout });
      await vi.waitFor(() => expect(el('status').textContent).not.toMatch(/opening/i), { interval: 10 });
    },
    close: () => window.close(),
  };
}
type Page = Awaited<ReturnType<typeof browse>>;

async function savedBytes(page: Page): Promise<Buffer> {
  expect(page.visible('save'), page.words()).toBe(true);
  const blob = page.blobAt(page.el('save').href);
  expect(blob.type).toBe('application/octet-stream');
  return Buffer.from(await blob.arrayBuffer());
}
/** Nothing the sender wrote became part of the page, and no blob has a type a browser would run. */
function expectNothingRan(page: Page) {
  expect(page.document.querySelector('iframe, frame, object, embed, svg, #evil, img[src="x"]')).toBeNull();
  expect(page.document.title).not.toContain('hacked');
  for (const { type } of page.blobs.values()) expect(type).toMatch(/^(application\/octet-stream|image\/(png|jpeg|gif|webp)|audio\/[^;,]+(;.*)?)$/);
}

const EVIL_HTML = '<!doctype html><b id="evil">x</b><script>document.title = "hacked"</script>';
const EVIL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" id="evil" onload="document.title=\'hacked\'"><script>document.title = "hacked"</script></svg>';

describe('the size limit', () => {
  it('takes exactly 3,000,000 bytes with a 255-letter name, and gives them to one of 20 readers at once', async () => {
    const data = randomBytes(MAX_FILE);
    const name = `${'界'.repeat(251)}.pdf`;
    const { url, expiresAt } = await app.share({ type: 'file', name, mime: 'application/pdf', data });
    expect(expiresAt).toBe(START + DAY);
    const { id, key } = partsOf(url);
    const answers = await Promise.all(Array.from({ length: 20 }, () => open(id)));
    expect(answers.map((a) => a.status).sort()).toEqual([200, ...Array(19).fill(404)]);
    const file = await decryptFile(answers.find((a) => a.status === 200)!.body.box, key);
    expect(file.header).toEqual({ name, mime: 'application/pdf' });
    expect(same(file.data, data)).toBe(true);
    expect(await h.store.c.shares.countDocuments({ _id: id as never })).toBe(0);
  });

  it('opens a photo of 3,000,000 bytes in the page, unchanged', async () => {
    const data = randomBytes(MAX_FILE);
    const page = await browse((await app.share({ type: 'image', mime: 'image/jpeg', data })).url);
    await page.open(20_000);
    expect(same(await savedBytes(page), data)).toBe(true);
    page.close();
  });

  it('refuses one byte more, for a file and an image, before anything is sent', async () => {
    const data = randomBytes(MAX_FILE + 1);
    const before = asked('/v1/share');
    await expect(app.share({ type: 'file', name: 'a.bin', mime: 'application/octet-stream', data })).rejects.toThrow();
    await expect(app.share({ type: 'image', mime: 'image/png', data: data.reverse() })).rejects.toThrow();
    expect(asked('/v1/share')).toBe(before);
  });

  it('refuses on the server too what no app would send, and stores nothing', async () => {
    const before = await stored();
    const largest = pad(new Uint8Array(MAX_FILE)).length + NONCE_AND_TAG;
    for (const bytes of [largest + 65_536, 4_000_000]) {
      const { status } = await post(sender, boxOf(bytes));
      expect([400, 413], `${bytes} bytes: ${status}`).toContain(status);
    }
    expect(await stored()).toBe(before);
  });
});

describe('20 file links a day, inside the 50 for all links', () => {
  it('holds when all are asked for at once, leaves text links alone, and starts again the next day', async () => {
    const busy = await signIn(h, 'busy');
    const before = await stored();
    const large = boxOf(LARGE_BOX);
    const answers = await Promise.all(Array.from({ length: 25 }, () => post(busy, large)));
    expect(answers.filter((a) => a.status < 300)).toHaveLength(20);
    expect(answers.filter((a) => a.status >= 300).map((a) => [a.status, a.body.error])).toEqual(Array(5).fill([429, 'share_file_limit']));
    expect(await stored()).toBe(before + 20);

    // The longest text still passes, and the five refused ones used up none of the 50.
    expect((await post(busy, boxOf(TEXT_BOX))).status).toBeLessThan(300);
    const small = await Promise.all(Array.from({ length: 35 }, () => post(busy, boxOf(300))));
    expect.soft(small.filter((a) => a.status < 300), 'the refused file links used up none of the 50').toHaveLength(29);
    expect(new Set(small.filter((a) => a.status >= 300).map((a) => `${a.status} ${a.body.error}`))).toEqual(new Set(['429 share_limit']));
    expect.soft(await stored()).toBe(before + 50);

    expect((await post(sender, large)).status).toBeLessThan(300); // another account is not held up

    h.clock.now += DAY;
    const { body } = await request(h.app).post('/v1/auth/refresh').send({ refreshToken: busy.refresh });
    expect((await post({ ...busy, token: body.accessToken }, large)).status).toBeLessThan(300);
  });
});

describe('what the server learns', () => {
  it('never gets the name, the type, the contents or the key: not in a request, the database or the logs', async () => {
    received.length = 0;
    const [name, mime, text] = ['SECRET-NAME.pdf', 'application/x-secret-type', 'SECRET-CONTENT of the file'];
    const { url } = await app.share({ type: 'file', name, mime, data: Buffer.from(text) });
    const { key } = partsOf(url);
    const database = JSON.stringify(await h.store.c.shares.find({}).sort({ $natural: -1 }).limit(1).toArray());
    const page = await browse(url);
    await page.open();
    expect((await savedBytes(page)).toString()).toBe(text);
    page.close();

    expect([asked('/v1/share'), asked('/v1/share/open')]).toEqual([1, 1]);
    const secrets = [...[name, mime, text].map((s) => Buffer.from(s)), Buffer.from(key, 'base64url')]
      .flatMap((b) => [b.toString('latin1'), b.toString('base64url'), b.toString('base64').replace(/=+$/, ''), b.toString('hex')]);
    for (const [where, content] of Object.entries({ requests: received.join('\n'), database, logs: JSON.stringify(h.logs) })) {
      for (const secret of secrets) expect(content.includes(secret), `${secret} in ${where}`).toBe(false);
    }
  });
});

describe('the page', () => {
  it('opens a file only after "Open file", once, and is gone for the next reader and after 24 hours', async () => {
    const data = Buffer.from([10, 10, 0, 0x80, 0, 0]); // looks like the header's end and like padding
    const { url } = await app.share({ type: 'file', name: 'Résumé 2026 (final).bin', mime: 'application/x-thing', data });
    const [first, second] = [await browse(url), await browse(url)];
    const before = asked('/v1/share/open');
    expect(first.el('open').textContent).toBe('Open file');
    expect(first.words()).toMatch(/\bfile\b/i);
    expect(first.words()).not.toMatch(/\btext\b/i);
    expect(['save', 'image', 'audio'].filter(first.visible)).toEqual([]);

    first.el('open').click(); // together with the click in open(): a double click
    await first.open();
    expect(asked('/v1/share/open')).toBe(before + 1);
    expect(await savedBytes(first)).toEqual(data);
    expect(first.el('save').textContent).toBe('Save file');
    expect(first.el('save').getAttribute('download')).toBe('Résumé 2026 (final).bin');
    expect(first.words()).not.toMatch(/\btext\b/i);

    await second.open();
    expect(second.words()).toMatch(/not work any more/i);
    expect(second.words()).not.toMatch(/\btext\b/i);
    expect(second.visible('save')).toBe(false);
    first.close();
    second.close();

    const late = partsOf((await app.share({ type: 'file', name: 'late.bin', mime: 'application/x-thing', data })).url);
    h.clock.now = START + DAY;
    expect((await open(late.id)).status).toBe(404);
  });

  it('shows only PNG, JPEG, GIF and WebP, plays only audio, and offers every other type for saving alone', async () => {
    const file = (name: string, mime: string, data: Uint8Array = some()) => ({ type: 'file' as const, name, mime, data });
    const cases: Array<[Parameters<typeof app.share>[0], 'image' | 'audio' | null]> = [
      [{ type: 'image', mime: 'image/png', data: some() }, 'image'],
      [file('a.jpg', 'image/jpeg'), 'image'],
      [file('a.gif', 'image/gif'), 'image'],
      [{ type: 'image', mime: 'image/webp', data: some() }, 'image'],
      [file('Voice.webm', 'audio/webm'), 'audio'],
      [file('Voice.webm', 'audio/webm;codecs=opus'), 'audio'],
      [file('photo.png', 'image/png', some(EVIL_HTML)), 'image'], // a broken picture at most
      [file('photo.png', 'text/html', some(EVIL_HTML)), null],
      [{ type: 'image', mime: 'image/svg+xml', data: some(EVIL_SVG) }, null],
      [file('photo.png', 'IMAGE/SVG+XML', some(EVIL_SVG)), null],
      [file('photo.png', 'image/png+xml', some(EVIL_SVG)), null],
      [file('a.mp3', 'text/html;x=audio/mpeg', some(EVIL_HTML)), null],
      [file('empty.txt', 'text/plain', new Uint8Array()), null],
    ];
    for (const [clip, shown] of cases) {
      const page = await browse((await app.share(clip)).url);
      await page.open();
      const what = `${'name' in clip ? clip.name : 'image'} ${'mime' in clip ? clip.mime : ''}`;
      expect({ image: page.visible('image'), audio: page.visible('audio') }, what).toEqual({ image: shown === 'image', audio: shown === 'audio' });
      const data = Buffer.from((clip as { data: Uint8Array }).data);
      expect(await savedBytes(page), what).toEqual(data);
      if (shown) {
        const blob = page.blobAt(page.el(shown).src);
        expect(blob.type.split(';')[0], what).toBe((clip as { mime: string }).mime.split(';')[0]);
        expect(Buffer.from(await blob.arrayBuffer()), what).toEqual(data);
      }
      if (clip.type === 'image') expect(page.el('save').getAttribute('download'), 'an image has no name of its own, but needs one on disk').toMatch(/^[^/\\]+$/);
      expectNothingRan(page);
      page.close();
    }
  });

  it('shows any name as plain text and saves under a harmless one', async () => {
    const long = `${'n'.repeat(251)}.txt`;
    const markup = '<img src=x onerror="document.title=\'hacked\'">';
    for (const name of ['../../x', '..\\..\\x.txt', markup, long, '..', 'a\nb\0"c".txt']) {
      const page = await browse((await app.share({ type: 'file', name, mime: 'text/plain', data: some() })).url);
      await page.open();
      await savedBytes(page);
      const saved: string = page.el('save').getAttribute('download');
      expect(saved, JSON.stringify(name)).toMatch(/^[^/\\\0-\x1f]+$/); // eslint-disable-line no-control-regex
      expect(saved, JSON.stringify(name)).not.toMatch(/^[. ]*$/);
      if (name === long) expect(saved).toBe(long);
      expect([name, saved], 'the name as sent, or as it is saved').toContain(page.el('name').textContent);
      expectNothingRan(page);
      page.close();
    }
  });

  it('opens a file link whose ending was cut off or got a full stop', async () => {
    for (const ending of ['', '.fil', '.file.']) {
      const data = some();
      const { url } = await app.share({ type: 'file', name: 'a.zip', mime: 'application/zip', data });
      const page = await browse(url.replace(/\.file$/, ending));
      await page.open();
      expect(await savedBytes(page), `ending "${ending}"`).toEqual(data);
      expect(page.el('name').textContent).toBe('a.zip');
      page.close();
    }
  });

  it('still opens links and text from apps before the update, and never takes a text for a file', async () => {
    const text = `{"name":"photo.png","mime":"image/png"}\n${EVIL_HTML}`;
    const page = await browse(await handmadeLink(text, 'clipply/v1/share'));
    expect(page.el('open').textContent).toBe('Show text');
    await page.open();
    expect(page.visible('text')).toBe(true);
    expect(page.el('text').textContent).toBe(text);
    expect(['save', 'image', 'audio'].filter(page.visible)).toEqual([]);
    expectNothingRan(page);
    page.close();

    const relabelled = await browse(await handmadeLink(text, 'clipply/v1/share', '.file'));
    await relabelled.open();
    expect(['save', 'image', 'audio'].filter(relabelled.visible)).toEqual([]);
    expect(relabelled.blobs.size).toBe(0);
    relabelled.close();
  });

  it('says so when the sender made a file that cannot be read, instead of hanging', async () => {
    for (const plain of ['no header at all', 'null\nx', '{"name":{"a":1},"mime":["image/png"]}\nx']) {
      const page = await browse(await handmadeLink(plain, 'clipply/v1/share-file', '.file'));
      await page.open();
      if (page.visible('save')) expect(page.el('save').getAttribute('download')).toBeTruthy();
      else expect(page.el('title').textContent, plain).toMatch(/\b(cannot|not)\b/i);
      expectNothingRan(page);
      page.close();
    }
  });

  it('gains img-src blob: and media-src blob: in its security rules, nothing else', async () => {
    const rules = String((await request(h.app).get('/v1/share')).headers['content-security-policy'])
      .replace(/'sha256-[^']+'/g, "'sha256'").split(';').map((r) => r.trim()).filter(Boolean).sort();
    expect(rules).toEqual([
      "base-uri 'none'", "connect-src 'self'", "default-src 'none'", "form-action 'none'", "frame-ancestors 'none'",
      'img-src blob:', 'media-src blob:', "script-src 'sha256'", "style-src 'sha256'",
    ]);
  });
});

describe('a server from before this feature', () => {
  it('is named as the reason and gets no upload, still takes text, and takes files once it is updated', async () => {
    oldServer = true;
    const clip = { type: 'file' as const, name: 'a.txt', mime: 'text/plain', data: some() };
    const before = asked('/v1/share');
    await expect(app.share(clip)).rejects.toThrow(/server.*update|update.*server/i);
    expect(asked('/v1/share')).toBe(before);
    expect((await app.share({ type: 'text', text: 'text on an old server' })).url).toMatch(/#[\w-]{22}\.[\w-]{43}$/);
    oldServer = false;
    partsOf((await app.share(clip)).url);
  });
});
