import { createHash } from 'node:crypto';

/**
 * The page behind a secret link. It is part of the API, because a self-hosted server has no static website, and
 * one self-contained file, so its CSP can forbid everything else. The key stays in the browser: it is after the
 * link's #, which browsers never send. Opens what packages/crypto/src/share.ts seals.
 */

// Colors as in pages/style.css, which a self-hosted server does not serve.
const STYLE = `
:root { color-scheme: light dark; --fg: #1d1f23; --muted: #5b6270; --bg: #fff; --line: #e3e5e8; --accent: #2f6fde; --on-accent: #fff; --code: #f3f4f6; }
@media (prefers-color-scheme: dark) { :root { --fg: #e7e9ec; --muted: #9aa1ad; --bg: #14161a; --line: #2a2e35; --accent: #7aa7ff; --on-accent: #14161a; --code: #1e2127; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--bg); color: var(--fg); font: 16px/1.6 system-ui, -apple-system, "Segoe UI", Roboto, Ubuntu, sans-serif; }
main { max-width: 760px; margin: 0 auto; padding: 40px 20px; }
h1 { margin: 0 0 8px; font-size: 1.5rem; font-weight: 600; line-height: 1.25; }
p { max-width: 68ch; margin: 0 0 16px; }
pre { margin: 0 0 16px; padding: 16px; border: 1px solid var(--line); border-radius: 8px; background: var(--code); font: inherit; white-space: pre-wrap; overflow-wrap: anywhere; }
button { padding: 8px 16px; border: 0; border-radius: 8px; background: var(--accent); color: var(--on-accent); font: inherit; font-weight: 500; cursor: pointer; }
button:disabled { opacity: .6; cursor: default; }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.muted { color: var(--muted); font-size: .9rem; }
`;

// Runs in the reader's browser as it stands here: no backslashes, backticks or placeholders inside.
const SCRIPT = `
'use strict';
(() => {
  const el = (id) => document.getElementById(id);
  const say = (text) => { el('status').textContent = text; };
  const end = (title, text) => {
    el('title').textContent = title;
    el('intro').textContent = text;
    el('open').hidden = true;
    say('');
  };
  // Another link opened in this tab changes only the part after the #.
  addEventListener('hashchange', () => location.reload());

  // Checked before anything is sent, so a link cut off on its way is not used up. A chat app may add a full stop.
  const link = /^#([A-Za-z0-9_-]{22})[.]([A-Za-z0-9_-]{43})(?![A-Za-z0-9_-])/.exec(location.hash);
  if (!link) return end('This link is not complete', 'Part of it is missing. Copy the whole link, or ask the person who sent it to send it again.');
  if (!globalThis.crypto || !crypto.subtle) return end('This browser cannot open the link', 'Open it in an up-to-date browser, with an address that starts with https. The link has not been used up.');

  const bytes = (b64) => Uint8Array.from(atob(b64.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const decrypt = async (box) => {
    const key = await crypto.subtle.importKey('raw', bytes(link[2]), 'AES-GCM', false, ['decrypt']);
    const params = { name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: new TextEncoder().encode('clipply/v1/share') };
    const padded = new Uint8Array(await crypto.subtle.decrypt(params, key, box.subarray(12)));
    // The text ends at the last 0x80; zeros after it hide its length.
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(padded.subarray(0, padded.lastIndexOf(0x80)));
  };

  const open = async () => {
    say('Opening');
    let res;
    try {
      res = await fetch('/v1/share/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: link[1] }), signal: AbortSignal.timeout(30000) });
    } catch {
      return say('Could not reach the server. Check your internet connection and try again.');
    }
    if (res.status === 404) return end('This link does not work any more', 'It was opened before, or it is older than 24 hours. The text has been deleted. Ask for a new link if you still need it.');
    if (res.status === 429) return say('Too many tries. Wait a minute and try again.');
    if (!res.ok) return say('The server had a problem. Try again in a moment.');
    let box;
    try {
      box = bytes((await res.json()).box);
    } catch {
      return end('The text did not arrive', 'The connection was lost on the way, and the link works only once. Ask for a new link.');
    }
    try {
      el('text').textContent = await decrypt(box);
    } catch {
      return end('The text cannot be read', 'The link was changed on its way to you, and it works only once. Ask for a new link.');
    }
    end('Text shared with you', 'It has been deleted from the server. Copy it now if you need it: this link will not open again.');
    el('result').hidden = false;
    el('text').focus();
  };
  el('open').hidden = false;
  el('open').addEventListener('click', async () => {
    el('open').disabled = true;
    await open();
    el('open').disabled = false;
  });
  el('copy').addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(el('text').textContent);
      say('Copied');
    } catch {
      getSelection().selectAllChildren(el('text'));
      say('Your browser does not allow copying here. The text is selected: copy it yourself.');
    }
  });
})();
`;

export const SHARE_PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Text shared with you · Clipply</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<h1 id="title">Someone shared a text with you</h1>
<p id="intro">You can open it once. After that it is deleted.</p>
<noscript><p>Turn on JavaScript to open it: the text is decrypted in your browser.</p></noscript>
<button id="open" type="button" hidden>Show text</button>
<div id="result" hidden>
<pre id="text" tabindex="0" role="region" aria-label="Shared text"></pre>
<button id="copy" type="button">Copy</button>
</div>
<p id="status" role="status" class="muted"></p>
<p class="muted">Sent with Clipply. The text is encrypted, and the server cannot read it.</p>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;

const sha256 = (source: string): string => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;

/** Only this page's own style and script run, and it talks to this server only. */
export const SHARE_PAGE_CSP = `default-src 'none'; style-src ${sha256(STYLE)}; script-src ${sha256(SCRIPT)}; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
