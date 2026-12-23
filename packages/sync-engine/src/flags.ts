import type { ClipKind, ItemMeta } from '@clipply/shared-schemas';

/** What a person can change about a clip besides its contents. */
export interface ClipFlags {
  pinned?: boolean;
  favorite?: boolean;
  /** The clip's name; '' takes it away. */
  title?: string;
  snippet?: boolean;
  /** When the clip deletes itself, on every device; null keeps it. */
  expiresAt?: number | null;
}

export interface ListFilter {
  kinds?: readonly ClipKind[];
  pinned?: boolean;
  /** Pinned is retired in the UI; a pinned item counts as a favorite. */
  favorite?: boolean;
  /** Only snippets, or only the rest; both when left out. */
  snippet?: boolean;
  /** Copied on one of these devices, or on none of them. A device has a new id after every reinstall. */
  devices?: readonly string[];
  notDevices?: readonly string[];
  /** Copied from this time on, and before that one (ms). */
  from?: number;
  to?: number;
  query?: string;
  /** Pagination: skip this many matches (newest first), then return at most `limit`. */
  offset?: number;
  limit?: number;
}

export const TEXT_KINDS: ReadonlySet<ClipKind> = new Set(['text', 'url', 'code', 'html']);

/** `meta` with `flags` applied. The one place that keeps the rules: a snippet is text, is always a favorite, and never expires. */
export function withFlags(meta: ItemMeta, flags: ClipFlags): ItemMeta {
  const next: ItemMeta = { ...meta };
  if (flags.pinned !== undefined) next.pinned = flags.pinned;
  if (flags.favorite !== undefined) next.favorite = flags.favorite;
  if (flags.title !== undefined) {
    const title = flags.title.trim();
    if (title) next.title = title;
    else delete next.title;
  }
  if (flags.snippet === false) delete next.snippet;
  else if (flags.snippet) {
    if (!TEXT_KINDS.has(meta.kind)) throw new TypeError('only text can be a snippet');
    next.snippet = true;
  }
  if (flags.expiresAt === null) delete next.expiresAt;
  else if (flags.expiresAt !== undefined) next.expiresAt = flags.expiresAt;
  if (next.snippet) {
    next.favorite = true;
    delete next.expiresAt;
  }
  return next;
}

export const isExpired = (meta: ItemMeta, now: number): boolean => meta.expiresAt !== undefined && meta.expiresAt <= now;

/** Whether a clip belongs in the list, by everything except the search text. */
export function matchesFilter(meta: ItemMeta, f: ListFilter, now: number): boolean {
  if (isExpired(meta, now)) return false;
  if (f.kinds && !f.kinds.includes(meta.kind)) return false;
  if (f.pinned !== undefined && meta.pinned !== f.pinned) return false;
  if (f.favorite !== undefined && (meta.favorite || meta.pinned) !== f.favorite) return false;
  if (f.snippet !== undefined && !!meta.snippet !== f.snippet) return false;
  if (f.devices && !f.devices.includes(meta.originDeviceId)) return false;
  if (f.notDevices?.includes(meta.originDeviceId)) return false;
  return (f.from === undefined || meta.createdAt >= f.from) && (f.to === undefined || meta.createdAt < f.to);
}
