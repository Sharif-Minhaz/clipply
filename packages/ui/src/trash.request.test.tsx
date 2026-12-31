/** The trash screen, tested from the owner's request alone. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ClipKind } from '@clipply/shared-schemas';
import type { ClipView, ListFilter } from '@clipply/sync-engine';
import { matchesFilter } from '@clipply/sync-engine/flags';

import { ClipList, ClipplyProvider, StoragePanel, TrashPanel, type ClipplyClient } from './index';

const DAY = 86_400_000;
const HOUR = 3_600_000;

let clips: ClipView[];
let client: ClipplyClient;
let confirm: ReturnType<typeof vi.fn<(message?: string) => boolean>>;

/** In-memory stand-in for the platform, with only what these screens need. */
function fakeClient(): ClipplyClient {
  const listeners = new Set<() => void>();
  const change = (next: ClipView[]): void => {
    clips = next;
    listeners.forEach((l) => l());
  };
  const inTrash = (v: ClipView): boolean => v.meta.trashedAt !== undefined;
  const fake: Partial<ClipplyClient> = {
    list: async (f: ListFilter) => {
      const all = clips.filter((v) => matchesFilter(v.meta, f, Date.now()));
      const from = f.offset ?? 0;
      return { items: all.slice(from, f.limit ? from + f.limit : undefined), total: all.length };
    },
    subscribe: (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    readThumb: async () => Uint8Array.of(1),
    linkPreview: async () => null,
    storage: async () => ({ count: 1, bytes: 1, kept: 0, byKind: { text: { count: 1, bytes: 1 } }, trash: { count: 0, bytes: 0 } }),
    clear: vi.fn(async () => 1),
    remove: vi.fn(async (ids: readonly string[]) => change(clips.map((v) => (ids.includes(v.id) ? { ...v, meta: { ...v.meta, trashedAt: Date.now() } } : v)))),
    restore: vi.fn(async (ids: readonly string[]) => change(clips.map((v) => {
      const { trashedAt: _, ...meta } = v.meta;
      return ids.includes(v.id) ? { ...v, meta } : v;
    }))),
    removeForGood: vi.fn(async (ids: readonly string[]) => change(clips.filter((v) => !ids.includes(v.id)))),
    emptyTrash: vi.fn(async () => {
      const count = clips.filter(inTrash).length;
      change(clips.filter((v) => !inTrash(v)));
      return count;
    }),
  };
  return fake as ClipplyClient;
}

/** `trashedAgo`: how long the clip has been in the trash; left out, it is in the history. */
function add(id: string, preview: string, over: Partial<ClipView['meta']> & { trashedAgo?: number } = {}): void {
  const { trashedAgo, ...meta } = over;
  const kind: ClipKind = meta.kind ?? 'text';
  clips.push({
    id, preview, hasThumb: kind === 'image',
    meta: {
      kind, mime: 'text/plain', createdAt: Date.now() - 30 * DAY, originDeviceId: '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b', size: 2048, contentHash: '0'.repeat(64), favorite: false, pinned: false,
      ...(trashedAgo === undefined ? {} : { trashedAt: Date.now() - trashedAgo }), ...meta,
    },
  });
}

beforeEach(() => {
  clips = [];
  client = fakeClient();
  confirm = vi.fn<(message?: string) => boolean>(() => true);
  vi.stubGlobal('confirm', confirm);
  URL.createObjectURL = vi.fn(() => 'blob:thumb');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const show = (over: Partial<ClipplyClient> = {}) => render(<ClipplyProvider client={{ ...client, ...over }}><TrashPanel /></ClipplyProvider>);

/** The part of the screen that belongs to one clip: the largest one around it with a single "Restore". */
function rowOf(inside: HTMLElement): HTMLElement {
  let row: HTMLElement | null = inside;
  while (row && within(row).queryAllByRole('button', { name: 'Restore' }).length === 0) row = row.parentElement;
  expect(within(row!).getAllByRole('button', { name: 'Restore' })).toHaveLength(1);
  return row!;
}

describe('opening the trash', () => {
  it('shows what is in it: preview or thumbnail, kind, size and when each clip deletes itself', async () => {
    add('live', 'still in the history');
    add('link', 'https://clipply.dev', { kind: 'url', trashedAgo: 2 * DAY - HOUR });
    add('own', 'code 118 204', { size: 12, trashedAgo: HOUR, expiresAt: Date.now() + 3 * HOUR + 60_000 });
    add('img', '', { kind: 'image', mime: 'image/png', size: 5 * 1024 * 1024, trashedAgo: 4 * DAY - HOUR });
    show();
    const link = rowOf(await screen.findByText('https://clipply.dev'));
    expect(link.textContent).toContain('2.0 KB');
    expect(link.textContent).toMatch(/in 5 days/);
    expect(link.innerHTML).toMatch(/link/i);
    const own = rowOf(screen.getByText('code 118 204'));
    expect(own.textContent).toContain('12 B');
    expect(own.textContent).toMatch(/in 3 hours/);
    const image = await waitFor(() => {
      const img = document.querySelector<HTMLElement>('img[src="blob:thumb"]');
      expect(img).not.toBeNull();
      return rowOf(img!);
    });
    expect(image.textContent).toContain('5.0 MB');
    expect(image.textContent).toMatch(/in 3 days/);
    expect(image.innerHTML).toMatch(/image/i);
    expect(screen.queryByText('still in the history')).toBeNull();
  });

  it('lets a person reach every clip of a full trash', async () => {
    for (let i = 0; i < 230; i++) add(`c${i}`, `clip no ${i}.`, { trashedAgo: HOUR });
    const user = userEvent.setup();
    show();
    await screen.findByText('clip no 0.');
    const seen = new Set<string>();
    for (let page = 0; page < 30; page++) {
      for (const el of screen.queryAllByText(/^clip no \d+\.$/)) seen.add(el.textContent!);
      const next = screen.queryAllByRole<HTMLButtonElement>('button', { name: /next|more/i }).find((b) => !b.disabled);
      if (seen.size === 230 || !next) break;
      const before = document.body.textContent;
      await user.click(next);
      await waitFor(() => expect(document.body.textContent).not.toBe(before));
    }
    expect(seen.size).toBe(230);
  });

  it('gets a clip deleted in the history, and gives it back', async () => {
    add('a', 'grocery list');
    const user = userEvent.setup();
    render(
      <ClipplyProvider client={client}>
        <section aria-label="History"><ClipList filter={{}} /></section>
        <section aria-label="Trash"><TrashPanel /></section>
      </ClipplyProvider>,
    );
    const history = within(screen.getByRole('region', { name: 'History' }));
    const trash = within(screen.getByRole('region', { name: 'Trash' }));
    await user.click(within((await history.findByText('grocery list')).closest('article')!).getByRole('button', { name: 'Delete' }));
    window.dispatchEvent(new Event('pagehide')); // the time to undo is over
    expect(await trash.findByText('grocery list')).toBeTruthy();
    expect(history.queryByText('grocery list')).toBeNull();
    await user.click(trash.getByRole('button', { name: 'Restore' }));
    expect(await history.findByText('grocery list')).toBeTruthy();
    await waitFor(() => expect(trash.queryByText('grocery list')).toBeNull());
    expect(confirm).not.toHaveBeenCalled();
  });
});

describe('the buttons', () => {
  beforeEach(() => {
    add('a', 'first', { trashedAgo: HOUR });
    add('b', 'second', { trashedAgo: 2 * HOUR });
  });
  const button = async (text: string, name: string) => within(rowOf(await screen.findByText(text))).getByRole('button', { name });

  it('"Restore" takes only that clip out, without asking', async () => {
    show();
    await userEvent.click(await button('second', 'Restore'));
    await waitFor(() => expect(screen.queryByText('second')).toBeNull());
    expect(client.restore).toHaveBeenCalledExactlyOnceWith(['b']);
    expect(client.removeForGood).not.toHaveBeenCalled();
    expect(confirm).not.toHaveBeenCalled();
    expect(screen.getByText('first')).toBeTruthy();
  });

  it('"Delete for good" asks first, does nothing on no, and deletes only that clip on yes', async () => {
    show();
    confirm.mockReturnValueOnce(false);
    await userEvent.click(await button('second', 'Delete for good'));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(client.removeForGood).not.toHaveBeenCalled();
    expect(screen.getByText('second')).toBeTruthy();

    await userEvent.click(await button('second', 'Delete for good'));
    await waitFor(() => expect(screen.queryByText('second')).toBeNull());
    expect(confirm).toHaveBeenCalledTimes(2);
    expect(client.removeForGood).toHaveBeenCalledExactlyOnceWith(['b']);
    expect(client.remove).not.toHaveBeenCalled();
    expect(screen.getByText('first')).toBeTruthy();
  });

  it('"Empty trash" asks first, does nothing on no, and leaves nothing to empty on yes', async () => {
    show();
    await screen.findByText('first');
    confirm.mockReturnValueOnce(false);
    await userEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(client.emptyTrash).not.toHaveBeenCalled();
    expect(screen.getByText('second')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: 'Empty trash' }));
    await waitFor(() => expect(screen.queryByText('first')).toBeNull());
    expect(client.emptyTrash).toHaveBeenCalledTimes(1);
    expect(screen.queryAllByRole<HTMLButtonElement>('button', { name: 'Empty trash' }).every((b) => b.disabled)).toBe(true);
  });

  it.each([['Restore', 'restore'], ['Delete for good', 'removeForGood'], ['Empty trash', 'emptyTrash']] as const)('"%s" says so when it fails, and the clip is still there', async (name, method) => {
    show({ [method]: async () => Promise.reject(new Error('disk full')) });
    const target = name === 'Empty trash' ? (await screen.findByText('first'), screen.getByRole('button', { name })) : await button('first', name);
    await userEvent.click(target);
    expect(await screen.findByText(/disk full/)).toBeTruthy();
    expect(await screen.findByText('first')).toBeTruthy();
  });
});

it('"Clear history" does not tell a person that it cannot be undone', async () => {
  render(<ClipplyProvider client={client}><StoragePanel /></ClipplyProvider>);
  await userEvent.click(await screen.findByRole('button', { name: 'Clear history' }));
  expect(client.clear).toHaveBeenCalledTimes(1);
  expect(confirm.mock.calls[0]![0]).not.toMatch(/cannot be undone/i);
});
