import { Fragment, useEffect, useRef, useState, type ComponentType, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { ArrowUp, CalendarDays, Check, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Code, Copy, Download, Ellipsis, ExternalLink, Eye, EyeOff, File, Maximize2, Image, Link, ListOrdered, MonitorSmartphone, Pilcrow, ScanText, Search, SearchX, Square, Star, StarOff, Timer, Trash, Type, X, type LucideProps } from 'lucide-react';
import { REPO_URL, type ClipKind } from '@clipply/shared-schemas';
import type { ClipView, ListFilter } from '@clipply/sync-engine';
import { TEXT_KINDS } from '@clipply/sync-engine/flags';
import { htmlToText } from '@clipply/sync-engine/html';

import { useClipply } from './client';
import { useClipMenu } from './clipMenu';
import { useCopyClip } from './copyClip';
import { friendlyError } from './errors';
import { isPendingId } from './optimistic';
import { busyClick, useBusy, useClipList, useLinkPreview, useLongPress, useThumbUrl } from './hooks';
import { formatBytes, formatDeletesIn, formatRelative } from './time';

export const KIND_LABEL: Record<ClipKind, string> = {
  text: 'Text', url: 'Link', code: 'Code', html: 'Rich text', image: 'Image', file: 'File',
};

export const MEDIA_KINDS: readonly ClipKind[] = ['image', 'file'];

/** Pinning is retired; items pinned by older versions show and behave as favorites. */
export const isFavorite = (meta: ClipView['meta']): boolean => meta.favorite || meta.pinned;

/** Unfavoriting also clears a legacy pin, or the item would stay a favorite. */
const favoriteFlags = (on: boolean): { favorite: boolean; pinned?: false } => (on ? { favorite: true } : { favorite: false, pinned: false });

export const KIND_ICON: Record<ClipKind, ComponentType<LucideProps>> = {
  text: Type, url: Link, code: Code, html: Pilcrow, image: Image, file: File,
};

/** `shortcut`: key hint shown in the empty field (desktop), e.g. "Ctrl F". */
export function SearchBar({ value, onChange, inputRef, shortcut }: { value: string; onChange: (v: string) => void; inputRef?: React.Ref<HTMLInputElement>; shortcut?: string | undefined }) {
  return (
    <label className="flex h-9 items-center gap-2 rounded-lg bg-raised px-3 ring-1 ring-line focus-within:ring-2 focus-within:ring-accent max-sm:h-11">
      <Search aria-hidden strokeWidth={1.75} className="size-4 shrink-0 text-muted" />
      <input
        ref={inputRef}
        type="search"
        aria-label="Search clipboard history"
        placeholder="Search"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== 'ArrowDown') return;
          const first = document.querySelector<HTMLElement>('[data-clip-primary]');
          if (first) {
            e.preventDefault();
            first.focus();
          }
        }}
        className="w-full bg-transparent text-sm text-ink max-sm:text-base placeholder:text-muted focus:outline-none"
      />
      {shortcut && !value && (
        <kbd aria-hidden className="hidden shrink-0 rounded bg-surface px-1.5 font-mono text-[0.75rem] leading-5 whitespace-nowrap text-muted ring-1 ring-line sm:inline">{shortcut}</kbd>
      )}
    </label>
  );
}

/** Type filters; any number can be on. The row scrolls sideways when it does not fit; phones drop the icons, so every type keeps its name. */
export function KindFilter({ value, onChange, options }: { value: readonly ClipKind[]; onChange: (v: ClipKind[]) => void; options?: readonly ClipKind[] | undefined }) {
  const toggle = (kind: ClipKind): void =>
    onChange(value.includes(kind) ? value.filter((k) => k !== kind) : [...value, kind]);
  return (
    <div role="group" aria-label="Filter by type" className="-my-1 flex gap-1 overflow-x-auto py-1 [scrollbar-width:none] max-sm:-mx-4 max-sm:px-4 sm:-mx-3.5 sm:px-1">
      {(options ?? (Object.keys(KIND_LABEL) as ClipKind[])).map((kind) => {
        const on = value.includes(kind);
        const Icon = KIND_ICON[kind];
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={on}
            onClick={() => toggle(kind)}
            className={`flex h-8 shrink-0 items-center gap-2 rounded-lg px-2.5 text-sm transition-colors max-sm:h-9 max-sm:px-3 ${on ? 'bg-ink font-medium text-raised' : 'text-muted hover:bg-ink/6 hover:text-ink max-sm:bg-raised max-sm:ring-1 max-sm:ring-line max-sm:ring-inset'}`}
          >
            <Icon aria-hidden strokeWidth={1.75} className="size-4 max-sm:hidden" />
            {KIND_LABEL[kind]}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Search and type filters at the top of the page; sticks while the list scrolls.
 * `hero`: the phone header. `heading` sits above the search and scrolls away; the search and filters stay.
 */
export function SearchStrip(props: {
  query: string; onQuery: (v: string) => void; kinds: readonly ClipKind[]; onKinds: (v: ClipKind[]) => void;
  inputRef?: React.Ref<HTMLInputElement>;
  /** Key hint in the empty search field (desktop). */
  searchShortcut?: string;
  /** Shown beside the search field (the sync button). */
  action?: ReactNode;
  hero?: boolean;
  heading?: ReactNode;
  /** Type pills to offer; all kinds by default. */
  kindOptions?: readonly ClipKind[];
}) {
  return (
    <div className={`sticky z-10 border-b border-line bg-surface ${props.hero ? `px-4 pt-3 pb-3 ${props.heading ? '-top-11' : 'top-0'}` : 'top-0 px-4 pt-4 pb-3 sm:px-6'}`}>
      <div className="mx-auto max-w-4xl space-y-3">
        {/* h-8 + the pt-3 above = the 2.75rem the phone header scrolls away (-top-11). */}
        {props.heading && <div className="flex h-8 items-center">{props.heading}</div>}
        <div className="flex gap-2">
          <div className="min-w-0 flex-1"><SearchBar value={props.query} onChange={props.onQuery} shortcut={props.searchShortcut} {...(props.inputRef ? { inputRef: props.inputRef } : {})} /></div>
          {props.action}
        </div>
        <KindFilter value={props.kinds} onChange={props.onKinds} options={props.kindOptions} />
      </div>
    </div>
  );
}

interface CardProps {
  item: ClipView;
  now: number;
  deviceName?: string | undefined;
  /** `scan`: open an image and start copying its text at once (the card's scan button). */
  onOpen?: ((item: ClipView, action?: 'scan') => void) | undefined;
  /** Set while the list is in selection mode: clicking the card toggles it. */
  selected?: boolean | undefined;
  /** Its place among the selected clips, from 1: the order they are joined or pasted in. */
  order?: number | undefined;
  onSelect?: (() => void) | undefined;
  /** Called after a copy started from the keyboard (Enter/Space), e.g. to hide the desktop window for pasting. */
  onPick?: (() => void) | undefined;
  /** Blur the image thumbnail (the "Censor screenshots" setting); the viewer still shows it. */
  censor?: boolean | undefined;
}

/** Blur laid over an image thumbnail; the image itself is untouched and clicks pass through to the card. */
export function CensorOverlay() {
  return (
    // Light enough to tell images apart by shape and colour, too strong to read text in them.
    <span aria-hidden data-censor className="pointer-events-none absolute inset-0 rounded-[inherit] backdrop-blur-[7px]">
      <EyeOff className="absolute right-1.5 bottom-1.5 size-4 text-white drop-shadow-[0_1px_2px_rgb(0_0_0_/0.7)]" />
    </span>
  );
}

/** Whether a censored thumbnail is blurred, and the eye button that shows it until the list is left (null when nothing is censored). */
export function useCensor(censored: boolean): { blurred: boolean; eye: ReactNode } {
  const [shown, setShown] = useState(false);
  return {
    blurred: censored && !shown,
    eye: censored ? <IconButton icon={shown ? EyeOff : Eye} label={shown ? 'Hide image' : 'Show image'} onClick={() => setShown(!shown)} /> : null,
  };
}

/** A link with its host in ink and the rest muted, so the site is what reads first. */
function LinkText({ url }: { url: string }) {
  const [, scheme, host, rest] = /^(https?:\/\/)([^/?#]+)(.*)$/s.exec(url) ?? [];
  return <span className="line-clamp-2 text-sm leading-5 break-all text-muted max-sm:leading-6">{host ? <>{scheme}<span className="text-ink">{host}</span>{rest}</> : url}</span>;
}

export function ClipCard({ item, now, deviceName, onOpen, selected, order, onSelect, onPick, censor }: CardProps) {
  const client = useClipply();
  const { meta } = item;
  const KindIcon = KIND_ICON[meta.kind];
  const thumb = useThumbUrl(item.id, item.hasThumb);
  const { blurred, eye } = useCensor(!!censor && meta.kind === 'image' && !!thumb);
  const link = useLinkPreview(item.id, meta.kind === 'url');
  const { busy, act } = useBusy();
  const copier = useCopyClip(item);
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const isFile = meta.kind === 'file';
  const fav = isFavorite(meta);
  // Shown optimistically while the add is still being stored; nothing to act on yet.
  const pending = isPendingId(item.id);
  // A link: Ctrl+click opens it; holding (phones) or right-clicking opens the menu, which starts with open and copy.
  const isLink = meta.kind === 'url' && !onSelect && !pending;
  // Files cannot go on the clipboard, so their primary action is Save.
  // Resolves with whether the clip is on the clipboard now.
  const primary = async (): Promise<boolean> => {
    if (isFile) {
      await client.saveFile(item.id);
      return false;
    }
    // An older synced image may still have to be downloaded first.
    setCopying(true);
    let done;
    try {
      done = await copier.copy();
    } finally {
      setCopying(false);
    }
    if (!done) return false;
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
    return true;
  };
  const menu = useClipMenu(item, isLink ? [
    { label: 'Open in browser', icon: ExternalLink, run: () => void act(() => client.openUrl(item.id))() },
    { label: 'Copy link', icon: Copy, run: () => void act(async () => void (await primary()))() },
    ...(onOpen ? [{ label: 'Details', icon: Maximize2, run: () => onOpen(item) }] : []),
  ] : []);
  const hold = useLongPress(menu.open);
  // `detail` is 0 when Enter/Space (not a pointer) clicked the button.
  const pick = (e: MouseEvent<HTMLButtonElement>): void => {
    if (isLink && (e.ctrlKey || e.metaKey)) return void act(() => client.openUrl(item.id))();
    const byKeyboard = e.detail === 0;
    void act(async () => {
      if ((await primary()) && byKeyboard) onPick?.();
    })();
  };

  const status = copying || pending ? (pending ? 'Saving…' : 'Copying…') : copied ? 'Copied' : null;
  const actions = !onSelect && !pending;
  return (
    <article
      aria-label={`${KIND_LABEL[meta.kind]} item`}
      className={`group relative grid grid-cols-[1rem_minmax(0,1fr)_auto] gap-x-2 px-4 py-3 transition-colors narrow:gap-y-1.5 narrow:pb-2 wide:grid-cols-[1.25rem_minmax(0,1fr)_auto] wide:gap-x-3 ${selected ? 'bg-accent/8' : 'hover:bg-ink/2.5'}`}
    >
      <span title={KIND_LABEL[meta.kind]} className="flex h-5 items-center text-muted">
        {onSelect ? (
          selected ? <span className="-mx-0.5 flex h-5 min-w-5 items-center justify-center rounded bg-brand px-1 text-xs font-medium text-white tabular-nums">{order}</span> : <Square aria-hidden className="size-4" />
        ) : (
          <KindIcon aria-hidden strokeWidth={1.75} className="size-4" />
        )}
      </span>
      <div className="min-w-0 narrow:col-span-3 narrow:row-start-2">
        {meta.title && <p className="truncate text-sm font-medium text-ink">{meta.title}</p>}
        <button
          type="button"
          data-clip-primary
          {...busyClick(busy && !onSelect, onSelect ?? pick)}
          disabled={pending && !onSelect}
          {...(onSelect ? { 'aria-pressed': !!selected } : {})}
          title={onSelect ? undefined : isFile ? 'Click to save' : isLink ? 'Click to copy, Ctrl+click to open' : 'Click to copy'}
          aria-label={`${onSelect ? 'Select' : isFile ? 'Save' : 'Copy'} ${KIND_LABEL[meta.kind].toLowerCase()} item`}
          {...(isLink ? hold : {})}
          className="block w-full min-w-0 cursor-pointer scroll-mt-40 scroll-mb-6 rounded text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:cursor-default aria-disabled:cursor-default pointer-coarse:select-none"
        >
          {meta.kind === 'image' ? (
            thumb ? (
              <span className="relative block w-fit overflow-hidden rounded-lg ring-1 ring-line">
                <img src={thumb} alt={meta.title ?? 'Clipboard image'} className="block max-h-36 object-contain" />
                {blurred && <CensorOverlay />}
              </span>
            ) : (
              <span className="flex h-20 items-center justify-center rounded-lg bg-surface text-sm text-muted">Image</span>
            )
          ) : meta.kind === 'url' ? (
            <span className="block space-y-2">
              <LinkText url={item.preview} />
              {(link.imageUrl || link.title) && (
                <span className="block max-w-md overflow-hidden rounded-lg ring-1 ring-line">
                  {link.imageUrl && <img src={link.imageUrl} alt="" loading="lazy" className="max-h-40 w-full object-cover" />}
                  {link.title && <span className="line-clamp-2 px-3 py-2 text-sm text-ink">{link.title}</span>}
                </span>
              )}
            </span>
          ) : (
            <span className={`line-clamp-3 break-words whitespace-pre-wrap text-ink ${meta.kind === 'code' ? 'font-mono text-xs leading-5' : 'text-sm leading-5 narrow:leading-6'}`}>
              {item.preview}
            </span>
          )}
        </button>
      </div>
      {/* Where and when it was copied, or "Copied" after a click; with a mouse, the actions take this place while the row is pointed at or focused. */}
      <div className={`flex min-w-0 items-center gap-1.5 text-xs text-muted narrow:col-start-2 h-5 narrow:row-start-1 ${actions && !status ? 'wide:group-has-focus-visible:invisible wide:group-hover:invisible' : ''}`}>
        {fav && !meta.snippet && <Star aria-label="Favorite" className={`size-3.5 shrink-0 fill-accent text-accent ${actions ? 'narrow:hidden' : ''}`} />}
        {status ? (
          <span role="status" className="font-medium text-accent">{status}</span>
        ) : (
          <span className="truncate tabular-nums">
            {deviceName && <span title={`Copied on ${deviceName}`}>{deviceName} · </span>}
            {meta.expiresAt !== undefined
              ? <><Timer aria-hidden className="mr-1 inline size-3.5 align-[-0.15em]" />{formatDeletesIn(meta.expiresAt, now)}</>
              : <time dateTime={new Date(meta.createdAt).toISOString()}>{formatRelative(meta.createdAt, now)}</time>}
          </span>
        )}
      </div>
      {actions && (
        <footer className={`flex items-center narrow:col-span-3 narrow:-mx-2 wide:absolute wide:top-1 wide:right-2 wide:rounded-lg wide:bg-raised wide:p-0.5 wide:opacity-0 wide:ring-1 wide:ring-line ${status ? '' : 'wide:group-has-focus-visible:opacity-100 wide:group-hover:opacity-100'}`}>
          {eye}
          {meta.kind === 'image' && <IconButton icon={Download} label="Save" busy={busy} onClick={act(async () => void (await client.saveFile(item.id)))} />}
          {meta.kind === 'image' && onOpen && <IconButton icon={ScanText} label="Copy text from image" busy={busy} onClick={() => onOpen(item, 'scan')} />}
          {!meta.snippet && <IconButton icon={Star} label={fav ? 'Unfavorite' : 'Favorite'} pressed={fav} busy={busy} onClick={act(() => client.setFlags(item.id, favoriteFlags(!fav)))} />}
          <IconButton icon={Trash} label="Delete" danger busy={busy} onClick={() => client.removeWithUndo([item.id])} />
          {/* Delete stays well away from Copy: a rule, More and Expand between them, or the whole row on phones. */}
          <span aria-hidden className="mx-1 h-4 w-px bg-line narrow:invisible narrow:ml-auto" />
          <IconButton icon={Ellipsis} label="More" onClick={menu.open} />
          {onOpen && <IconButton icon={Maximize2} label="Expand" onClick={() => onOpen(item)} />}
          <button type="button" {...busyClick(busy, pick)} className="flex h-8 items-center gap-1.5 rounded-lg px-2.5 text-sm font-medium text-ink transition-colors hover:bg-ink/6 aria-disabled:opacity-50 narrow:mr-2 narrow:ml-1 narrow:px-3 narrow:ring-1 narrow:ring-line narrow:ring-inset">
            {copied ? <Check aria-hidden strokeWidth={1.75} className="size-4" /> : isFile ? <Download aria-hidden strokeWidth={1.75} className="size-4" /> : <Copy aria-hidden strokeWidth={1.75} className="size-4" />}
            {isFile ? 'Save' : 'Copy'}
          </button>
        </footer>
      )}
      {menu.element}
      {copier.element}
    </article>
  );
}

/**
 * Floating "back to top" button for a scrolling container, shown once it is scrolled down more than a screen.
 * `className` positions it (each shell knows where its bars and floating buttons sit).
 */
export function ScrollToTop({ target, className }: { target: RefObject<HTMLElement | null>; className: string }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const el = target.current;
    if (!el) return;
    const onScroll = (): void => setShown(el.scrollTop > el.clientHeight);
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => el.removeEventListener('scroll', onScroll);
  }, [target]);
  if (!shown) return null;
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  return (
    <button
      type="button"
      title="Back to top"
      aria-label="Back to top"
      onClick={() => target.current?.scrollTo({ top: 0, behavior: reduceMotion ? 'auto' : 'smooth' })}
      className={`flex size-11 animate-pop items-center justify-center rounded-full bg-raised text-muted shadow-float ring-1 ring-line/60 transition-colors hover:text-accent ${className}`}
    >
      <ArrowUp aria-hidden className="size-5" />
    </button>
  );
}

/** A turning ring for work in progress; `className` sets its size and border color. */
export function Spinner({ className = 'size-4 border-accent' }: { className?: string }) {
  return <span aria-hidden className={`shrink-0 animate-spin rounded-full border-2 border-t-transparent ${className}`} />;
}

export function IconButton(props: {
  icon: ComponentType<LucideProps>;
  label: string;
  onClick: () => void;
  pressed?: boolean;
  danger?: boolean;
  disabled?: boolean;
  /** Another action is running: clicks are ignored, but the button keeps focus (see `useBusy`). */
  busy?: boolean;
}) {
  const Icon = props.icon;
  return (
    <button
      type="button"
      title={props.label}
      aria-label={props.label}
      {...busyClick(!!props.busy, props.onClick)}
      disabled={props.disabled}
      {...(props.pressed !== undefined ? { 'aria-pressed': props.pressed } : {})}
      className={`flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors hover:bg-ink/6 disabled:opacity-50 aria-disabled:opacity-50 ${props.danger ? 'text-muted hover:text-danger' : props.pressed ? 'text-accent' : 'text-muted hover:text-ink'}`}
    >
      <Icon aria-hidden strokeWidth={1.75} className={`size-4 ${props.pressed ? 'fill-current' : ''}`} />
    </button>
  );
}

/**
 * A button-like native select that runs an action when picked, then shows its placeholder again ("Transform…", "Export…").
 * With `value` it keeps showing the current choice instead (the language of a text scan).
 */
export function ActionSelect({ icon: Icon, label, placeholder, groups, onPick, busy, value, active = false, compact = false }: {
  icon: ComponentType<LucideProps>;
  label: string;
  placeholder?: string;
  value?: string;
  groups: ReadonlyArray<{ label?: string; options: ReadonlyArray<{ value: string; label: string }> }>;
  onPick: (value: string) => void;
  /** Its action is running: picks are ignored, but the select keeps focus (see `useBusy`). */
  busy?: boolean;
  /** Set to something other than its usual choice: it stands out, as phones show no text. */
  active?: boolean;
  /** Smaller and without an outline, for a line of small text. */
  compact?: boolean;
}) {
  const options = (list: ReadonlyArray<{ value: string; label: string }>): ReactNode => list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>);
  const shown = value === undefined ? placeholder : groups.flatMap((g) => g.options).find((o) => o.value === value)?.label;
  // The button shows the icon and the current choice; the real select lies invisibly on top, so it is as wide
  // as its label (a select is as wide as its longest option) and phones show the icon alone.
  return (
    <label
      title={label}
      className={`relative flex min-w-0 shrink-0 items-center gap-1.5 rounded-lg focus-within:ring-2 focus-within:ring-accent hover:text-ink has-[select[aria-disabled=true]]:opacity-50 ${compact ? 'h-8 px-2 text-xs hover:bg-ink/6' : 'py-1.5 pr-2.5 pl-3 ring-1 ring-line max-sm:px-2.5'} ${active ? 'bg-accent/10 text-accent' : ''}`}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <span aria-hidden className="truncate text-ink max-sm:hidden">{shown}</span>
      <ChevronDown aria-hidden className="size-3.5 shrink-0 text-muted max-sm:hidden" />
      <select
        aria-label={label}
        value={value ?? ''}
        aria-disabled={busy || undefined}
        onChange={(e) => !busy && onPick(e.target.value)}
        className="absolute inset-0 size-full cursor-pointer opacity-0 aria-disabled:cursor-default"
      >
        {value === undefined && <option value="" disabled>{placeholder}</option>}
        {groups.map((g, i) => (g.label ? <optgroup key={g.label} label={g.label}>{options(g.options)}</optgroup> : <Fragment key={i}>{options(g.options)}</Fragment>))}
      </select>
    </label>
  );
}

/** GitHub's mark (from Octicons, MIT); Lucide no longer ships brand logos. */
function GitHubMark({ className }: { className?: string }) {
  return (
    <svg aria-hidden viewBox="0 0 16 16" fill="currentColor" className={className}>
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82.64-.18 1.32-.27 2-.27.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.013 8.013 0 0016 8c0-4.42-3.58-8-8-8z" />
    </svg>
  );
}

/** Opens Clipply's GitHub repository in the browser. `className` colours it for the bar it sits on. */
export function RepoLink({ className }: { className: string }) {
  const client = useClipply();
  return (
    <button
      type="button"
      title="Clipply on GitHub"
      aria-label="Clipply on GitHub"
      onClick={() => void client.openLink(REPO_URL)}
      className={`flex size-8 shrink-0 items-center justify-center rounded-lg transition-colors ${className}`}
    >
      <GitHubMark className="size-4.5" />
    </button>
  );
}

const DAY = 86_400_000;
const WHEN = [
  { value: 'any', label: 'Any time' }, { value: 'today', label: 'Today' }, { value: 'yesterday', label: 'Yesterday' },
  { value: 'week', label: 'Last 7 days' }, { value: 'month', label: 'Last 30 days' },
] as const;
type When = (typeof WHEN)[number]['value'];

/** `choice`: `any`, `this` (no other device's clips, so those without a device label), or `on:` and a name. */
function deviceFilter(choice: string, names: Record<string, string>): Pick<ListFilter, 'devices' | 'notDevices'> {
  if (choice === 'any') return {};
  if (choice === 'this') return { notDevices: Object.keys(names) };
  return { devices: Object.keys(names).filter((id) => `on:${names[id]}` === choice) };
}

/** Whole days in this device's time zone, today included. */
function dateRange(when: When, now: number): Pick<ListFilter, 'from' | 'to'> {
  const midnight = (daysAgo: number): number => {
    const d = new Date(now);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate() - daysAgo).getTime();
  };
  switch (when) {
    case 'any': return {};
    case 'today': return { from: midnight(0) };
    case 'yesterday': return { from: midnight(1), to: midnight(0) };
    case 'week': return { from: midnight(6) };
    case 'month': return { from: midnight(29) };
  }
}

/**
 * Arrow keys move between clips (Up from the first one returns to the search field); Enter/Space then
 * act on the focused clip, as its main button does. In the grid, Left/Right step and Up/Down skip a row.
 */
function moveFocus(e: KeyboardEvent<HTMLElement>, grid: boolean): void {
  if (e.altKey || e.ctrlKey || e.metaKey || !['ArrowDown', 'ArrowUp', ...(grid ? ['ArrowLeft', 'ArrowRight'] : [])].includes(e.key)) return;
  const all = [...e.currentTarget.querySelectorAll<HTMLElement>('[data-clip-primary]')];
  const at = all.findIndex((el) => el.closest('li')?.contains(document.activeElement));
  if (at < 0) return;
  e.preventDefault();
  const rowTop = (el: HTMLElement): number => el.closest('li')!.offsetTop;
  const cols = grid ? Math.max(1, all.filter((el) => rowTop(el) === rowTop(all[0]!)).length) : 1;
  const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' ? -cols : cols;
  const next = at + step;
  if (next < 0) document.querySelector<HTMLElement>('input[type="search"]')?.focus();
  else all[Math.min(next, all.length - 1)]?.focus();
}

export function ClipList(props: {
  filter: ListFilter;
  deviceNames?: Record<string, string>;
  now?: number;
  onOpen?: (item: ClipView, action?: 'scan') => void;
  emptyText?: string;
  /** `grid`: a gallery of tiles (the Media tab). */
  layout?: 'list' | 'grid';
  /** See ClipCard `onPick`. */
  onPick?: () => void;
  /** Clips per page; only that page is fetched from the platform. */
  pageSize?: number;
  /** See ClipCard `censor`. */
  censor?: boolean;
}) {
  const { filter: base, deviceNames = {}, now = Date.now(), onOpen, layout = 'list', onPick, pageSize = 100, censor = false } = props;
  const client = useClipply();
  const [page, setPage] = useState(0);
  const [when, setWhen] = useState<When>('any');
  const [device, setDevice] = useState('any');
  const narrowed = when !== 'any' || device !== 'any';
  const filter: ListFilter = { ...base, ...dateRange(when, now), ...deviceFilter(device, deviceNames) };
  // One choice per name: a phone that was reinstalled has several ids.
  const devices = [...new Set(Object.values(deviceNames))].sort((a, b) => a.localeCompare(b));
  /** How to go on after Paste in order, or why it did not start. */
  const [queue, setQueue] = useState<{ text: string; error: boolean } | null>(null);
  // A new search or filter starts again at the first page.
  const filterKey = JSON.stringify(filter);
  const [pageFor, setPageFor] = useState(filterKey);
  if (pageFor !== filterKey) {
    setPageFor(filterKey);
    setPage(0);
  }
  const { items, total, error } = useClipList({ ...filter, offset: page * pageSize, limit: pageSize });
  const listRef = useRef<HTMLDivElement>(null);
  // null = normal mode; a set = selection mode (bulk favorite / unfavorite / delete).
  const [selected, setSelected] = useState<ReadonlySet<string> | null>(null);
  const pages = Math.max(1, Math.ceil(total / pageSize));
  // Deleting the last clips of the last page moves back to the page that still has some.
  if (items && page > 0 && page >= pages) setPage(pages - 1);
  const goTo = (p: number): void => {
    setPage(p);
    setSelected((s) => (s ? new Set() : s));
    listRef.current?.closest('main')?.scrollTo({ top: 0 });
  };
  if (error) return <p role="alert" className="p-4 text-sm text-danger">Could not load history: {error.message}</p>;
  if (!items) {
    return (
      <div aria-busy="true" className="space-y-2">
        {layout === 'grid' ? (
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
            {[0, 1, 2, 3].map((i) => <div key={i} className="aspect-square animate-pulse rounded-2xl bg-raised" />)}
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-2xl bg-raised" />)
        )}
      </div>
    );
  }
  const empty = items.length === 0 && page === 0;
  if (empty && !narrowed) {
    const EmptyIcon = filter.query ? SearchX : ClipboardList;
    return (
      <div className="mx-auto flex max-w-sm flex-col items-center gap-4 py-16 text-center">
        <span aria-hidden className="flex size-16 items-center justify-center rounded-2xl bg-raised text-accent shadow-card ring-1 ring-line/50"><EmptyIcon className="size-7" /></span>
        <p className="text-base text-muted">{filter.query ? `Nothing matches “${filter.query}”.` : props.emptyText ?? 'Nothing copied yet.'}</p>
      </div>
    );
  }
  const visible = selected ? [...selected].filter((id) => items.some((i) => i.id === id)) : [];
  const toggle = (id: string): void =>
    setSelected((s) => {
      const next = new Set(s);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const bulk = (fn: (ids: string[]) => Promise<unknown>) => (): void => void fn(visible).then(() => setSelected(null));
  const textIds = visible.filter((id) => TEXT_KINDS.has(items.find((i) => i.id === id)!.meta.kind));
  // In the order they were picked, one per line; images and files are left out.
  const copySelected = async (ids: string[]): Promise<void> => {
    const texts: string[] = [];
    for (const id of ids) {
      const body = new TextDecoder().decode(await client.readBody(id));
      texts.push(items.find((i) => i.id === id)?.meta.kind === 'html' ? htmlToText(body) : body.trimEnd());
    }
    await client.copyText(texts.join('\n'));
  };
  return (
    <div ref={listRef} className="space-y-1" onKeyDown={(e) => moveFocus(e, layout === 'grid')}>
      <div role="toolbar" aria-label="Selection" className="flex min-h-8 flex-wrap items-center gap-1 text-sm text-muted">
        {selected ? (
          <>
            <span className="mr-auto font-medium text-ink">{visible.length} selected</span>
            <IconButton icon={CheckSquare} label={pages > 1 ? 'Select all on this page' : 'Select all'} onClick={() => setSelected(new Set(items.map((i) => i.id)))} />
            <IconButton icon={Copy} label={`Copy ${textIds.length} as text`} disabled={!textIds.length} onClick={bulk(() => copySelected(textIds))} />
            <IconButton
              icon={ListOrdered}
              label={`Paste ${textIds.length} in order`}
              disabled={textIds.length < 2}
              onClick={() =>
                void client.pasteInOrder(textIds).then(
                  (text) => {
                    setQueue({ text, error: false });
                    setSelected(null);
                  },
                  (e: unknown) => setQueue({ text: friendlyError(e), error: true }),
                )
              }
            />
            <IconButton icon={Star} label="Favorite selected" disabled={!visible.length} onClick={bulk((ids) => Promise.all(ids.map((id) => client.setFlags(id, favoriteFlags(true)))))} />
            <IconButton icon={StarOff} label="Unfavorite selected" disabled={!visible.length} onClick={bulk((ids) => Promise.all(ids.map((id) => client.setFlags(id, favoriteFlags(false)))))} />
            <IconButton
              icon={Trash}
              label="Delete selected"
              danger
              disabled={!visible.length}
              onClick={() => {
                client.removeWithUndo(visible);
                setSelected(null);
              }}
            />
            <IconButton icon={X} label="Cancel selection" onClick={() => setSelected(null)} />
          </>
        ) : (
          <>
            <span className="mr-auto text-xs tabular-nums">{total} {total === 1 ? 'clip' : 'clips'}</span>
            {(devices.length > 0 || device !== 'any') && (
              <ActionSelect
                icon={MonitorSmartphone} label="Copied on" value={device} active={device !== 'any'} onPick={setDevice} compact
                groups={[{ options: [{ value: 'any', label: 'All devices' }, { value: 'this', label: 'This device' }, ...devices.map((name) => ({ value: `on:${name}`, label: name }))] }]}
              />
            )}
            <ActionSelect icon={CalendarDays} label="Copied when" value={when} active={when !== 'any'} onPick={(v) => setWhen(v as When)} compact groups={[{ options: WHEN }]} />
            <button type="button" onClick={() => setSelected(new Set())} className="-mr-2 rounded-lg px-2 py-1 text-xs font-medium text-ink hover:bg-ink/6">Select</button>
          </>
        )}
      </div>
      {queue && (
        <p role={queue.error ? 'alert' : 'status'} className={`flex items-center gap-2 rounded-lg bg-accent/10 py-1 pr-1 pl-3 text-sm ${queue.error ? 'text-danger' : 'text-ink'}`}>
          <span className="min-w-0 flex-1">{queue.text}</span>
          <IconButton icon={X} label="Dismiss" onClick={() => setQueue(null)} />
        </p>
      )}
      {empty ? (
        <p className="py-16 text-center text-base text-muted">No clips from that device or time.</p>
      ) : layout === 'grid' ? (
        <ul className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">
          {items.map((item) => (
            <li key={item.id}>
              <MediaTile item={item} now={now} deviceName={deviceNames[item.meta.originDeviceId]} onOpen={onOpen} censor={censor} {...(selected ? { selected: selected.has(item.id), onSelect: () => toggle(item.id) } : {})} />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="divide-y divide-line overflow-hidden bg-raised max-sm:-mx-4 max-sm:border-y max-sm:border-line sm:rounded-2xl sm:ring-1 sm:ring-line">
          {items.map((item) => (
            <li key={item.id}>
              <ClipCard
                item={item} now={now} deviceName={deviceNames[item.meta.originDeviceId]} onOpen={onOpen} onPick={onPick} censor={censor}
                {...(selected ? { selected: selected.has(item.id), order: visible.indexOf(item.id) + 1, onSelect: () => toggle(item.id) } : {})}
              />
            </li>
          ))}
        </ul>
      )}
      <Pager page={page} pageSize={pageSize} total={total} onPage={goTo} />
    </div>
  );
}

/** Previous and next under a list; nothing while everything fits on one page. */
export function Pager({ page, pageSize, total, onPage }: { page: number; pageSize: number; total: number; onPage: (page: number) => void }) {
  if (total <= pageSize) return null;
  return (
    <nav aria-label="Pages" className="flex flex-wrap items-center justify-center gap-2 pt-2 text-sm text-muted">
      <button type="button" disabled={page === 0} onClick={() => onPage(page - 1)} className="flex items-center gap-1 rounded-lg bg-raised py-1.5 pr-3.5 pl-2.5 font-medium ring-1 ring-line hover:text-ink disabled:opacity-40">
        <ChevronLeft aria-hidden className="size-4" /> Previous
      </button>
      <span aria-live="polite" className="px-1 tabular-nums">
        {page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total}
      </span>
      <button type="button" disabled={(page + 1) * pageSize >= total} onClick={() => onPage(page + 1)} className="flex items-center gap-1 rounded-lg bg-raised py-1.5 pr-2.5 pl-3.5 font-medium ring-1 ring-line hover:text-ink disabled:opacity-40">
        Next <ChevronRight aria-hidden className="size-4" />
      </button>
    </nav>
  );
}

/**
 * One gallery tile: the image thumbnail, or a file's icon, name and size, with copy (images), download,
 * favorite and delete. Delete is the same as in the list, so the clip also leaves the Clipboard tab and
 * goes to the trash on every device. Clicking the preview opens the viewer.
 */
export function MediaTile({ item, now, deviceName, onOpen, selected, onSelect, censor }: CardProps) {
  const client = useClipply();
  const { meta } = item;
  const isFile = meta.kind === 'file';
  const thumb = useThumbUrl(item.id, !isFile && item.hasThumb);
  const { blurred, eye } = useCensor(!!censor && !!thumb);
  const fav = isFavorite(meta);
  const name = isFile ? meta.file?.name ?? 'File' : meta.title ?? 'Image';
  const KindIcon = KIND_ICON[meta.kind];
  const pending = isPendingId(item.id);
  const { busy, act } = useBusy();
  const [copied, setCopied] = useState(false);
  const copy = act(async () => {
    await client.copy(item.id);
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  });
  const open = (): void => {
    if (onOpen) return onOpen(item);
    void (isFile ? client.saveFile(item.id) : copy());
  };

  return (
    <article
      aria-label={`${KIND_LABEL[meta.kind]} item`}
      className={`relative flex h-full flex-col overflow-hidden rounded-2xl bg-raised ring-1 ${
        selected ? 'ring-2 ring-accent' : 'shadow-card ring-line'
      }`}
    >
      <button
        type="button"
        onClick={onSelect ?? open}
        disabled={pending && !onSelect}
        {...(onSelect ? { 'aria-pressed': !!selected } : {})}
        data-clip-primary
        aria-label={`${onSelect ? 'Select' : 'Open'} ${name}`}
        title={name}
        className="block w-full cursor-pointer scroll-mt-48 scroll-mb-6 rounded-t-2xl text-left focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent"
      >
        <div className="relative flex aspect-4/3 items-center justify-center bg-surface">
          {thumb ? (
            <>
              <img src={thumb} alt={meta.title ?? 'Clipboard image'} loading="lazy" className="size-full object-cover" />
              {blurred && <CensorOverlay />}
            </>
          ) : (
            <span aria-hidden className="text-muted">
              <KindIcon strokeWidth={1.25} className="size-10" />
            </span>
          )}
        </div>
        <div className="px-3 pt-2.5">
          <p className="truncate text-sm font-medium text-ink">{name}</p>
          <p className="truncate text-xs text-muted">
            {pending ? (
              <span role="status" className="font-medium text-accent">Saving…</span>
            ) : copied ? (
              <span role="status" className="font-medium text-accent">Copied</span>
            ) : (
              meta.expiresAt !== undefined ? formatDeletesIn(meta.expiresAt, now) : <>{formatBytes(meta.size)} · <time dateTime={new Date(meta.createdAt).toISOString()}>{formatRelative(meta.createdAt, now)}</time></>
            )}
          </p>
          {/* Always takes its line, so every tile in the gallery is the same height. */}
          <p className="truncate text-xs text-muted" {...(deviceName ? { title: `Copied on ${deviceName}` } : { 'aria-hidden': true })}>{deviceName ? `from ${deviceName}` : '\u00a0'}</p>
        </div>
      </button>
      {onSelect ? (
        <span aria-hidden className="pointer-events-none absolute top-2 left-2 rounded-md bg-raised/90 p-0.5">
          {selected ? <CheckSquare className="size-4 text-accent" /> : <Square className="size-4 text-muted" />}
        </span>
      ) : pending ? (
        <div aria-hidden className="mt-auto h-9" />
      ) : (
        <footer className="mt-auto flex items-center px-1 pt-1 pb-1">
          {!isFile && <IconButton icon={Copy} label="Copy" busy={busy} onClick={() => void copy()} />}
          {eye}
          <IconButton icon={Download} label="Download" busy={busy} onClick={act(async () => void (await client.saveFile(item.id)))} />
          <IconButton icon={Star} label={fav ? 'Unfavorite' : 'Favorite'} pressed={fav} busy={busy} onClick={act(() => client.setFlags(item.id, favoriteFlags(!fav)))} />
          <span className="ml-auto"><IconButton icon={Trash} label="Delete" danger busy={busy} onClick={() => client.removeWithUndo([item.id])} /></span>
        </footer>
      )}
    </article>
  );
}
