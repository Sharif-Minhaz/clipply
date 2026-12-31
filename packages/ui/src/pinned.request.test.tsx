/** "A pinned clip shouldn't auto clear": what a person sees of it, tested from the owner's request alone. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ClipView, ListFilter } from '@clipply/sync-engine';
import { matchesFilter, withFlags } from '@clipply/sync-engine/flags';

import { ClipList, ClipplyProvider, ItemViewer, TrashPanel, type ClipplyClient } from './index';

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const TIMER = /deletes? itself|^keep it$/i;

let clips: ClipView[];
let client: ClipplyClient;

function add(id: string, preview: string, meta: Partial<ClipView['meta']> = {}): ClipView {
  const clip: ClipView = {
    id, preview, hasThumb: false,
    meta: { kind: 'text', mime: 'text/plain', createdAt: Date.now() - 30 * DAY, originDeviceId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', size: 12, contentHash: '0'.repeat(64), favorite: false, pinned: false, ...meta },
  };
  clips.push(clip);
  return clip;
}

beforeEach(() => {
  clips = [];
  const listeners = new Set<() => void>();
  const fake: Partial<ClipplyClient> = {
    list: async (f: ListFilter) => {
      const items = clips.filter((v) => matchesFilter(v.meta, f, Date.now()));
      return { items, total: items.length };
    },
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    readThumb: async () => null,
    readBody: async () => new TextEncoder().encode('door code'),
    linkPreview: async () => null,
    imageText: async () => null,
    copyImageTypes: [],
    setFlags: async (id, flags) => {
      clips = clips.map((v) => (v.id === id ? { ...v, meta: withFlags(v.meta, flags) } : v));
      listeners.forEach((l) => l());
    },
  };
  client = fake as ClipplyClient;
});
afterEach(cleanup);

const card = async (text: string) => within((await screen.findByText(text)).closest('article')!);
/** The entries about a timer in the More menu that `inside` has. */
async function timerEntries(user: ReturnType<typeof userEvent.setup>, inside: Pick<typeof screen, 'getByRole'>): Promise<string[]> {
  await user.click(inside.getByRole('button', { name: 'More' }));
  const all = screen.getAllByRole('menuitem').map((i) => i.textContent!.trim());
  await user.keyboard('{Escape}');
  await waitFor(() => expect(screen.queryByRole('menuitem')).toBeNull());
  return all.filter((t) => TIMER.test(t));
}

describe('a pinned clip', () => {
  it('offers no timer in the list, and does not say that it deletes itself, even if it was stored with one', async () => {
    add('plain', 'plain');
    add('star', 'starred', { favorite: true });
    add('pin', 'pinned long ago', { pinned: true });
    add('soon', 'starred with a timer', { favorite: true, expiresAt: Date.now() + HOUR });
    add('past', 'pinned with an old timer', { pinned: true, expiresAt: Date.now() - DAY });
    const user = userEvent.setup();
    render(<ClipplyProvider client={client}><ClipList filter={{}} /></ClipplyProvider>);
    expect(await timerEntries(user, await card('plain'))).toHaveLength(1);
    for (const text of ['starred', 'pinned long ago', 'starred with a timer', 'pinned with an old timer']) {
      expect(await timerEntries(user, await card(text)), text).toEqual([]);
    }
    expect(screen.queryByText(/^Deletes/)).toBeNull();
  });

  it.each([['starred', { favorite: true }], ['pinned long ago', { pinned: true }]])('offers no timer in the viewer either: %s', async (_, flags) => {
    const user = userEvent.setup();
    render(<ClipplyProvider client={client}><ItemViewer item={add('c', 'door code', { ...flags, expiresAt: Date.now() + HOUR })} onClose={() => {}} /></ClipplyProvider>);
    expect(await timerEntries(user, screen)).toEqual([]);
    expect(screen.getByRole('dialog').textContent).not.toMatch(/deletes in/i);
  });

  it('that is deleted by hand goes 7 days later, not when its old timer says', async () => {
    add('c', 'door code', { favorite: true, trashedAt: Date.now() - HOUR, expiresAt: Date.now() + 3 * HOUR + 60_000 });
    render(<ClipplyProvider client={client}><TrashPanel /></ClipplyProvider>);
    await screen.findByText('door code');
    expect(document.body.textContent).toMatch(/in 7 days/);
    expect(document.body.textContent).not.toMatch(/in 3 hours/);
  });
});

it('starring a clip takes its timer away, and taking the star off offers a new one', async () => {
  add('c', 'door code', { expiresAt: Date.now() + HOUR + 60_000 });
  const user = userEvent.setup();
  render(<ClipplyProvider client={client}><ClipList filter={{}} /></ClipplyProvider>);
  expect(await screen.findByText(/^Deletes in/)).toBeTruthy();
  await user.click((await card('door code')).getByRole('button', { name: 'Favorite' }));
  await waitFor(() => expect(screen.queryByText(/^Deletes/)).toBeNull());
  expect(await timerEntries(user, await card('door code'))).toEqual([]);

  await user.click((await card('door code')).getByRole('button', { name: /avorite/ }));
  await waitFor(() => expect(clips[0]!.meta.favorite).toBe(false));
  expect(await timerEntries(user, await card('door code'))).toEqual(['Delete itself after…']);
  expect(screen.queryByText(/^Deletes/)).toBeNull();
});
