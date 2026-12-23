import type { ClipKind, ItemMeta } from '@clipply/shared-schemas';
import type { ClipFlags, ClipView, ListFilter, ManualInput } from '@clipply/sync-engine';
import { matchesFilter, withFlags } from '@clipply/sync-engine/flags';

import type { ClipplyClient } from './client';

const PENDING = 'pending:';

/** True for the placeholder of an add that has not finished yet; it has no stored item behind it. */
export const isPendingId = (id: string): boolean => id.startsWith(PENDING);

/** The device of a clip still being added: this one, whose id the UI does not know. */
const NOWHERE = '00000000-0000-0000-0000-000000000000';

const guessKind = (input: ManualInput): ClipKind =>
  input.type === 'text' ? (/^https?:\/\/\S+$/i.test(input.text.trim()) ? 'url' : 'text') : input.type;

function placeholder(id: string, input: ManualInput, now: number): ClipView {
  const kind = guessKind(input);
  const isText = input.type === 'text';
  const meta: ItemMeta = {
    kind,
    mime: isText ? 'text/plain' : input.mime,
    createdAt: now,
    originDeviceId: NOWHERE,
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
  matchesFilter(v.meta, { ...(pinned !== undefined ? { pinned } : {}), ...(favorite !== undefined ? { favorite } : {}), ...(snippet !== undefined ? { snippet } : {}) }, Date.now(), NOWHERE);

function matches(v: ClipView, f: ListFilter): boolean {
  if (!matchesFilter(v.meta, f, Date.now(), NOWHERE)) return false;
  const q = f.query?.trim().toLowerCase();
  return !q || v.preview.toLowerCase().includes(q) || !!v.meta.title?.toLowerCase().includes(q);
}

/**
 * Wraps a platform client so adds, deletes and flag changes show at once instead of after the
 * platform round-trip (IPC, the SQLite bridge, a sync holding the database). Each change is layered
 * over `list()` results until the real call settles; on failure the layer is dropped (rollback) and
 * the error still reaches the caller.
 */
export function optimistic(inner: ClipplyClient): ClipplyClient {
  const adds = new Map<string, { view: ClipView; thumb: Uint8Array | null }>();
  const hidden = new Map<string, number>();
  const flags = new Map<string, { token: number; flags: ClipFlags }>();
  const listeners = new Set<() => void>();
  let seq = 0;
  const emit = (): void => listeners.forEach((l) => l());

  const overlay = (v: ClipView): ClipView => {
    const f = flags.get(v.id)?.flags;
    return f ? { ...v, meta: withFlags(v.meta, f) } : v;
  };

  return {
    readBody: (id) => inner.readBody(id),
    linkPreview: (id) => inner.linkPreview(id),
    openUrl: (id) => inner.openUrl(id),
    openLink: (link) => inner.openLink(link),
    copy: (id) => inner.copy(id),
    copyText: (text) => inner.copyText(text),
    pasteInOrder: (ids) => inner.pasteInOrder(ids),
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

    async remove(ids) {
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
    },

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
