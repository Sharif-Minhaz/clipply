import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef, useState } from 'react';
import type { ClipView, ListFilter } from '@clipply/sync-engine';
import { matchesFilter, withFlags } from '@clipply/sync-engine/flags';
import type { ClipKind } from '@clipply/shared-schemas';

import { Plus } from 'lucide-react';
import jsQR from 'jsqr';
import { blanksIn, fillBlanks } from './blanks';
import { optimistic, UNDO_MS } from './optimistic';
import { MAX_QR_BYTES, qrPath } from './qrCode';
import { AddClip, ClipList, ClipplyProvider, formatBytes, formatRelative, ItemViewer, KindFilter, LockScreen, MEDIA_KINDS, ScrollToTop, SearchBar, UndoDelete, type ClipplyClient } from './index';

const DEVICE = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

/** In-memory stand-in for the platform client; the real engine is covered by sync-engine tests. */
class FakeLibrary {
  items: ClipView[] = [];
  private listeners = new Set<() => void>();

  add(id: string, preview: string, kind: ClipKind, createdAt: number): void {
    this.items.unshift({
      id, preview, hasThumb: false,
      meta: { kind, mime: 'text/plain', createdAt, originDeviceId: DEVICE, size: preview.length, contentHash: '0'.repeat(64), favorite: false, pinned: false },
    });
  }

  list(f: ListFilter = {}): ClipView[] {
    const q = f.query?.toLowerCase();
    return this.items.filter((i) => matchesFilter(i.meta, f, Date.now()) && (!q || `${i.meta.title ?? ''} ${i.preview}`.toLowerCase().includes(q)));
  }

  client(copy = vi.fn(async () => {})): ClipplyClient {
    const emit = (): void => this.listeners.forEach((l) => l());
    return {
      list: async (f) => {
        const all = this.list(f);
        const from = f.offset ?? 0;
        return { items: f.limit ? all.slice(from, from + f.limit) : all.slice(from), total: all.length };
      },
      subscribe: (cb) => {
        this.listeners.add(cb);
        return () => this.listeners.delete(cb);
      },
      readThumb: async () => null,
      readBody: async (id) => new TextEncoder().encode(this.items.find((i) => i.id === id)?.preview ?? ''),
      openUrl: vi.fn(async () => {}),
      openLink: vi.fn(async () => {}),
      recognizeImage: vi.fn(async () => ''),
      editText: async (id, text) => {
        this.items = this.items.map((i) => (i.id === id ? { ...i, preview: text } : i));
        emit();
      },
      copy,
      copyText: vi.fn(async () => {}),
      shareClip: async () => ({ url: 'https://clipply.example.com/v1/share#id.key', expiresAt: 0 }),
      pasteInOrder: vi.fn(async (ids: readonly string[]) => `1 of ${ids.length} copied.`),
      copyImageTypes: ['image/png'],
      copyImage: vi.fn(async () => {}),
      recognizeText: vi.fn(async () => ''),
      imageText: vi.fn(async () => null),
      similarTexts: async () => [],
      setFlags: async (id, flags) => {
        this.items = this.items.map((i) => (i.id === id ? { ...i, meta: withFlags(i.meta, flags) } : i));
        emit();
      },
      remove: async (ids) => {
        this.items = this.items.filter((i) => !ids.includes(i.id));
        emit();
      },
      saveFile: async () => true,
      saveBytes: async () => true,
      add: async () => ({ duplicate: false }),
      linkPreview: async () => null,
      storage: async () => ({ count: this.items.length, bytes: 0, kept: 0, byKind: {}, trash: { count: 0, bytes: 0 } }),
      clear: async () => 0,
      restore: async () => {},
      removeForGood: async () => {},
      emptyTrash: async () => 0,
    };
  }
}

function Screen() {
  const [query, setQuery] = useState('');
  const [kinds, setKinds] = useState<ClipKind[]>([]);
  const filter: ListFilter = { ...(query ? { query } : {}), ...(kinds.length ? { kinds } : {}) };
  return (
    <>
      <SearchBar value={query} onChange={setQuery} />
      <KindFilter value={kinds} onChange={setKinds} />
      <ClipList filter={filter} deviceNames={{ [DEVICE]: 'Laptop' }} />
    </>
  );
}

let lib: FakeLibrary;
beforeEach(() => {
  lib = new FakeLibrary();
  lib.add('a', 'grocery list', 'text', Date.now() - 121_000);
  lib.add('b', 'https://clipply.dev', 'url', Date.now() - 120_000);
});
afterEach(cleanup);

/** Deletes waiting for an undo happen now. */
const leaveApp = (): void => void window.dispatchEvent(new Event('pagehide'));

describe('undo delete', () => {
  afterEach(() => vi.useRealTimers());
  const shown = async (client: ClipplyClient) => (await client.list({})).items.map((v) => v.id);

  it('hides a clip at once, brings it back untouched, and deletes for good when the time is up', async () => {
    vi.useFakeTimers();
    const base = lib.client();
    const remove = vi.spyOn(base, 'remove');
    const client = optimistic(base);
    client.removeWithUndo(['a']);
    expect(await shown(client)).toEqual(['b']);
    expect(client.removal()).toEqual({ count: 1 });
    client.undoRemove();
    await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
    expect(await shown(client)).toEqual(['b', 'a']);
    expect(remove).not.toHaveBeenCalled();

    client.removeWithUndo(['a']);
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    client.removeWithUndo(['b']); // joins the first, and both get the full time
    expect(client.removal()).toEqual({ count: 2 });
    await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
    expect(remove).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(remove).toHaveBeenCalledExactlyOnceWith(['a', 'b']);
    expect(client.removal()).toBeNull();
    expect(await shown(client)).toEqual([]);
  });

  it('keeps a clip that was copied again meanwhile, even with no list on screen', async () => {
    vi.useFakeTimers();
    const base = lib.client();
    const remove = vi.spyOn(base, 'remove');
    const client = optimistic(base);
    client.removeWithUndo(['a', 'b']);
    lib.items.find((i) => i.id === 'a')!.meta.createdAt = Date.now() + 5;
    await vi.advanceTimersByTimeAsync(UNDO_MS);
    expect(remove).toHaveBeenCalledExactlyOnceWith(['b']);
    expect(await shown(client)).toEqual(['a']);
  });

  it('says so and shows the clip again when the delete fails', async () => {
    const client = optimistic({ ...lib.client(), remove: async () => { throw new Error('disk full'); } });
    client.removeWithUndo(['a']);
    client.flushRemovals();
    await waitFor(() => expect(client.removal()).toEqual({ count: 1, error: 'disk full' }));
    expect(await shown(client)).toEqual(['b', 'a']);
    client.undoRemove();
    expect(client.removal()).toBeNull();
  });

  it('offers undo after deleting a card and several selected ones', async () => {
    const user = userEvent.setup();
    render(<ClipplyProvider client={lib.client()}><Screen /><UndoDelete className="" /></ClipplyProvider>);
    await user.click(within((await screen.findByText('grocery list')).closest('article')!).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    expect(screen.getByRole('status').textContent).toContain('Clip moved to the trash');
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('button', { name: 'Select text item' }));
    await user.click(screen.getByRole('button', { name: 'Select link item' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    expect(await screen.findByText('2 clips moved to the trash')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
  });
});

describe('snippets with blanks', () => {
  it('finds names in any script, once each, and leaves code and empty ones alone', () => {
    expect(blanksIn('Hi {name}, {order no}. {নাম} { name } {} {0} {"a": 1} {a;b}')).toEqual(['name', 'order no', 'নাম']);
    expect(fillBlanks('{a} {b} { a }', new Map([['a', '$& {b}']]))).toBe('$& {b} {b} $& {b}');
  });

  it('asks for the blanks, copies the filled text, and copies nothing when cancelled', async () => {
    const user = userEvent.setup();
    lib.add('s', 'Hi {name}, order {number} is ready', 'text', 5_000);
    Object.assign(lib.items.find((i) => i.id === 's')!.meta, { snippet: true, favorite: true });
    const client: ClipplyClient = { ...lib.client(), readBody: async () => new TextEncoder().encode('Hi {name}, order {number} is ready') };
    const copy = vi.spyOn(client, 'copy');
    render(<ClipplyProvider client={client}><ClipList filter={{ snippet: true }} /></ClipplyProvider>);
    await user.click(await screen.findByRole('button', { name: 'Copy text item' }));
    await user.type(await screen.findByLabelText('name'), 'Maya');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(screen.queryByText('Copied')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Copy text item' }));
    await user.type(await screen.findByLabelText('name'), 'Maya{Enter}');
    await waitFor(() => expect(client.copyText).toHaveBeenCalledExactlyOnceWith('Hi Maya, order {number} is ready'));
    expect(copy).not.toHaveBeenCalled();
  });
});

describe('QR code of a clip', () => {
  it('is readable by a scanner, in any script', () => {
    for (const text of ['https://example.com/a?b=1', 'আমার সোনার বাংলা ☕', 'x'.repeat(MAX_QR_BYTES)]) {
      const { d, n } = qrPath(text, 'L');
      const scale = 4;
      const w = (n + 8) * scale;
      const px = new Uint8ClampedArray(w * w * 4).fill(255);
      for (const [, c, r] of d.matchAll(/M(\d+) (\d+)h/g)) {
        for (let y = 0; y < scale; y++) for (let x = 0; x < scale; x++) {
          const i = (((Number(r) + 4) * scale + y) * w + (Number(c) + 4) * scale + x) * 4;
          px[i] = px[i + 1] = px[i + 2] = 0;
        }
      }
      expect(jsQR(px, w, w)?.data).toBe(text);
    }
  });

  it('opens from the menu, and says when the text is too long', async () => {
    const user = userEvent.setup();
    let body = 'grocery list';
    const client: ClipplyClient = { ...lib.client(), readBody: async () => new TextEncoder().encode(body) };
    render(<ClipplyProvider client={client}><Screen /></ClipplyProvider>);
    const open = async () => {
      await user.click(within((await screen.findByText('grocery list')).closest('article')!).getByRole('button', { name: 'More' }));
      await user.click(screen.getByRole('menuitem', { name: 'Show as QR code' }));
    };
    await open();
    expect(await screen.findByRole('img', { name: 'QR code of this clip' })).toBeTruthy();
    await user.keyboard('{Escape}');
    body = 'অ'.repeat(400);
    await open();
    expect(await screen.findByText(/too long for a QR code/)).toBeTruthy();
  });
});

describe('secret link of a clip', () => {
  const open = async (user: ReturnType<typeof userEvent.setup>, over: Partial<ClipplyClient>) => {
    render(<ClipplyProvider client={{ ...lib.client(), ...over }}><Screen /></ClipplyProvider>);
    await user.click(within((await screen.findByText('grocery list')).closest('article')!).getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Share as secret link' }));
    return within(screen.getByRole('dialog', { name: 'Secret link' }));
  };

  it('shows the link, and copies it only when asked', async () => {
    const user = userEvent.setup();
    const copyText = vi.fn(async () => {});
    const dialog = await open(user, { copyText });
    expect((await dialog.findByLabelText<HTMLInputElement>('Secret link')).value).toBe('https://clipply.example.com/v1/share#id.key');
    expect(copyText).not.toHaveBeenCalled();
    await user.click(dialog.getByRole('button', { name: 'Copy link' }));
    expect(copyText).toHaveBeenCalledExactlyOnceWith('https://clipply.example.com/v1/share#id.key');
    expect(await dialog.findByRole('button', { name: 'Copied' })).toBeTruthy();
  });

  it('is there for an image too, and warns that a photo keeps its location', async () => {
    const user = userEvent.setup();
    lib.add('photo', 'beach', 'image', Date.now());
    render(<ClipplyProvider client={lib.client()}><Screen /></ClipplyProvider>);
    await user.click(within((await screen.findAllByRole('article'))[0]!).getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Share as secret link' }));
    const dialog = within(screen.getByRole('dialog', { name: 'Secret link' }));
    expect(await dialog.findByText(/can open the image, once/)).toBeTruthy();
    expect(dialog.getByText(/any location saved in the photo/)).toBeTruthy();
  });

  it('says in plain words why there is no link', async () => {
    const dialog = await open(userEvent.setup(), { shareClip: async () => { throw new Error('POST /v1/share → 429: share_limit'); } });
    expect((await dialog.findByRole('alert')).textContent).toMatch(/50 secret links today/);
    expect(dialog.queryByRole('button', { name: 'Copy link' })).toBeNull();
  });
});

it('the lock screen keeps the app under it out of reach, and gives it back', () => {
  const { rerender } = render(<><button type="button">Behind</button><LockScreen>pin</LockScreen></>);
  const app = screen.getByText('Behind').closest<HTMLElement>('body > *')!;
  expect(app.inert).toBe(true);
  expect(screen.getByRole('dialog', { name: 'Clipply is locked' }).textContent).toContain('pin');
  rerender(<button type="button">Behind</button>);
  expect(app.inert).toBe(false);
});

describe('names, snippets, deletion times, filters and paste in order', () => {
  const card = async (text: string) => (await screen.findByText(text)).closest('article')!;
  const menu = async (user: ReturnType<typeof userEvent.setup>, text: string, item: string) => {
    await user.click(within(await card(text)).getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: item }));
  };

  it('names a clip from its menu, finds it by the name, and takes the name away', async () => {
    const user = userEvent.setup();
    render(<ClipplyProvider client={lib.client()}><Screen /></ClipplyProvider>);
    await menu(user, 'grocery list', 'Name this clip');
    await user.type(within(screen.getByRole('dialog')).getByLabelText('Clip name'), 'Weekend{Enter}');
    expect(await screen.findByText('Weekend')).toBeTruthy();
    expect(screen.queryByRole('dialog')).toBeNull();
    await user.type(screen.getByLabelText('Search clipboard history'), 'weekend');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    await menu(user, 'grocery list', 'Rename');
    await user.clear(screen.getByLabelText('Clip name'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText(/Nothing matches/)).toBeTruthy();
  });

  it('moves text to snippets and back; a snippet has no star and no deletion time', async () => {
    const user = userEvent.setup();
    const client = lib.client();
    render(<ClipplyProvider client={client}><ClipList filter={{ snippet: false }} /><hr /><section aria-label="Snippets"><ClipList filter={{ snippet: true }} emptyText="none yet" /></section></ClipplyProvider>);
    const snippets = screen.getByRole('region', { name: 'Snippets' });
    expect(await within(snippets).findByText('none yet')).toBeTruthy();
    await menu(user, 'grocery list', 'Save as snippet');
    const saved = await within(snippets).findByRole('article');
    expect(screen.getAllByRole('article')).toHaveLength(2);
    expect(within(saved).queryByRole('button', { name: /avorite/ })).toBeNull();
    await user.click(within(saved).getByRole('button', { name: 'More' }));
    expect(screen.queryByRole('menuitem', { name: /Delete itself/ })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Move back to history' }));
    expect(await within(snippets).findByText('none yet')).toBeTruthy();
  });

  it('lets a clip delete itself, says when, and can keep it after all', async () => {
    const user = userEvent.setup();
    const client = lib.client();
    const setFlags = vi.spyOn(client, 'setFlags');
    render(<ClipplyProvider client={client}><Screen /></ClipplyProvider>);
    await menu(user, 'grocery list', 'Delete itself after…');
    await user.click(screen.getByRole('menuitem', { name: '1 hour' }));
    expect(await screen.findByText(/^Deletes in (1 hour|60 minutes)$/)).toBeTruthy();
    expect(setFlags.mock.calls[0]![1].expiresAt! - Date.now()).toBeGreaterThan(59 * 60_000);
    await menu(user, 'grocery list', 'Change when it deletes itself');
    await user.click(screen.getByRole('menuitem', { name: 'Keep it' }));
    await waitFor(() => expect(screen.queryByText(/^Deletes/)).toBeNull());
  });

  it('shows a change made in the open viewer there too, and Escape closes only the menu', async () => {
    const user = userEvent.setup();
    const onClose = vi.fn();
    render(<ClipplyProvider client={lib.client()}><ItemViewer item={lib.list()[1]!} onClose={onClose} /></ClipplyProvider>);
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.keyboard('{Escape}');
    expect(onClose).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'More' }));
    await user.click(screen.getByRole('menuitem', { name: 'Name this clip' }));
    await user.type(screen.getByLabelText('Clip name'), 'Weekend{Enter}');
    expect(screen.getByText('Weekend')).toBeTruthy();
  });

  it('filters by device and day, and keeps the filters in reach when nothing is left', async () => {
    const user = userEvent.setup();
    const phone = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4aff';
    lib.add('old', 'from yesterday', 'text', new Date().setHours(0, 0, 0, 0) - 3_600_000);
    lib.items.find((i) => i.id === 'old')!.meta.originDeviceId = phone;
    // The same phone before it was reinstalled: another id, one entry in the list.
    const before = '0193a1b2-c3d4-7e5f-8a9b-0c1d2e3f4afe';
    lib.add('older', 'before the reinstall', 'text', 1_000);
    lib.items.find((i) => i.id === 'older')!.meta.originDeviceId = before;
    render(<ClipplyProvider client={lib.client()}><ClipList filter={{}} deviceNames={{ [phone]: 'Pixel', [before]: 'Pixel' }} /></ClipplyProvider>);
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(4));
    expect(within(screen.getByLabelText('Copied on')).getAllByRole('option').map((o) => o.textContent)).toEqual(['All devices', 'This device', 'Pixel']);
    await user.selectOptions(screen.getByLabelText('Copied on'), 'Pixel');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
    await user.selectOptions(screen.getByLabelText('Copied when'), 'Yesterday');
    expect(await screen.findByText('from yesterday')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Copied on'), 'This device');
    expect(await screen.findByText('No clips from that device or time.')).toBeTruthy();
    await user.selectOptions(screen.getByLabelText('Copied when'), 'Any time');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(2));
  });

  it('pastes the selected texts in the order they were picked, and says how to go on', async () => {
    const user = userEvent.setup();
    const client = lib.client();
    render(<ClipplyProvider client={client}><Screen /></ClipplyProvider>);
    await user.click(await screen.findByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('button', { name: 'Select text item' }));
    expect((screen.getByRole('button', { name: 'Paste 1 in order' }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: 'Select link item' }));
    vi.mocked(client.pasteInOrder).mockRejectedValueOnce(new Error('Allow notifications first'));
    await user.click(screen.getByRole('button', { name: 'Paste 2 in order' }));
    expect((await screen.findByRole('alert')).textContent).toBe('Allow notifications first');
    await user.click(screen.getByRole('button', { name: 'Paste 2 in order' }));
    expect(client.pasteInOrder).toHaveBeenLastCalledWith(['a', 'b']);
    expect(await screen.findByText('1 of 2 copied.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Select' })).toBeTruthy();
  });

  it('writes a snippet with a name', async () => {
    const user = userEvent.setup();
    const client = lib.client();
    const add = vi.spyOn(client, 'add');
    render(<ClipplyProvider client={client}><AddClip snippet /></ClipplyProvider>);
    await user.click(screen.getByRole('button', { name: 'Add snippet' }));
    const dialog = screen.getByRole('dialog', { name: 'Add snippet' });
    await user.type(within(dialog).getByLabelText('Snippet name'), 'Sign-off');
    await user.type(within(dialog).getByLabelText('Text to add'), 'Kind regards');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(add).toHaveBeenCalledWith({ type: 'text', text: 'Kind regards', title: 'Sign-off', snippet: true });
  });
});

describe('shared UI', () => {
  it('renders history newest first with kind, time and source device', async () => {
    render(<ClipplyProvider client={lib.client()}><Screen /></ClipplyProvider>);
    const cards = await screen.findAllByRole('article');
    expect(cards.map((c) => c.querySelector('[data-clip-primary]')!.textContent)).toEqual(['https://clipply.dev', 'grocery list']);
    expect(within(cards[0]!).getByTitle('Link')).toBeTruthy();
    expect(within(cards[0]!).getByText('2 minutes ago').parentElement?.textContent).toBe('Laptop · 2 minutes ago');
  });

  it('searches and filters by kind', async () => {
    const user = userEvent.setup();
    render(<ClipplyProvider client={lib.client()}><Screen /></ClipplyProvider>);
    await screen.findAllByRole('article');
    await user.type(screen.getByLabelText('Search clipboard history'), 'grocery');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    await user.clear(screen.getByLabelText('Search clipboard history'));
    const link = within(screen.getByRole('group', { name: 'Filter by type' })).getByRole('button', { name: 'Link' });
    await user.click(link);
    expect(link.getAttribute('aria-pressed')).toBe('true');
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    await user.type(screen.getByLabelText('Search clipboard history'), 'zzz');
    expect(await screen.findByText('Nothing matches “zzz”.')).toBeTruthy();
  });

  it('favorites, copies and deletes through the client and re-renders on change', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(async () => {});
    render(<ClipplyProvider client={lib.client(copy)}><Screen /></ClipplyProvider>);
    const [first] = await screen.findAllByRole('article');
    expect(within(first!).queryByRole('button', { name: 'Pin' })).toBeNull();
    await user.click(within(first!).getByRole('button', { name: 'Favorite' }));
    await waitFor(() => expect(within(screen.getAllByRole('article')[0]!).getByRole('button', { name: 'Unfavorite' }).getAttribute('aria-pressed')).toBe('true'));
    expect(lib.list({ favorite: true })).toHaveLength(1);

    await user.click(within(screen.getAllByRole('article')[0]!).getByRole('button', { name: 'Copy' }));
    expect(copy).toHaveBeenCalledWith(lib.list()[0]!.id);

    await user.click(within(screen.getAllByRole('article')[0]!).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
  });

  it('shows a legacy pinned item as a favorite and clears the pin when unfavorited', async () => {
    const user = userEvent.setup();
    const client = lib.client();
    await client.setFlags(lib.list()[0]!.id, { pinned: true });
    render(<ClipplyProvider client={client}><Screen /></ClipplyProvider>);
    const [first] = await screen.findAllByRole('article');
    await user.click(within(first!).getByRole('button', { name: 'Unfavorite' }));
    await waitFor(() => expect(lib.list({ favorite: true })).toHaveLength(0));
    expect(lib.list()[0]!.meta).toMatchObject({ pinned: false, favorite: false });
  });

  it('shows images and files as a gallery with copy, download, favorite and delete', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(async () => {});
    lib.add('img', '', 'image', Date.now() - 60_000);
    lib.add('doc', '', 'file', Date.now() - 30_000);
    const client = { ...lib.client(copy), saveFile: vi.fn(async () => true) };
    render(<ClipplyProvider client={client}><ClipList filter={{ kinds: MEDIA_KINDS }} layout="grid" /></ClipplyProvider>);
    const tiles = await screen.findAllByRole('article');
    expect(tiles.map((t) => t.getAttribute('aria-label'))).toEqual(['File item', 'Image item']);
    expect(within(tiles[0]!).queryByRole('button', { name: 'Copy' })).toBeNull();

    await user.click(within(tiles[1]!).getByRole('button', { name: 'Copy' }));
    expect(copy).toHaveBeenCalledWith('img');
    await user.click(within(tiles[0]!).getByRole('button', { name: 'Download' }));
    expect(client.saveFile).toHaveBeenCalledWith('doc');
    await user.click(within(tiles[1]!).getByRole('button', { name: 'Favorite' }));
    await waitFor(() => expect(lib.list({ favorite: true }).map((i) => i.id)).toEqual(['img']));

    await user.click(within(screen.getAllByRole('article')[1]!).getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    leaveApp();
    await waitFor(() => expect(lib.list().map((i) => i.id)).not.toContain('img'));
  });

  it('shows an add, delete and favorite at once and rolls each back when the platform fails', async () => {
    const deferred = <T,>() => {
      let resolve!: (v: T) => void;
      let reject!: (e: unknown) => void;
      const promise = new Promise<T>((res, rej) => ((resolve = res), (reject = rej)));
      return { promise, resolve, reject };
    };
    const base = lib.client();
    const slowAdd = deferred<{ duplicate: boolean }>();
    const slowRemove = deferred<void>();
    const slowFlags = deferred<void>();
    const client = optimistic({ ...base, add: () => slowAdd.promise, remove: () => slowRemove.promise, setFlags: () => slowFlags.promise });

    const adding = client.add({ type: 'text', text: 'https://example.com' });
    const [first] = (await client.list({})).items;
    expect(first).toMatchObject({ preview: 'https://example.com', meta: { kind: 'url' } });
    expect(await client.list({})).toMatchObject({ total: 3 });
    expect((await client.list({ kinds: ['text'] })).items).toHaveLength(1);
    // Pending adds lead only the first page.
    expect((await client.list({ offset: 1, limit: 5 })).items.map((v) => v.id)).toEqual(['a']);
    slowAdd.reject(new Error('offline'));
    await expect(adding).rejects.toThrow('offline');
    expect((await client.list({})).items.map((v) => v.id)).toEqual(['b', 'a']);

    const removing = client.remove(['a']);
    expect((await client.list({})).items.map((v) => v.id)).toEqual(['b']);
    slowRemove.reject(new Error('locked'));
    await expect(removing).rejects.toThrow('locked');
    expect((await client.list({})).items.map((v) => v.id)).toEqual(['b', 'a']);

    await base.setFlags('a', { favorite: true });
    const unstarring = client.setFlags('a', { favorite: false });
    expect((await client.list({ favorite: true })).items).toEqual([]);
    slowFlags.reject(new Error('nope'));
    await expect(unstarring).rejects.toThrow('nope');
    expect((await client.list({ favorite: true })).items.map((v) => v.id)).toEqual(['a']);
  });

  it('lists a typed note before the platform finishes storing it', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const base = lib.client();
    const client: ClipplyClient = {
      ...base,
      add: async (input) => {
        await new Promise<void>((r) => (finish = r));
        return base.add(input);
      },
    };
    render(<ClipplyProvider client={client}><ClipList filter={{}} /><AddClip /></ClipplyProvider>);
    await screen.findAllByRole('article');
    await user.click(screen.getByRole('button', { name: 'Add text, image or file' }));
    await user.click(screen.getByRole('menuitem', { name: 'Text' }));
    await user.type(screen.getByLabelText('Text to add'), 'instant note');
    await user.click(screen.getByRole('button', { name: 'Add' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('instant note')).toBeTruthy();
    expect(screen.getByText('Saving…')).toBeTruthy();
    finish();
    await waitFor(() => expect(screen.queryByText('Saving…')).toBeNull());
  });

  it('selects several gallery tiles and deletes them together', async () => {
    const user = userEvent.setup();
    lib.add('img1', '', 'image', Date.now() - 60_000);
    lib.add('img2', '', 'image', Date.now() - 50_000);
    lib.add('doc', '', 'file', Date.now() - 30_000);
    render(<ClipplyProvider client={lib.client()}><ClipList filter={{ kinds: MEDIA_KINDS }} layout="grid" /></ClipplyProvider>);
    await screen.findAllByRole('article');
    await user.click(screen.getByRole('button', { name: 'Select' }));
    expect(screen.queryByRole('button', { name: 'Delete' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Select File' }));
    await user.click(screen.getAllByRole('button', { name: 'Select Image' })[0]!);
    expect(screen.getByText('2 selected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    leaveApp();
    // Text clips outside the gallery are untouched.
    await waitFor(() => expect(lib.list().map((i) => i.id).sort()).toEqual(['a', 'b', 'img1']));
  });

  it('selects several items and favorites or deletes them together', async () => {
    const user = userEvent.setup();
    render(<ClipplyProvider client={lib.client()}><Screen /></ClipplyProvider>);
    await screen.findAllByRole('article');
    await user.click(screen.getByRole('button', { name: 'Select' }));
    const cards = screen.getAllByRole('button', { name: /^Select .* item$/ });
    await user.click(cards[0]!);
    await user.click(cards[1]!);
    expect(screen.getByText('2 selected')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Favorite selected' }));
    await waitFor(() => expect(lib.list({ favorite: true })).toHaveLength(2));
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    await user.click(screen.getByRole('button', { name: 'Delete selected' }));
    leaveApp();
    await waitFor(() => expect(lib.list()).toHaveLength(0));
  });

  it('copies when the card is clicked and opens details with Expand', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(async () => {});
    const onOpen = vi.fn();
    render(<ClipplyProvider client={lib.client(copy)}><ClipList filter={{}} onOpen={onOpen} /></ClipplyProvider>);
    const [first] = await screen.findAllByRole('article');
    await user.click(within(first!).getByRole('button', { name: /^Copy .* item$/ }));
    expect(copy).toHaveBeenCalledWith(lib.list()[0]!.id);
    expect(await within(first!).findByText('Copied')).toBeTruthy();
    expect(onOpen).not.toHaveBeenCalled();
    await user.click(within(first!).getByRole('button', { name: 'Expand' }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: lib.list()[0]!.id }));
  });

  it('viewer shows details on one line and closes from the top or the bottom bar', async () => {
    const user = userEvent.setup();
    const copy = vi.fn(async () => {});
    const onClose = vi.fn();
    render(<ClipplyProvider client={lib.client(copy)}><ItemViewer item={lib.list()[0]!} onClose={onClose} /></ClipplyProvider>);
    const dialog = screen.getByRole('dialog', { name: 'Link item' });
    expect(within(dialog).getByText(/^19 B · text\/plain · 2 minutes ago$/)).toBeTruthy();
    await user.click(within(dialog).getByRole('button', { name: 'Copy' }));
    expect(copy).toHaveBeenCalledWith('b');
    const closes = within(dialog).getAllByRole('button', { name: 'Close' });
    expect(closes).toHaveLength(2);
    // Delete sits on the left, away from the top-right corner people reach for to close.
    expect(within(dialog.querySelector('header')!).getAllByRole('button').map((b) => b.getAttribute('aria-label'))).toEqual(['Delete', 'More', 'Close']);
    await user.click(closes[1]!);
    await user.click(closes[0]!);
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it('viewer closes at once on Delete, before the platform finishes', async () => {
    const user = userEvent.setup();
    const remove = vi.fn(() => new Promise<void>(() => {}));
    const onClose = vi.fn();
    render(<ClipplyProvider client={{ ...lib.client(), remove }}><ItemViewer item={lib.list()[0]!} onClose={onClose} /></ClipplyProvider>);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete' }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(remove).not.toHaveBeenCalled();
    leaveApp();
    expect(remove).toHaveBeenCalledWith(['b']);
  });

  it('shows Copying… while a copy is still downloading', async () => {
    const user = userEvent.setup();
    let finish!: () => void;
    const copy = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
    render(<ClipplyProvider client={lib.client(copy)}><ClipList filter={{}} /></ClipplyProvider>);
    const [first] = await screen.findAllByRole('article');
    await user.click(within(first!).getByRole('button', { name: /^Copy .* item$/ }));
    expect(await within(first!).findByText('Copying…')).toBeTruthy();
    finish();
    expect(await within(first!).findByText('Copied')).toBeTruthy();
    expect(within(first!).queryByText('Copying…')).toBeNull();
  });

  it('opens an item, edits its text and closes on Escape', async () => {
    const user = userEvent.setup();
    const client = lib.client();
    const item = lib.list().find((i) => i.id === 'a')!;
    const onClose = vi.fn();
    render(<ClipplyProvider client={client}><ItemViewer item={item} onClose={onClose} /></ClipplyProvider>);
    expect(await screen.findByText('grocery list')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Edit/ }));
    const box = screen.getByLabelText('Edit text');
    await user.clear(box);
    await user.type(box, 'milk and eggs');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(lib.list().find((i) => i.id === 'a')?.preview).toBe('milk and eggs'));
    // Saving closes the viewer.
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('saves an edit with Ctrl+Enter', async () => {
    const user = userEvent.setup();
    const item = lib.list().find((i) => i.id === 'a')!;
    const onClose = vi.fn();
    render(<ClipplyProvider client={lib.client()}><ItemViewer item={item} onClose={onClose} /></ClipplyProvider>);
    await user.click(await screen.findByRole('button', { name: /Edit/ }));
    const box = screen.getByLabelText('Edit text');
    await user.clear(box);
    await user.type(box, 'bread{Control>}{Enter}{/Control}');
    await waitFor(() => expect(lib.list().find((i) => i.id === 'a')?.preview).toBe('bread'));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('adds text from the + menu, and rejects oversize files before reading them', async () => {
    const user = userEvent.setup();
    const add = vi.fn(async () => ({ duplicate: false }));
    const { container } = render(<ClipplyProvider client={{ ...lib.client(), add }}><AddClip /></ClipplyProvider>);
    await user.click(screen.getByRole('button', { name: 'Add text, image or file' }));
    await user.click(screen.getByRole('menuitem', { name: 'Text' }));
    const dialog = screen.getByRole('dialog', { name: 'Add text' });
    expect(within(dialog).getByRole('button', { name: 'Add' }).hasAttribute('disabled')).toBe(true);
    await user.type(within(dialog).getByLabelText('Text to add'), 'call the plumber');
    await user.click(within(dialog).getByRole('button', { name: 'Add' }));
    expect(add).toHaveBeenCalledWith({ type: 'text', text: 'call the plumber' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect((await screen.findByRole('status')).textContent).toBe('Added.');

    const [, fileInput] = container.querySelectorAll('input[type=file]');
    const big = new File(['x'], 'movie.mp4', { type: 'video/mp4' });
    Object.defineProperty(big, 'size', { value: 101 * 1024 * 1024 });
    await user.upload(fileInput as HTMLInputElement, big);
    expect((await screen.findByRole('alert')).textContent).toContain('Too large');
    expect(add).toHaveBeenCalledTimes(1);

    const small = new File([new Uint8Array([1, 2, 3])], 'notes.pdf', { type: 'application/pdf' });
    await user.upload(fileInput as HTMLInputElement, small);
    await waitFor(() => expect(add).toHaveBeenLastCalledWith({ type: 'file', name: 'notes.pdf', mime: 'application/pdf', data: new Uint8Array([1, 2, 3]) }));
  });

  it('speed dial runs an extra action and closes', async () => {
    const user = userEvent.setup();
    const save = vi.fn();
    render(<ClipplyProvider client={lib.client()}><AddClip dial actions={[{ icon: Plus, label: 'Save clipboard', onClick: save }]} /></ClipplyProvider>);
    await user.click(screen.getByRole('button', { name: 'Add to Clipply' }));
    expect(screen.getAllByRole('menuitem').map((b) => b.textContent)).toEqual(['Text', 'Image', 'File', 'Voice', 'Save clipboard']);
    await user.click(screen.getByRole('menuitem', { name: 'Save clipboard' }));
    expect(save).toHaveBeenCalledOnce();
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('formats byte sizes', () => {
    expect([formatBytes(10), formatBytes(2048), formatBytes(5 * 1024 * 1024)]).toEqual(['10 B', '2.0 KB', '5.0 MB']);
  });

  it('shows an error state when the client fails', async () => {
    const client = { ...lib.client(), list: async () => Promise.reject(new Error('locked')) };
    render(<ClipplyProvider client={client}><ClipList filter={{}} /></ClipplyProvider>);
    expect((await screen.findByRole('alert')).textContent).toContain('locked');
  });

  it('formats relative times', () => {
    expect(formatRelative(1_000, 30_000, 'en')).toBe('just now');
    expect(formatRelative(0, 3 * 3_600_000, 'en')).toBe('3 hours ago');
    expect(formatRelative(0, 86_400_000, 'en')).toBe('yesterday');
  });
});

describe('keyboard, transforms and image text', () => {
  it('moves through clips with the arrow keys; Enter copies and picks, a mouse copy does not pick', async () => {
    const user = userEvent.setup();
    // Slow enough that the clip stays busy while focus would be fixed up, had busy disabled the focused button.
    const copy = vi.fn(() => new Promise<void>((r) => setTimeout(r, 50)));
    const onPick = vi.fn();
    render(<ClipplyProvider client={lib.client(copy)}><SearchBar value="" onChange={() => {}} /><ClipList filter={{}} onPick={onPick} /></ClipplyProvider>);
    await screen.findAllByRole('article');
    await user.click(screen.getByLabelText('Search clipboard history'));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy link item' }));
    await user.keyboard('{ArrowDown}');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy text item' }));
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onPick).toHaveBeenCalledTimes(1));
    expect(copy).toHaveBeenCalledWith('a');
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Copy text item' }));
    await user.keyboard('{ArrowUp}{ArrowUp}');
    expect(document.activeElement).toBe(screen.getByLabelText('Search clipboard history'));
    await user.click(screen.getByRole('button', { name: 'Copy link item' }));
    await waitFor(() => expect(copy).toHaveBeenCalledWith('b'));
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it('copies selected text clips as one, in the order they were picked', async () => {
    const user = userEvent.setup();
    const copyText = vi.fn(async () => {});
    render(<ClipplyProvider client={{ ...lib.client(), copyText }}><ClipList filter={{}} /></ClipplyProvider>);
    await screen.findAllByRole('article');
    await user.click(screen.getByRole('button', { name: 'Select' }));
    await user.click(screen.getByRole('button', { name: 'Select text item' }));
    await user.click(screen.getByRole('button', { name: 'Select link item' }));
    await user.click(screen.getByRole('button', { name: 'Copy 2 as text' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('grocery list\nhttps://clipply.dev'));
  });

  it('transforms text into the editor, then saves it', async () => {
    const user = userEvent.setup();
    const item = lib.list().find((i) => i.id === 'a')!;
    render(<ClipplyProvider client={lib.client()}><ItemViewer item={item} onClose={() => {}} /></ClipplyProvider>);
    await user.selectOptions(await screen.findByLabelText('Transform text'), 'upper');
    expect((screen.getByLabelText('Edit text') as HTMLTextAreaElement).value).toBe('GROCERY LIST');
    await user.selectOptions(screen.getByLabelText('Transform text'), 'json');
    expect(screen.getByRole('alert').textContent).toBe('This is not valid JSON.');
    await user.click(screen.getByRole('button', { name: /Save/ }));
    await waitFor(() => expect(lib.list().find((i) => i.id === 'a')?.preview).toBe('GROCERY LIST'));
  });

  it('scans an image only when Copy text is pressed, shows the scan, then copies the text', async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    lib.add('img', '', 'image', Date.now());
    const copyText = vi.fn(async () => {});
    let finish!: (t: string) => void;
    const recognizeText = vi.fn(() => new Promise<string>((r) => (finish = r)));
    const item = lib.list().find((i) => i.id === 'img')!;
    render(<ClipplyProvider client={{ ...lib.client(), copyText, recognizeText }}><ItemViewer item={item} onClose={() => {}} /></ClipplyProvider>);
    const button = await screen.findByRole('button', { name: /Copy text/ });
    expect(recognizeText).not.toHaveBeenCalled();
    await user.click(button);
    expect(screen.getByRole('status').textContent).toContain('Scanning for text');
    expect(recognizeText).toHaveBeenCalledWith('img', undefined);
    finish('Total 9.99');
    const editor = await screen.findByDisplayValue('Total 9.99');
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('Total 9.99'));
    expect(screen.queryByText(/Scanning for text/)).toBeNull();
    // The text can be edited before copying again; that does not scan again.
    await user.clear(editor);
    await user.type(editor, 'Total: 9.99 EUR');
    await user.click(screen.getByRole('button', { name: /Copied|Copy text/ }));
    expect(recognizeText).toHaveBeenCalledTimes(1);
    expect(copyText).toHaveBeenLastCalledWith('Total: 9.99 EUR');
    // Close hides the text; Copy text brings it back with the edit kept.
    await user.click(screen.getByRole('button', { name: 'Close text' }));
    expect(screen.queryByLabelText('Recognized text')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Copied|Copy text/ }));
    expect(screen.getByDisplayValue('Total: 9.99 EUR')).toBeTruthy();
  });

  it('Scan again replaces a stored result, including "no text found"', async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    lib.add('img', '', 'image', Date.now());
    const copyText = vi.fn(async () => {});
    const recognizeText = vi.fn(async () => 'আমার সোনার বাংলা');
    const added = lib.list().find((i) => i.id === 'img')!;
    const item = { ...added, meta: { ...added.meta, ocr: '' } };
    render(<ClipplyProvider client={{ ...lib.client(), copyText, recognizeText }}><ItemViewer item={item} onClose={() => {}} /></ClipplyProvider>);
    expect(await screen.findByText('No text found')).toBeTruthy();
    expect(recognizeText).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Scan again' }));
    expect(await screen.findByDisplayValue('আমার সোনার বাংলা')).toBeTruthy();
    expect(copyText).toHaveBeenCalledWith('আমার সোনার বাংলা');
    expect(screen.queryByText('No text found')).toBeNull();
  });

  it('reads one image in a language picked for it, without copying; Scan again keeps that language', async () => {
    localStorage.clear();
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    lib.add('img', '', 'image', Date.now());
    const copyText = vi.fn(async () => {});
    const recognizeText = vi.fn(async (_id: string, languages?: readonly string[]) => (languages?.[0] === 'jpn' ? '合計 9.99' : 'Total'));
    const item = lib.list().find((i) => i.id === 'img')!;
    render(<ClipplyProvider client={{ ...lib.client(), copyText, recognizeText }}><ItemViewer item={item} onClose={() => {}} /></ClipplyProvider>);
    const picker = await screen.findByRole('combobox', { name: 'Language to read' });
    expect((picker as HTMLSelectElement).value).toBe('default');
    await user.selectOptions(picker, 'Japanese');
    expect(await screen.findByDisplayValue('合計 9.99')).toBeTruthy();
    expect(recognizeText).toHaveBeenLastCalledWith('img', ['jpn']);
    expect(copyText).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Scan again' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('合計 9.99'));
    expect(recognizeText).toHaveBeenLastCalledWith('img', ['jpn']);
    await user.selectOptions(picker, 'English only');
    expect(await screen.findByDisplayValue('Total')).toBeTruthy();
    expect(recognizeText).toHaveBeenLastCalledWith('img', []);
    // The next image starts with the last pick.
    cleanup();
    render(<ClipplyProvider client={{ ...lib.client(), copyText, recognizeText }}><ItemViewer item={item} onClose={() => {}} /></ClipplyProvider>);
    expect(((await screen.findByRole('combobox', { name: 'Language to read' })) as HTMLSelectElement).value).toBe('eng');
  });

  it('Ctrl+click opens a link card; right-click offers open, copy and details', async () => {
    const user = userEvent.setup();
    lib.add('u', 'https://example.com/page', 'url', Date.now());
    const copy = vi.fn(async () => {});
    const client = lib.client(copy);
    const onOpen = vi.fn();
    render(<ClipplyProvider client={client}><ClipList filter={{}} onOpen={onOpen} /></ClipplyProvider>);
    const card = (await screen.findAllByRole('button', { name: 'Copy link item' }))[0]!;
    await user.keyboard('{Control>}');
    await user.click(card);
    await user.keyboard('{/Control}');
    expect(client.openUrl).toHaveBeenCalledWith('u');
    expect(card.textContent).toBe('https://example.com/page');
    expect(copy).not.toHaveBeenCalled();
    await user.pointer({ keys: '[MouseRight]', target: card });
    await user.click(await screen.findByRole('menuitem', { name: 'Copy link' }));
    expect(copy).toHaveBeenCalledWith('u');
    expect(screen.queryByRole('menu')).toBeNull();
    await user.pointer({ keys: '[MouseRight]', target: card });
    await user.click(screen.getByRole('menuitem', { name: 'Details' }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ id: 'u' }));
    await user.pointer({ keys: '[MouseRight]', target: card });
    await user.click(screen.getByRole('menuitem', { name: 'Open in browser' }));
    expect(client.openUrl).toHaveBeenCalledTimes(2);
  });

  it('the card scan button opens the image and starts copying its text at once', async () => {
    const user = userEvent.setup();
    URL.createObjectURL = vi.fn(() => 'blob:x');
    URL.revokeObjectURL = vi.fn();
    lib.add('img', '', 'image', Date.now());
    const copyText = vi.fn(async () => {});
    const recognizeText = vi.fn(async () => 'Total 9.99');
    const client = { ...lib.client(), copyText, recognizeText };
    function Screen2() {
      const [open, setOpen] = useState<{ item: ClipView; action: 'scan' | undefined } | null>(null);
      return (
        <>
          <ClipList filter={{}} onOpen={(item, action) => setOpen({ item, action })} />
          {open && <ItemViewer item={open.item} action={open.action} onClose={() => setOpen(null)} />}
        </>
      );
    }
    render(<ClipplyProvider client={client}><Screen2 /></ClipplyProvider>);
    await user.click(await screen.findByRole('button', { name: 'Copy text from image' }));
    await waitFor(() => expect(copyText).toHaveBeenCalledWith('Total 9.99'));
    expect(recognizeText).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('dialog', { name: 'Image item' })).toBeTruthy();
  });


  it('pages through history, fetching one page at a time; a new search starts at page one', async () => {
    const user = userEvent.setup();
    lib.add('c', 'third note', 'text', Date.now() - 10_000);
    const base = lib.client();
    const list = vi.fn(base.list);
    function Paged() {
      const [query, setQuery] = useState('');
      return (
        <>
          <SearchBar value={query} onChange={setQuery} />
          <ClipList filter={query ? { query } : {}} pageSize={2} />
        </>
      );
    }
    render(<ClipplyProvider client={{ ...base, list }}><Paged /></ClipplyProvider>);
    expect(await screen.findAllByRole('article')).toHaveLength(2);
    expect(screen.getByText('1–2 of 3')).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith({ offset: 0, limit: 2 });
    expect((screen.getByRole('button', { name: /Previous/ }) as HTMLButtonElement).disabled).toBe(true);
    await user.click(screen.getByRole('button', { name: /Next/ }));
    await waitFor(() => expect(screen.getAllByRole('article')).toHaveLength(1));
    expect(screen.getByText('3–3 of 3')).toBeTruthy();
    expect(list).toHaveBeenLastCalledWith({ offset: 2, limit: 2 });
    await user.type(screen.getByLabelText('Search clipboard history'), 'note');
    await waitFor(() => expect(list).toHaveBeenLastCalledWith({ query: 'note', offset: 0, limit: 2 }));
    // One match fits on one page: no pager.
    await waitFor(() => expect(screen.queryByRole('navigation', { name: 'Pages' })).toBeNull());
  });


  it('shows the search shortcut hint only while the field is empty', async () => {
    const user = userEvent.setup();
    function Search() {
      const [q, setQ] = useState('');
      return <SearchBar value={q} onChange={setQ} shortcut="Ctrl F" />;
    }
    render(<Search />);
    expect(screen.getByText('Ctrl F')).toBeTruthy();
    await user.type(screen.getByLabelText('Search clipboard history'), 'x');
    expect(screen.queryByText('Ctrl F')).toBeNull();
  });

});

describe('ScrollToTop', () => {
  it('shows once the container is scrolled past a screen and scrolls it back to the top', async () => {
    function Pane() {
      const ref = useRef<HTMLDivElement>(null);
      return <><div ref={ref} data-testid="pane" /><ScrollToTop target={ref} className="" /></>;
    }
    render(<Pane />);
    const pane = screen.getByTestId('pane');
    const scrollTo = vi.fn();
    Object.assign(pane, { scrollTo });
    Object.defineProperty(pane, 'clientHeight', { value: 500 });
    const scrollAt = (top: number): void => {
      Object.defineProperty(pane, 'scrollTop', { value: top, configurable: true });
      fireEvent.scroll(pane);
    };

    scrollAt(400);
    expect(screen.queryByRole('button', { name: 'Back to top' })).toBeNull();
    scrollAt(600);
    await userEvent.click(screen.getByRole('button', { name: 'Back to top' }));
    expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: 'smooth' });
    scrollAt(0);
    expect(screen.queryByRole('button', { name: 'Back to top' })).toBeNull();
  });
});
