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
  /** Only what is in the trash; otherwise the trash is left out. */
  trashed?: boolean;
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

/** Kept until a person deletes it: nothing automatic removes it. Pinning is retired; a pinned clip counts as a favorite. */
export const isFavorite = (meta: Pick<ItemMeta, 'favorite' | 'pinned'>): boolean => meta.favorite || meta.pinned;

export const TEXT_KINDS: ReadonlySet<ClipKind> = new Set(['text', 'url', 'code', 'html']);

/** `meta` with `flags` applied. The one place that keeps the rules: a snippet is text and always a favorite, and a favorite never expires. */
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
  if (next.snippet) next.favorite = true;
  if (isFavorite(next)) delete next.expiresAt;
  return next;
}

/** How long a deleted clip can still be restored. */
export const TRASH_MS = 7 * 86_400_000;

export const isTrashed = (meta: ItemMeta): boolean => meta.trashedAt !== undefined;

/**
 * `meta` deleted at `now`, and back again. When two devices changed a clip at once, the later of `trashedAt` and
 * `createdAt` tells whether it is in the trash, so each is set after the other even if a device's clock is behind.
 */
export const intoTrash = (meta: ItemMeta, now: number): ItemMeta => ({ ...meta, trashedAt: Math.max(now, meta.createdAt) });

/** At the top of history: with its old date, the cleanup of old clips could delete it again right away. */
export function outOfTrash({ trashedAt, ...meta }: ItemMeta, now: number): ItemMeta {
  return { ...meta, createdAt: trashedAt === undefined ? now : Math.max(now, trashedAt + 1) };
}

/**
 * When the clip deletes itself for good: at the time set for it, or when its days in the trash are over. An older app
 * can store a favorite with a time set; that time does not count.
 */
export function deletesAt(meta: ItemMeta): number | undefined {
  const { trashedAt } = meta;
  const expiresAt = isFavorite(meta) ? undefined : meta.expiresAt;
  if (trashedAt === undefined) return expiresAt;
  return Math.min(expiresAt ?? Infinity, trashedAt + TRASH_MS);
}

export const isExpired = (meta: ItemMeta, now: number): boolean => (deletesAt(meta) ?? Infinity) <= now;

/** Whether a clip belongs in the list, by everything except the search text. */
export function matchesFilter(meta: ItemMeta, f: ListFilter, now: number): boolean {
  if (isExpired(meta, now) || isTrashed(meta) !== !!f.trashed) return false;
  if (f.kinds && !f.kinds.includes(meta.kind)) return false;
  if (f.pinned !== undefined && meta.pinned !== f.pinned) return false;
  if (f.favorite !== undefined && isFavorite(meta) !== f.favorite) return false;
  if (f.snippet !== undefined && !!meta.snippet !== f.snippet) return false;
  if (f.devices && !f.devices.includes(meta.originDeviceId)) return false;
  if (f.notDevices?.includes(meta.originDeviceId)) return false;
  return (f.from === undefined || meta.createdAt >= f.from) && (f.to === undefined || meta.createdAt < f.to);
}
