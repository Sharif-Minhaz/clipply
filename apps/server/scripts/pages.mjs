// Static website (landing, privacy policy, terms, support) served by Vercel next to the API, from the
// same deployment: store listings link to <api host>/privacy. Sources are in ../pages: each page is an
// HTML fragment wrapped in layout.html. build-vercel.mjs writes the result to .vercel/output/static.
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pagesDir = join(root, 'pages');
const iconPath = join(root, '..', 'desktop', 'resources', 'icons', '256x256.png');

export const REPO_URL = 'https://github.com/Sharif-Minhaz/clipply';

const escapeHtml = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

/** `<!-- key: value -->` header lines at the top of a page fragment. */
function header(src, key) {
  const value = new RegExp(`^<!-- ${key}: (.+?) -->$`, 'm').exec(src)?.[1];
  if (!value) throw new Error(`page is missing its <!-- ${key}: … --> line`);
  return value;
}

/**
 * Renders every page. `contactEmail` (CONTACT_EMAIL at build time) is where privacy and deletion requests
 * go; without one, pages point at GitHub issues, which store reviewers accept less readily.
 * @param {{ contactEmail?: string }} [options]
 * @returns {Map<string, string | Buffer>} output path (relative to the static root) → content
 */
export function renderPages({ contactEmail } = {}) {
  const email = contactEmail?.trim();
  if (email && !/^[^\s@<>"]+@[^\s@<>"]+\.[^\s@<>"]+$/.test(email)) throw new Error(`CONTACT_EMAIL is not an email address: ${email}`);
  const contact = email
    ? `<a href="mailto:${escapeHtml(email)}">${escapeHtml(email)}</a>`
    : `<a href="${REPO_URL}/issues">GitHub issues</a>`;
  const fill = (s) => s.replaceAll('{{CONTACT}}', () => contact).replaceAll('{{REPO}}', REPO_URL);

  const layout = readFileSync(join(pagesDir, 'layout.html'), 'utf8');
  const out = new Map();
  for (const file of readdirSync(pagesDir).filter((f) => f.endsWith('.html') && f !== 'layout.html').sort()) {
    const src = readFileSync(join(pagesDir, file), 'utf8');
    const body = src.replace(/^<!-- \w+: .+ -->\n/gm, '').trim();
    const html = layout
      // Function replacers: a string replacement would expand `$&`-style patterns in the content.
      .replace('{{TITLE}}', () => escapeHtml(header(src, 'title')))
      .replace('{{DESCRIPTION}}', () => escapeHtml(header(src, 'description')))
      .replace('{{BODY}}', () => body);
    out.set(file, fill(html));
  }
  out.set('style.css', readFileSync(join(pagesDir, 'style.css'), 'utf8'));
  out.set('icon.png', readFileSync(iconPath));
  return out;
}

/** Clean URLs: /privacy serves privacy.html (index.html is already served at /). */
export function pageOverrides(files) {
  return Object.fromEntries(
    [...files.keys()].filter((f) => f.endsWith('.html') && f !== 'index.html').map((f) => [f, { path: f.slice(0, -'.html'.length) }]),
  );
}
