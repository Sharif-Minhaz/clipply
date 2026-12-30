import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { sealShare } from '@clipply/crypto';
import { CreateShareRequest, SHARE_TTL_MS } from '@clipply/shared-schemas';

import { bearer, signIn, startHarness, type Harness, type TestDevice } from './helpers';
import { openSharePage } from './sharePage';

let h: Harness;
let server: Server;
let origin: string;
let device: TestDevice;

beforeAll(async () => {
  h = await startHarness();
  server = createServer(h.app).listen(0);
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  device = await signIn(h, 'sharer');
});
afterAll(async () => {
  server?.close();
  await h?.close();
});

const create = (d: TestDevice, box: string) => request(h.app).post('/v1/share').set(...bearer(d)).send({ box });
/** A link to `text`, as the apps make it. */
async function link(text: string): Promise<{ url: string; id: string; key: string }> {
  const { key, box } = await sealShare(text);
  const res = await create(device, box);
  expect(res.status).toBe(200);
  return { url: `${origin}/v1/share#${res.body.id}.${key}`, id: res.body.id, key };
}
const count = () => h.store.c.shares.countDocuments();

describe('the page behind a secret link', () => {
  it('shows the text as text, copies it, and sends the server only the id', async () => {
    const text = '<img src=x onerror=alert(1)></pre>\n  আমার সোনার বাংলা ☕\n\u0000\u0080';
    const { url, id, key } = await link(text);
    const page = await openSharePage(url);
    expect(page.text()).toBeNull();
    expect(page.requests).toEqual([]);
    await page.click('open');
    expect(page.text()).toBe(text);
    expect(page.document.querySelector('img')).toBeNull();
    await page.click('copy');
    expect(page.copied).toEqual([text]);
    expect(page.requests).toEqual([{ url: `${origin}/v1/share/open`, body: JSON.stringify({ id }) }]);
    expect(JSON.stringify(h.logs)).not.toMatch(new RegExp(`${id}|${key}`));

    const again = await openSharePage(url);
    await again.click('open');
    expect(again.title()).toBe('This link does not work any more');
    expect(again.text()).toBeNull();
    expect(again.buttonShown()).toBe(false);
  });

  it('does not use the link up when it was cut off, but takes a full stop after it', async () => {
    const { url } = await link('still here');
    for (const cut of [url.slice(0, -1), `${url}x`, url.split('#')[0]!]) {
      const page = await openSharePage(cut);
      expect(page.title()).toBe('This link is not complete');
      expect(page.buttonShown()).toBe(false);
      expect(page.requests).toEqual([]);
    }
    const page = await openSharePage(`${url}.`);
    await page.click('open');
    expect(page.text()).toBe('still here');
  });

  it('can be tried again after a lost connection, and says so when the key is wrong', async () => {
    const { url } = await link('patience');
    let online = false;
    const page = await openSharePage(url, (...args) => (online ? fetch(...args) : Promise.reject(new TypeError('offline'))));
    await page.click('open');
    expect(page.status()).toMatch(/Could not reach the server/);
    expect(page.buttonShown()).toBe(true);
    online = true;
    await page.click('open');
    expect(page.text()).toBe('patience');

    const other = await link('locked');
    const wrong = await openSharePage(`${other.url.split('.').slice(0, -1).join('.')}.${'A'.repeat(43)}`);
    await wrong.click('open');
    expect(wrong.title()).toBe('The text cannot be read');
    expect(wrong.text()).toBeNull();
  });

  it('lets only its own script and style run', async () => {
    const res = await request(h.app).get('/v1/share');
    expect(res.headers).toMatchObject({ 'cache-control': 'no-store', 'referrer-policy': 'no-referrer', 'x-robots-tag': 'noindex' });
    const csp = res.headers['content-security-policy']!;
    expect(csp).toContain("default-src 'none'");
    expect(csp).not.toContain('unsafe');
    for (const tag of ['script', 'style']) {
      const source = new RegExp(`<${tag}>([^]*)</${tag}>`).exec(res.text)![1]!;
      expect(csp).toContain(`${tag}-src 'sha256-${createHash('sha256').update(source).digest('base64')}'`);
    }
  });
});

describe('limits of secret links', () => {
  it('takes the largest text and nothing larger', async () => {
    const max = CreateShareRequest.shape.box;
    const { box } = await sealShare('x'.repeat(256 * 1024));
    expect((await create(device, box)).status).toBe(200);
    const before = await count();
    let n = box.length;
    while (max.safeParse('A'.repeat(n)).success) n++;
    expect((await create(device, 'A'.repeat(n))).status).toBe(400);
    expect(await count()).toBe(before);
  });

  it('has the database delete unopened links by itself', async () => {
    const index = (await h.store.c.shares.indexes()).find((i) => 'expiresAt' in i.key);
    expect(index?.expireAfterSeconds).toBe(0);
    h.clock.now += 1;
    await link('later');
    expect((await h.store.c.shares.findOne({}, { sort: { expiresAt: -1 } }))?.expiresAt.getTime()).toBe(h.clock.now + SHARE_TTL_MS);
  });

  it('allows 50 links per account a day, on all its devices, and 30 opens per address a minute', async () => {
    const day = 86_400_000;
    h.clock.now = Math.ceil(h.clock.now / day) * day;
    const heavy = await signIn(h, 'heavy');
    const statuses = await Promise.all(Array.from({ length: 51 }, () => create(heavy, 'AAAA').then((r) => r.status)));
    expect(statuses.filter((s) => s === 200)).toHaveLength(50);
    expect((await create(heavy, 'AAAA')).body).toEqual({ error: 'share_limit' });
    expect((await create(await signIn(h, 'light'), 'AAAA')).status).toBe(200);

    const open = (ip: string) => request(h.app).post('/v1/share/open').set('x-real-ip', ip).send({ id: 'A'.repeat(22) });
    const opens = await Promise.all(Array.from({ length: 31 }, () => open('9.9.9.9').then((r) => r.status)));
    expect(opens.sort()).toEqual([...Array<number>(30).fill(404), 429]);
    expect((await open('9.9.9.8')).status).toBe(404);
  });
});
