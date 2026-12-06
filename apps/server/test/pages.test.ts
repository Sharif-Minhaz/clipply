import { describe, expect, it } from 'vitest';

import { pageOverrides, renderPages, REPO_URL } from '../scripts/pages.mjs';

const html = (pages: Map<string, string | Buffer>, file: string): string => {
  const page = pages.get(file);
  if (typeof page !== 'string') throw new Error(`no page ${file}`);
  return page;
};

describe('static website', () => {
  it('renders every page with its title and no leftover placeholders', () => {
    const pages = renderPages({ contactEmail: 'help@example.com' });
    expect([...pages.keys()].sort()).toEqual(['icon.png', 'index.html', 'privacy.html', 'style.css', 'support.html', 'terms.html']);
    for (const file of ['index.html', 'privacy.html', 'support.html', 'terms.html']) {
      const page = html(pages, file);
      expect(page).toMatch(/^<!doctype html>/);
      expect(page).not.toMatch(/\{\{|<!-- (title|description):/);
      expect(page).toMatch(/<title>[^<]+Clipply|<title>Clipply/);
    }
    expect(html(pages, 'privacy.html')).toContain('<a href="mailto:help@example.com">help@example.com</a>');
    expect(html(pages, 'support.html')).toContain('id="delete-account"');
  });

  it('falls back to GitHub issues without a contact email, and rejects a malformed one', () => {
    expect(html(renderPages(), 'privacy.html')).toContain(`<a href="${REPO_URL}/issues">GitHub issues</a>`);
    expect(() => renderPages({ contactEmail: 'x" onclick="y' })).toThrow(/not an email/);
  });

  it('links only to pages that exist', () => {
    const pages = renderPages();
    const overrides = pageOverrides(pages);
    expect(overrides).toEqual({ 'privacy.html': { path: 'privacy' }, 'support.html': { path: 'support' }, 'terms.html': { path: 'terms' } });
    const served = new Set(['/', '/style.css', '/icon.png', ...Object.values(overrides).map((o) => `/${o.path}`)]);
    for (const file of ['index.html', 'privacy.html', 'support.html', 'terms.html']) {
      for (const [, href] of html(pages, file).matchAll(/(?:href|src)="(\/[^"#]*)/g)) expect(served).toContain(href);
    }
  });
});
