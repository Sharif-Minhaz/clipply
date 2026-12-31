import { webcrypto } from 'node:crypto';
// @ts-expect-error jsdom ships no types, and this is all the tests need of it.
import { JSDOM } from 'jsdom';

/** The little of the DOM the tests touch; the server's own code has no DOM types. */
interface Element {
  textContent: string;
  hidden: boolean;
  disabled: boolean;
  getAttribute(name: string): string | null;
  click(): void;
}
interface PageDocument {
  getElementById(id: string): Element | null;
  querySelector(selector: string): Element | null;
}

export interface SharePage {
  /** Presses a button and waits until the page has finished with it. */
  click(id: 'open' | 'copy'): Promise<void>;
  title(): string;
  status(): string;
  /** The shared text, once it is shown. */
  text(): string | null;
  buttonShown(): boolean;
  document: PageDocument;
  /** Addresses and bodies of the requests the page's script made. */
  requests: Array<{ url: string; body: string }>;
  copied: string[];
  /** What the page made addresses for, by address. */
  blobs: Map<string, Blob>;
}

/** The real page from the real server, its script running as in a person's browser. `fetchImpl`: a network that fails. */
export async function openSharePage(url: string, fetchImpl: typeof fetch = fetch): Promise<SharePage> {
  const html = await (await fetch(url)).text();
  const requests: SharePage['requests'] = [];
  const copied: string[] = [];
  const blobs: SharePage['blobs'] = new Map();
  let work: Promise<unknown> = Promise.resolve();
  const { window } = new JSDOM(html, {
    url,
    runScripts: 'dangerously',
    beforeParse(w: Record<string, unknown> & { navigator: object; URL: object }) {
      Object.defineProperty(w, 'crypto', { value: webcrypto });
      Object.defineProperty(w.navigator, 'clipboard', { value: { writeText: async (t: string) => void copied.push(t) } });
      // Node's own: jsdom's are of another realm, which Node's WebCrypto and fetch do not take.
      Object.assign(w, { TextEncoder, TextDecoder, Uint8Array, AbortSignal, Blob });
      Object.assign(w.URL, { createObjectURL: (b: Blob) => (blobs.set(`blob:${blobs.size}`, b), `blob:${blobs.size - 1}`) });
      w.fetch = (path: string, init: RequestInit) => {
        const target = new URL(path, url).href;
        requests.push({ url: target, body: String(init.body) });
        const res = fetchImpl(target, init);
        work = res.catch(() => undefined);
        return res;
      };
    },
  }) as { window: { document: PageDocument } };
  const { document } = window;
  const el = (id: string): Element => document.getElementById(id)!;
  return {
    async click(id) {
      el(id).click();
      await work;
      // The button is off while the page works on it.
      for (let i = 0; i < 200 && el('open').disabled; i++) await new Promise((r) => setTimeout(r, 5));
      await new Promise((r) => setTimeout(r, 0));
    },
    title: () => el('title').textContent,
    status: () => el('status').textContent,
    text: () => (el('result').hidden ? null : el('text').textContent),
    buttonShown: () => !el('open').hidden,
    document, requests, copied, blobs,
  };
}
