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
a.button { display: inline-block; padding: 8px 16px; border-radius: 8px; background: var(--accent); color: var(--on-accent); font-weight: 500; text-decoration: none; }
img, audio { display: block; max-width: 100%; margin: 0 0 16px; }
audio { width: 100%; }
#name { overflow-wrap: anywhere; font-weight: 500; }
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
  const link = /^#([A-Za-z0-9_-]{22})[.]([A-Za-z0-9_-]{43})([.]file)?(?![A-Za-z0-9_-])/.exec(location.hash);
  if (!link) return end('This link is not complete', 'Part of it is missing. Copy the whole link, or ask the person who sent it to send it again.');
  if (!globalThis.crypto || !crypto.subtle) return end('This browser cannot open the link', 'Open it in an up-to-date browser, with an address that starts with https. The link has not been used up.');

  // Only a name for it until it is opened: what it is, the encryption says.
  const what = link[3] ? 'file' : 'text';
  if (link[3]) {
    el('title').textContent = 'Someone shared a file with you';
    el('open').textContent = 'Open file';
  }

  const bytes = (b64) => Uint8Array.from(atob(b64.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
  const utf8 = (data) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(data);
  const decrypt = async (box, aad) => {
    const key = await crypto.subtle.importKey('raw', bytes(link[2]), 'AES-GCM', false, ['decrypt']);
    const params = { name: 'AES-GCM', iv: box.subarray(0, 12), additionalData: new TextEncoder().encode(aad) };
    const padded = new Uint8Array(await crypto.subtle.decrypt(params, key, box.subarray(12)));
    // The contents end at the last 0x80; zeros after it hide their length.
    return padded.subarray(0, padded.lastIndexOf(0x80));
  };

  // No folders, no characters a system refuses, and none that turn the reading direction to hide the real ending.
  const safeName = (name) => Array.from(name, (c) => {
    const n = c.codePointAt(0);
    const bad = n < 32 || n === 92 || (n > 126 && n < 160) || n === 0x200e || n === 0x200f || (n > 0x2029 && n < 0x202f) || (n > 0x2065 && n < 0x206a);
    return bad || '/:*?"<>|'.includes(c) ? '_' : c;
  }).join('').replace(/^[. ]+/, '') || 'file';

  const showText = (data) => {
    el('text').textContent = utf8(data);
    end('Text shared with you', 'It has been deleted from the server. Copy it now if you need it: this link will not open again.');
    el('result').hidden = false;
    el('text').focus();
  };
  const showFile = (data) => {
    const line = data.indexOf(10);
    const about = JSON.parse(utf8(data.subarray(0, line)));
    const name = safeName(String(about.name));
    const mime = String(about.mime).split(';')[0].trim().toLowerCase();
    const contents = data.subarray(line + 1);
    const url = (type) => URL.createObjectURL(new Blob([contents], { type }));
    // Never the sender's type: a browser that opens the file instead of saving it must not run it as a page.
    el('save').href = url('application/octet-stream');
    el('save').download = name;
    el('name').textContent = name;
    // Only types that cannot hold a script are shown. Everything else, SVG and HTML too, is only saved.
    const view = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(mime) ? el('image') : /^audio[/][a-z0-9.+-]+$/.test(mime) ? el('audio') : null;
    if (view) {
      view.addEventListener('error', () => { view.hidden = true; });
      view.src = url(mime);
      view.hidden = false;
    }
    end('File shared with you', 'It has been deleted from the server. Save it now if you need it: this link will not open again.');
    el('file').hidden = false;
    el('save').focus();
  };

  const open = async () => {
    say('Opening');
    let res;
    try {
      res = await fetch('/v1/share/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: link[1] }), signal: AbortSignal.timeout(120000) });
    } catch {
      return say('Could not reach the server. Check your internet connection and try again.');
    }
    if (res.status === 404) return end('This link does not work any more', 'It was opened before, or it is older than 24 hours. The ' + what + ' has been deleted. Ask for a new link if you still need it.');
    if (res.status === 429) return say('Too many tries. Wait a minute and try again.');
    if (!res.ok) return say('The server had a problem. Try again in a moment.');
    let box;
    try {
      box = bytes((await res.json()).box);
    } catch {
      return end('The ' + what + ' did not arrive', 'The connection was lost on the way, and the link works only once. Ask for a new link.');
    }
    try {
      const text = await decrypt(box, 'clipply/v1/share').catch(() => null);
      if (text) showText(text);
      else showFile(await decrypt(box, 'clipply/v1/share-file'));
    } catch {
      end('The ' + what + ' cannot be read', 'The link was changed on its way to you, and it works only once. Ask for a new link.');
    }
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
<title>Shared with you · Clipply</title>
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
<div id="file" hidden>
<p id="name"></p>
<img id="image" alt="" hidden>
<audio id="audio" controls hidden></audio>
<p><a id="save" class="button">Save file</a></p>
</div>
<p id="status" role="status" class="muted"></p>
<p class="muted">Sent with Clipply. What is shared is encrypted, and the server cannot read it.</p>
</main>
<script>${SCRIPT}</script>
</body>
</html>
`;

const sha256 = (source: string): string => `'sha256-${createHash('sha256').update(source).digest('base64')}'`;

/** Only this page's own style and script run, and it talks to this server only. `blob:` is what the page itself decrypted. */
export const SHARE_PAGE_CSP = `default-src 'none'; style-src ${sha256(STYLE)}; script-src ${sha256(SCRIPT)}; connect-src 'self'; img-src blob:; media-src blob:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'`;
