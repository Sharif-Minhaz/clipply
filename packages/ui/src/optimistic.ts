import type { ClipKind, ItemMeta } from '@clipply/shared-schemas';
import type { ClipFlags, ClipView, ListFilter, ManualInput } from '@clipply/sync-engine';
import { matchesFilter, withFlags } from '@clipply/sync-engine/flags';

import type { ClipplyClient } from './client';
import { friendlyError } from './errors';

const PENDING = 'pending:';

/** True for the placeholder of an add that has not finished yet; it has no stored item behind it. */
export const isPendingId = (id: string): boolean => id.startsWith(PENDING);

const guessKind = (input: ManualInput): ClipKind =>
  input.type === 'text' ? (/^https?:\/\/\S+$/i.test(input.text.trim()) ? 'url' : 'text') : input.type;

function placeholder(id: string, input: ManualInput, now: number): ClipView {
  const kind = guessKind(input);
  const isText = input.type === 'text';
  const meta: ItemMeta = {
    kind,
    mime: isText ? 'text/plain' : input.mime,
    createdAt: now,
    // This device, whose id the UI does not know; it is no other device's.
    originDeviceId: '00000000-0000-0000-0000-000000000000',
    size: isText ? new TextEncoder().encode(input.text).length : input.data.length,
    contentHash: '0'.repeat(64),
    favorite: false,
    pinned: false,
    ...(input.type === 'file' ? { file: { name: input.name } } : {}),
  };
  const flags = isText ? { ...(input.title ? { title: input.title } : {}), ...(input.snippet ? { snippet: true } : {}) } : {};
  return { id, meta: withFlags(meta, flags), preview: isText ? input.text.trim().slice(0, 500) : input.name, hasThumb: input.type === 'image' };
}

/** Only the flags: everything else about a clip the platform has matched already. */
const matchesFlags = (v: ClipView, { pinned, favorite, snippet }: ListFilter): boolean =>
  matchesFilter(v.meta, { ...(pinned !== undefined ? { pinned } : {}), ...(favorite !== undefined ? { favorite } : {}), ...(snippet !== undefined ? { snippet } : {}) }, Date.now());

function matches(v: ClipView, f: ListFilter): boolean {
  if (!matchesFilter(v.meta, f, Date.now())) return false;
  const q = f.query?.trim().toLowerCase();
  return !q || v.preview.toLowerCase().includes(q) || !!v.meta.title?.toLowerCase().includes(q);
}

/** Long enough to notice a wrong tap. */
export const UNDO_MS = 10_000;

/** What the last delete with undo is up to. `error`: it failed, and its clips are back. */
export interface Removal {
  count: number;
  error?: string;
}

/** The platform client plus what this layer adds for the UI. */
export interface UiClient extends ClipplyClient {
  /**
   * Hides these clips now and moves them to the trash after a moment, or once the app is left (`flushRemovals`);
   * until then nothing is changed or synced, so `undoRemove` brings back exactly what was there. A further delete joins those waiting.
   */
  removeWithUndo(ids: readonly string[]): void;
  /** Also closes the message about a failed delete. */
  undoRemove(): void;
  flushRemovals(): void;
  removal(): Removal | null;
}

/**
 * Wraps a platform client so adds, deletes and flag changes show at once instead of after the
 * platform round-trip (IPC, the SQLite bridge, a sync holding the database). Each change is layered
 * over `list()` results until the real call settles; on failure the layer is dropped (rollback) and
 * the error still reaches the caller.
 */
export function optimistic(inner: ClipplyClient): UiClient {
  const adds = new Map<string, { view: ClipView; thumb: Uint8Array | null }>();
  const hidden = new Map<string, number>();
  const flags = new Map<string, { token: number; flags: ClipFlags }>();
  const listeners = new Set<() => void>();
  /** Deletes that can still be undone: when each clip was deleted. Their clips are in `hidden`. */
  let waiting: { ids: Map<string, number>; timer: ReturnType<typeof setTimeout> } | null = null;
  let removal: Removal | null = null;
  let seq = 0;
  const emit = (): void => listeners.forEach((l) => l());

  const overlay = (v: ClipView): ClipView => {
    const f = flags.get(v.id)?.flags;
    return f ? { ...v, meta: withFlags(v.meta, f) } : v;
  };

  const remove = async (ids: readonly string[]): Promise<void> => {
    const token = ++seq;
    const real = ids.filter((id) => !isPendingId(id));
    for (const id of real) hidden.set(id, token);
    emit();
    try {
      await inner.remove(real);
    } finally {
      for (const id of real) if (hidden.get(id) === token) hidden.delete(id);
      emit();
    }
  };

  const stopWaiting = (): string[] => {
    const ids = [...(waiting?.ids.keys() ?? [])];
    clearTimeout(waiting?.timer);
    waiting = null;
    removal = null;
    return ids;
  };

  const flushRemovals = (): void => {
    const ids = stopWaiting();
    if (ids.length === 0) return;
    remove(ids).catch((e: unknown) => {
      removal = { count: ids.length, error: friendlyError(e) };
      emit();
    });
  };

  /** Copied again while its delete waits: the same clip moves to the top instead of a new one, and has to stay. */
  const keepCopiedAgain = (items: readonly ClipView[]): void => {
    if (!waiting) return;
    const { ids } = waiting;
    const again = items.filter((v) => v.meta.createdAt > (ids.get(v.id) ?? Infinity));
    if (again.length === 0) return;
    for (const { id } of again) {
      ids.delete(id);
      hidden.delete(id);
    }
    if (ids.size === 0) stopWaiting();
    else removal = { count: ids.size };
    emit();
  };

  return {
    removal: () => removal,
    flushRemovals,

    removeWithUndo(ids) {
      const all = new Map(waiting?.ids);
      stopWaiting();
      for (const id of ids) {
        if (isPendingId(id)) continue;
        all.set(id, Date.now());
        hidden.set(id, ++seq);
      }
      if (all.size === 0) return;
      const mine = {
        ids: all,
        timer: setTimeout(() => {
          void inner.list({ limit: 50 }).then((r) => keepCopiedAgain(r.items), () => {}).then(() => waiting === mine && flushRemovals());
        }, UNDO_MS),
      };
      waiting = mine;
      removal = { count: all.size };
      emit();
    },

    undoRemove() {
      for (const id of stopWaiting()) hidden.delete(id);
      emit();
    },

    readBody: (id) => inner.readBody(id),
    linkPreview: (id) => inner.linkPreview(id),
    openUrl: (id) => inner.openUrl(id),
    openLink: (link) => inner.openLink(link),
    copy: (id) => inner.copy(id),
    copyText: (text) => inner.copyText(text),
    pasteInOrder: (ids) => inner.pasteInOrder(ids),
    shareClip: (id) => inner.shareClip(id),
    copyImageTypes: inner.copyImageTypes,
    copyImage: (data, mime) => inner.copyImage(data, mime),
    recognizeText: (id, languages) => inner.recognizeText(id, languages),
    recognizeImage: (png, languages) => inner.recognizeImage(png, languages),
    imageText: (id) => inner.imageText(id),
    similarTexts: () => inner.similarTexts(),
    saveFile: (id) => inner.saveFile(id),
    saveBytes: (name, data) => inner.saveBytes(name, data),
    editText: (id, text) => inner.editText(id, text),
    storage: () => inner.storage(),
    clear: (kinds) => inner.clear(kinds),
    restore: (ids) => inner.restore(ids),
    removeForGood: (ids) => inner.removeForGood(ids),
    emptyTrash: () => inner.emptyTrash(),

    subscribe(onChange) {
      listeners.add(onChange);
      const off = inner.subscribe(onChange);
      return () => {
        listeners.delete(onChange);
        off();
      };
    },

    async list(filter) {
      // Overrides apply to the page the platform returns: deletes and flag changes that leave the filter
      // drop out, pending adds lead the first page. The next real list (after the call settles) is exact.
      const real = await inner.list(filter);
      keepCopiedAgain(real.items);
      // The platform's own matches stand (it searches full text, this layer only sees previews).
      const shown = real.items.filter((v) => !hidden.has(v.id)).map(overlay).filter((v) => !flags.has(v.id) || matchesFlags(v, filter));
      const pending = (filter.offset ?? 0) === 0 ? [...adds.values()].map((a) => a.view).filter((v) => matches(v, filter)).reverse() : [];
      return { items: [...pending, ...shown], total: Math.max(0, real.total - (real.items.length - shown.length) + pending.length) };
    },

    async readThumb(id) {
      if (isPendingId(id)) return adds.get(id)?.thumb ?? null;
      return inner.readThumb(id);
    },

    async add(input) {
      const id = `${PENDING}${++seq}`;
      adds.set(id, { view: placeholder(id, input, Date.now()), thumb: input.type === 'image' ? input.data : null });
      emit();
      try {
        return await inner.add(input);
      } finally {
        adds.delete(id);
        emit();
      }
    },

    remove,

    async setFlags(id, next) {
      if (isPendingId(id)) return;
      const token = ++seq;
      flags.set(id, { token, flags: { ...flags.get(id)?.flags, ...next } });
      emit();
      try {
        await inner.setFlags(id, next);
      } finally {
        if (flags.get(id)?.token === token) flags.delete(id);
        emit();
      }
    },
  };
}
