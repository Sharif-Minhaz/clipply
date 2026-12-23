import { expect, it } from 'vitest';
import type { ClipView, ListFilter } from '@clipply/sync-engine';
import { matchesFilter } from '@clipply/sync-engine/flags';

import { widgetItems } from './widget';

const clip = (id: string, text: string, meta: Partial<ClipView['meta']> = {}): ClipView => ({
  id, preview: text.slice(0, 500), hasThumb: false,
  meta: { kind: 'text', mime: 'text/plain', createdAt: 1, originDeviceId: 'd', size: text.length, contentHash: id, favorite: false, pinned: false, ...meta },
});

it('gives the widget latest clips and snippets, without those it must not show', async () => {
  const clips = [
    clip('code', 'sign-in 493201', { expiresAt: Date.now() + 60_000 }),
    clip('note', ' buy milk '),
    clip('long', 'x'.repeat(10_001)),
    clip('img', '', { kind: 'image' }),
    clip('addr', '221B Baker Street', { snippet: true, favorite: true, title: 'Office' }),
    clip('reply', 'Hi {name}', { snippet: true, favorite: true }),
  ];
  const library = {
    page: (f: ListFilter = {}) => {
      const items = clips.filter((c) => matchesFilter(c.meta, f, Date.now()));
      return { items, total: items.length };
    },
    plainText: async (id: string) => clips.find((c) => c.id === id)!.preview,
  };
  expect(await widgetItems(library)).toEqual([
    { label: 'Latest' },
    { id: 'note', text: ' buy milk ', label: 'buy milk' },
    { label: 'Snippets' },
    { id: 'addr', text: '221B Baker Street', label: 'Office' },
  ]);
  clips.length = 0;
  expect(await widgetItems(library)).toEqual([]);
});
