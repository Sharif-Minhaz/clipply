import { Fragment, useEffect, useRef, useState, type ComponentType, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { ArrowUp, Check, CheckSquare, ChevronDown, ChevronLeft, ChevronRight, ClipboardList, Code, Copy, Download, ExternalLink, EyeOff, File, Maximize2, Image, Link, Pilcrow, ScanText, Search, SearchX, Square, Star, StarOff, Trash, Type, X, type LucideProps } from 'lucide-react';
import { REPO_URL, type ClipKind } from '@clipply/shared-schemas';
import type { ClipView, ListFilter } from '@clipply/sync-engine';
import { htmlToText } from '@clipply/sync-engine/html';

import { useClipply } from './client';
import { isPendingId } from './optimistic';
import { busyClick, useBusy, useClipList, useLinkPreview, useLongPress, useThumbUrl } from './hooks';
import { MenuSheet } from './menuSheet';
import { formatBytes, formatRelative } from './time';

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
    <label className="flex items-center gap-2 rounded-full bg-raised px-4 py-2 shadow-card ring-1 ring-line/60 focus-within:ring-2 focus-within:ring-accent in-data-hero:gap-2 in-data-hero:bg-white/12 in-data-hero:px-3.5 in-data-hero:py-2 in-data-hero:shadow-none in-data-hero:ring-white/20 in-data-hero:backdrop-blur in-data-hero:focus-within:ring-white/70">
      <Search aria-hidden className="size-4.5 shrink-0 text-accent in-data-hero:size-4.5 in-data-hero:text-white/80" />
      <input
        ref={inputRef}
        type="search"
        aria-label="Search clipboard history"
        placeholder="Search your clips"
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
        className="w-full bg-transparent text-base text-ink placeholder:text-muted focus:outline-none in-data-hero:text-white in-data-hero:placeholder:text-white/75"
      />
      {shortcut && !value && (
        <kbd aria-hidden className="hidden shrink-0 rounded-lg bg-surface px-2 py-0.5 font-sans text-xs whitespace-nowrap text-muted sm:inline in-data-hero:bg-white/10 in-data-hero:text-white/75">{shortcut}</kbd>
      )}
    </label>
  );
}

/**
 * Pills on the page, each in its kind's hue like the cards it keeps; glass pills inside a `data-hero` header. Below `sm` (phones) only the icons show, so the
 * row stays on one line; the label is still the button's accessible name and tooltip.
 */
export function KindFilter({ value, onChange, options }: { value: readonly ClipKind[]; onChange: (v: ClipKind[]) => void; options?: readonly ClipKind[] | undefined }) {
  const toggle = (kind: ClipKind): void =>
    onChange(value.includes(kind) ? value.filter((k) => k !== kind) : [...value, kind]);
  return (
    <div role="group" aria-label="Filter by type" className="grid grid-cols-6 gap-1.5 sm:flex sm:flex-wrap in-data-hero:gap-1.5">
      {(options ?? (Object.keys(KIND_LABEL) as ClipKind[])).map((kind) => {
        const on = value.includes(kind);
        const Icon = KIND_ICON[kind];
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={on}
            title={KIND_LABEL[kind]}
            onClick={() => toggle(kind)}
            style={{ '--kind': `var(--color-kind-${kind})` } as CSSProperties}
            className={`flex items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-sm ring-1 transition in-data-hero:py-1 in-data-hero:shadow-none max-sm:h-9.5 max-sm:rounded-xl ${
              on
                ? 'bg-[color-mix(in_srgb,var(--kind)_14%,var(--color-raised))] font-semibold text-kind-strong shadow-card ring-2 ring-(--kind)/70 in-data-hero:bg-white in-data-hero:text-strip in-data-hero:ring-white'
                : 'bg-raised font-medium text-ink shadow-card ring-line/60 hover:ring-(--kind)/50 in-data-hero:bg-white/10 in-data-hero:text-white in-data-hero:ring-white/15 in-data-hero:hover:bg-white/20'
            }`}
          >
            <Icon aria-hidden className="size-4.5 text-(--kind) sm:size-4 in-data-hero:size-4 in-data-hero:text-current" />
            <span className="max-sm:sr-only">{KIND_LABEL[kind]}</span>
          </button>
        );
      })}
    </div>
  );
}

/**
 * Search and type filters at the top of the page; sticks while the list scrolls.
 * `hero`: the dark gradient header with rounded bottom (phones). Otherwise it floats on the page (desktop):
 * clips scrolling under it blur and fade out instead of meeting an edge.
 * `heading` sits above the search and scrolls away; the search and filters stay.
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
    <div
      {...(props.hero ? { 'data-hero': '' } : {})}
      className={`sticky z-10 ${
        props.hero
          ? `isolate rounded-b-3xl bg-hero px-3 pt-2 pb-2.5 text-white shadow-[0_12px_24px_-14px_rgb(8_40_48/0.7)] ${props.heading ? '-top-10' : 'top-0'}`
          : 'top-0 px-6 pt-4 pb-2 before:pointer-events-none before:absolute before:inset-x-0 before:top-0 before:-bottom-5 before:-z-10 before:veil'
      }`}
    >
      <div className={`mx-auto max-w-3xl space-y-2`}>
        {/* h-8 + the pt-2 above = the 2.5rem the hero header sticks above the top (-top-10). */}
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
  onSelect?: (() => void) | undefined;
  /** Called after a copy started from the keyboard (Enter/Space), e.g. to hide the desktop window for pasting. */
  onPick?: (() => void) | undefined;
  /** Blur the image thumbnail (the "Censor screenshots" setting); the viewer still shows it. */
  censor?: boolean | undefined;
}

/** Blur laid over an image thumbnail; the image itself is untouched and clicks pass through to the card. */
function CensorOverlay() {
  return (
    // Light enough to tell images apart by shape and colour, too strong to read text in them.
    <span aria-hidden data-censor className="pointer-events-none absolute inset-0 rounded-[inherit] backdrop-blur-[7px]">
      <EyeOff className="absolute right-1.5 bottom-1.5 size-4 text-white drop-shadow-[0_1px_2px_rgb(0_0_0_/0.7)]" />
    </span>
  );
}

export function ClipCard({ item, now, deviceName, onOpen, selected, onSelect, onPick, censor }: CardProps) {
  const client = useClipply();
  const { meta } = item;
  const KindIcon = KIND_ICON[meta.kind];
  const thumb = useThumbUrl(item.id, item.hasThumb);
  const link = useLinkPreview(item.id, meta.kind === 'url');
  const { busy, act } = useBusy();
  const [copying, setCopying] = useState(false);
  const [copied, setCopied] = useState(false);
  const isFile = meta.kind === 'file';
  const fav = isFavorite(meta);
  // Shown optimistically while the add is still being stored; nothing to act on yet.
  const pending = isPendingId(item.id);
  // A link: Ctrl+click opens it, holding (phones) or right-clicking offers open, copy and details.
  const isLink = meta.kind === 'url' && !onSelect && !pending;
  const [menu, setMenu] = useState(false);
  const hold = useLongPress(() => setMenu(true));
  // Files cannot go on the clipboard, so their primary action is Save.
  const primary = async (): Promise<void> => {
    if (isFile) return void (await client.saveFile(item.id));
    // An older synced image may still have to be downloaded first.
    setCopying(true);
    try {
      await client.copy(item.id);
    } finally {
      setCopying(false);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };
  // `detail` is 0 when Enter/Space (not a pointer) clicked the button.
  const pick = (e: MouseEvent<HTMLButtonElement>): void => {
    if (isLink && (e.ctrlKey || e.metaKey)) return void act(() => client.openUrl(item.id))();
    const byKeyboard = e.detail === 0;
    void act(async () => {
      await primary();
      if (byKeyboard && !isFile) onPick?.();
    })();
  };

  return (
    <article
      aria-label={`${KIND_LABEL[meta.kind]} item`}
      style={{ '--kind': `var(--color-kind-${meta.kind})` } as CSSProperties}
      className={`@container relative isolate grid grid-cols-[auto_minmax(0,1fr)] items-center gap-x-3 gap-y-1 rounded-2xl bg-raised py-2.5 pr-3 pl-4 ring-1 transition-shadow max-sm:gap-x-2.5 max-sm:py-2 max-sm:pr-2.5 max-sm:pl-3.5 ${
        selected ? 'ring-2 ring-accent' : 'shadow-card ring-line/50 hover:shadow-card-hover hover:ring-(--kind)/30'
      }`}
    >
      {/* A clipped strip rather than a border-left, which bends around the radius; its hue glows faintly into the card. */}
      <span aria-hidden className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit] bg-[linear-gradient(90deg,color-mix(in_srgb,var(--kind)_7%,transparent),transparent_7rem)]">
        <span className="absolute inset-y-0 left-0 w-1.5 bg-linear-to-b from-(--kind) to-[color-mix(in_srgb,var(--kind)_60%,var(--color-raised))] max-sm:w-1" />
      </span>
      <span aria-hidden className="pad flex size-10 items-center justify-center self-start [--pad:var(--kind)] max-sm:size-7 max-sm:rounded-lg sm:row-span-3">
        <KindIcon className="size-4.5 max-sm:size-4" />
      </span>
      {/* Sized by the card, not the window (a narrow desktop window still has its sidebar): with a device name and no room, the time gets its own line. */}
      <header className="flex min-w-0 items-center gap-2 text-xs text-muted">
        {onSelect && (selected ? <CheckSquare aria-hidden className="size-4 shrink-0 text-accent" /> : <Square aria-hidden className="size-4 shrink-0" />)}
        <div className={`flex min-w-0 flex-1 gap-x-2 ${deviceName ? 'flex-col @lg:flex-row @lg:items-center' : 'items-center'}`}>
          <span className="flex min-w-0 items-center gap-2">
            <span className="shrink-0 text-sm font-semibold text-(--kind)">{KIND_LABEL[meta.kind]}</span>
            {isFavorite(meta) && <Star aria-label="Favorite" className="size-3.5 shrink-0 fill-accent text-accent" />}
            {meta.title && <span className="truncate font-semibold text-ink">{meta.title}</span>}
          </span>
          <span className={deviceName ? 'min-w-0 truncate @lg:ml-auto' : 'ml-auto shrink-0 whitespace-nowrap'}>
            {copying || pending ? (
              <span role="status" className="flex items-center gap-1 font-semibold text-accent">
                <Spinner className="size-3.5 border-accent" /> {pending ? 'Saving…' : 'Copying…'}
              </span>
            ) : copied ? (
              <span role="status" className="flex items-center gap-1 font-semibold text-accent"><Check aria-hidden className="size-4" /> Copied</span>
            ) : (
              <>
                <time dateTime={new Date(meta.createdAt).toISOString()}>{formatRelative(meta.createdAt, now)}</time>
                {deviceName && <span title={`Copied on ${deviceName}`}>, from {deviceName}</span>}
              </>
            )}
          </span>
        </div>
        {onOpen && !onSelect && !pending && <span className="-my-1"><IconButton icon={Maximize2} label="Expand" tile onClick={() => onOpen(item)} /></span>}
      </header>

      <button
        type="button"
        data-clip-primary
        {...busyClick(busy && !onSelect, onSelect ?? pick)}
        disabled={pending && !onSelect}
        {...(onSelect ? { 'aria-pressed': !!selected } : {})}
        title={onSelect ? undefined : isFile ? 'Click to save' : isLink ? 'Click to copy, Ctrl+click to open' : 'Click to copy'}
        aria-label={`${onSelect ? 'Select' : isFile ? 'Save' : 'Copy'} ${KIND_LABEL[meta.kind].toLowerCase()} item`}
        {...(isLink ? hold : {})}
        className="col-span-2 block w-full min-w-0 cursor-pointer scroll-mt-40 scroll-mb-6 rounded-lg py-0.5 text-left focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent disabled:cursor-default aria-disabled:cursor-default pointer-coarse:select-none sm:col-span-1 sm:col-start-2"
      >
        {meta.kind === 'image' ? (
          thumb ? (
            <span className="relative block w-fit rounded-lg">
              <img src={thumb} alt={meta.title ?? 'Clipboard image'} className="block max-h-36 rounded-lg border border-line object-contain max-sm:max-h-28" />
              {censor && <CensorOverlay />}
            </span>
          ) : (
            <div className="flex h-20 items-center justify-center rounded-lg bg-surface text-sm text-muted">Image</div>
          )
        ) : meta.kind === 'url' ? (
          <div className="space-y-1.5">
            <p className="line-clamp-2 break-words text-sm leading-snug text-(--kind) underline decoration-(--kind)/40 underline-offset-2">{item.preview}</p>
            {(link.imageUrl || link.title) && (
              <div className="overflow-hidden rounded-lg border border-line bg-surface">
                {link.imageUrl && <img src={link.imageUrl} alt="" loading="lazy" className="max-h-40 w-full object-cover" />}
                {link.title && <p className="line-clamp-2 px-3 py-1.5 text-sm font-semibold text-ink">{link.title}</p>}
              </div>
            )}
          </div>
        ) : (
          <p className={`line-clamp-3 break-words whitespace-pre-wrap text-ink ${meta.kind === 'code' ? 'font-mono text-[0.8125rem] leading-normal max-sm:text-[0.78rem]' : 'text-sm leading-snug'}`}>
            {item.preview}
          </p>
        )}
      </button>

      {!onSelect && !pending && <footer className="col-span-2 -ml-2 flex items-center gap-0.5 sm:col-span-1 sm:col-start-2">
        {meta.kind === 'image' && <IconButton icon={Download} label="Save" busy={busy} onClick={act(async () => void (await client.saveFile(item.id)))} />}
        {meta.kind === 'image' && onOpen && <IconButton icon={ScanText} label="Copy text from image" busy={busy} onClick={() => onOpen(item, 'scan')} />}
        <IconButton icon={Star} label={fav ? 'Unfavorite' : 'Favorite'} pressed={fav} busy={busy} onClick={act(() => client.setFlags(item.id, favoriteFlags(!fav)))} />
        <IconButton icon={Trash} label="Delete" danger busy={busy} onClick={act(() => client.remove([item.id]))} />
        <button
          type="button"
          {...busyClick(busy, pick)}
          className="pad ml-auto flex items-center gap-1.5 px-4 py-1.5 text-sm font-semibold transition [--pad:var(--kind)] hover:brightness-95 aria-disabled:opacity-50 max-sm:gap-1 max-sm:px-3.5 max-sm:py-1.5 max-sm:text-[0.8125rem]"
        >
          {isFile ? <Download aria-hidden className="size-4 max-sm:size-3.5" /> : <Copy aria-hidden className="size-4 max-sm:size-3.5" />}
          {isFile ? 'Save' : 'Copy'}
        </button>
      </footer>}
      {menu && (
        <MenuSheet
          title={item.preview}
          mono
          onClose={() => setMenu(false)}
          items={[
            { label: 'Open in browser', icon: ExternalLink, run: () => void act(() => client.openUrl(item.id))() },
            { label: 'Copy link', icon: Copy, run: () => void act(primary)() },
            ...(onOpen ? [{ label: 'Details', icon: Maximize2, run: () => onOpen(item) }] : []),
          ]}
        />
      )}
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
  /** A soft square behind the icon, for an action that stands alone. */
  tile?: boolean;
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
      className={`flex size-8 items-center justify-center transition disabled:opacity-50 aria-disabled:opacity-50 ${
        props.tile ? 'pad hover:brightness-95' : `rounded-full hover:bg-surface ${props.danger ? 'text-muted hover:text-danger' : props.pressed ? 'text-accent' : 'text-muted hover:text-ink'}`
      }`}
    >
      <Icon aria-hidden className={`size-4 ${props.pressed ? 'fill-current' : ''}`} />
    </button>
  );
}

/**
 * A pill-shaped native select that runs an action when picked, then shows its placeholder again ("Transform…", "Export…").
 * With `value` it keeps showing the current choice instead (the language of a text scan).
 */
export function ActionSelect({ icon: Icon, label, placeholder, groups, onPick, busy, value }: {
  icon: ComponentType<LucideProps>;
  label: string;
  placeholder?: string;
  value?: string;
  groups: ReadonlyArray<{ label?: string; options: ReadonlyArray<{ value: string; label: string }> }>;
  onPick: (value: string) => void;
  /** Its action is running: picks are ignored, but the select keeps focus (see `useBusy`). */
  busy?: boolean;
}) {
  const options = (list: ReadonlyArray<{ value: string; label: string }>): ReactNode => list.map((o) => <option key={o.value} value={o.value}>{o.label}</option>);
  const shown = value === undefined ? placeholder : groups.flatMap((g) => g.options).find((o) => o.value === value)?.label;
  // The pill shows the icon and the current choice; the real select lies invisibly on top, so the pill is as wide
  // as its label (a select is as wide as its longest option) and phones show the icon alone.
  return (
    <label
      title={label}
      className="relative flex min-w-0 shrink-0 items-center gap-1.5 rounded-full py-1.5 pr-2.5 pl-3 ring-1 ring-line focus-within:ring-2 focus-within:ring-accent hover:text-ink has-[select[aria-disabled=true]]:opacity-50 max-sm:px-2.5"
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
      className={`flex size-8 shrink-0 items-center justify-center rounded-full transition-colors ${className}`}
    >
      <GitHubMark className="size-4.5" />
    </button>
  );
}

const TEXT_KINDS: ReadonlySet<ClipKind> = new Set(['text', 'url', 'code', 'html']);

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
  const { filter, deviceNames = {}, now = Date.now(), onOpen, layout = 'list', onPick, pageSize = 100, censor = false } = props;
  const client = useClipply();
  const [page, setPage] = useState(0);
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
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
            {[0, 1, 2, 3].map((i) => <div key={i} className="aspect-square animate-pulse rounded-2xl bg-raised" />)}
          </div>
        ) : (
          [0, 1, 2].map((i) => <div key={i} className="h-20 animate-pulse rounded-2xl bg-raised" />)
        )}
      </div>
    );
  }
  if (items.length === 0 && page === 0) {
    const EmptyIcon = filter.query ? SearchX : ClipboardList;
    return (
      <div className="mx-auto flex max-w-sm flex-col items-center gap-4 py-16 text-center">
        <span aria-hidden className="flex size-16 items-center justify-center rounded-3xl bg-raised text-accent shadow-card ring-1 ring-line/50"><EmptyIcon className="size-7" /></span>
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
    <div ref={listRef} className="space-y-2" onKeyDown={(e) => moveFocus(e, layout === 'grid')}>
      <div role="toolbar" aria-label="Selection" className="flex min-h-8 flex-wrap items-center gap-1 text-sm text-muted">
        {selected ? (
          <>
            <span className="mr-auto font-semibold text-ink">{visible.length} selected</span>
            <IconButton icon={CheckSquare} label={pages > 1 ? 'Select all on this page' : 'Select all'} onClick={() => setSelected(new Set(items.map((i) => i.id)))} />
            <IconButton icon={Copy} label={`Copy ${textIds.length} as text`} disabled={!textIds.length} onClick={bulk(() => copySelected(textIds))} />
            <IconButton icon={Star} label="Favorite selected" disabled={!visible.length} onClick={bulk((ids) => Promise.all(ids.map((id) => client.setFlags(id, favoriteFlags(true)))))} />
            <IconButton icon={StarOff} label="Unfavorite selected" disabled={!visible.length} onClick={bulk((ids) => Promise.all(ids.map((id) => client.setFlags(id, favoriteFlags(false)))))} />
            <IconButton
              icon={Trash}
              label="Delete selected"
              danger
              disabled={!visible.length}
              onClick={() => window.confirm(`Delete ${visible.length} item${visible.length === 1 ? '' : 's'}?`) && bulk((ids) => client.remove(ids))()}
            />
            <IconButton icon={X} label="Cancel selection" onClick={() => setSelected(null)} />
          </>
        ) : (
          <>
            <span className="px-1 text-xs tabular-nums">{total} {total === 1 ? 'clip' : 'clips'}</span>
            <button type="button" onClick={() => setSelected(new Set())} className="ml-auto rounded-full px-3 py-1 font-medium text-accent hover:bg-accent/10">Select</button>
          </>
        )}
      </div>
      {layout === 'grid' ? (
        <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5">
          {items.map((item) => (
            <li key={item.id}>
              <MediaTile item={item} now={now} deviceName={deviceNames[item.meta.originDeviceId]} onOpen={onOpen} censor={censor} {...(selected ? { selected: selected.has(item.id), onSelect: () => toggle(item.id) } : {})} />
            </li>
          ))}
        </ul>
      ) : (
        <ul className="space-y-2">
          {items.map((item) => (
            <li key={item.id}>
              <ClipCard
                item={item} now={now} deviceName={deviceNames[item.meta.originDeviceId]} onOpen={onOpen} onPick={onPick} censor={censor}
                {...(selected ? { selected: selected.has(item.id), onSelect: () => toggle(item.id) } : {})}
              />
            </li>
          ))}
        </ul>
      )}
      {pages > 1 && (
        <nav aria-label="Pages" className="flex flex-wrap items-center justify-center gap-2 pt-2 text-sm text-muted">
          <button type="button" disabled={page === 0} onClick={() => goTo(page - 1)} className="flex items-center gap-1 rounded-full bg-raised py-1.5 pr-3.5 pl-2.5 font-medium ring-1 ring-line hover:text-ink disabled:opacity-40">
            <ChevronLeft aria-hidden className="size-4" /> Previous
          </button>
          <span aria-live="polite" className="px-1 tabular-nums">
            {page * pageSize + 1}–{Math.min(total, (page + 1) * pageSize)} of {total}
          </span>
          <button type="button" disabled={page >= pages - 1} onClick={() => goTo(page + 1)} className="flex items-center gap-1 rounded-full bg-raised py-1.5 pr-2.5 pl-3.5 font-medium ring-1 ring-line hover:text-ink disabled:opacity-40">
            Next <ChevronRight aria-hidden className="size-4" />
          </button>
        </nav>
      )}
    </div>
  );
}

/**
 * One gallery tile: the image thumbnail, or a file's icon, name and size, with copy (images), download,
 * favorite and delete. Delete is the same library removal as the list, so the clip also leaves the
 * Clipboard tab and the deletion syncs to other devices. Clicking the preview opens the viewer.
 */
export function MediaTile({ item, now, deviceName, onOpen, selected, onSelect, censor }: CardProps) {
  const client = useClipply();
  const { meta } = item;
  const isFile = meta.kind === 'file';
  const thumb = useThumbUrl(item.id, !isFile && item.hasThumb);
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
      style={{ '--kind': `var(--color-kind-${meta.kind})` } as CSSProperties}
      className={`relative flex h-full flex-col overflow-hidden rounded-2xl bg-raised ring-1 transition-shadow ${
        selected ? 'ring-2 ring-accent' : 'shadow-card ring-line/50 hover:shadow-card-hover hover:ring-(--kind)/30'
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
        <div className="relative flex aspect-square items-center justify-center bg-surface">
          {thumb ? (
            <>
              <img src={thumb} alt={meta.title ?? 'Clipboard image'} loading="lazy" className="size-full object-cover" />
              {censor && <CensorOverlay />}
            </>
          ) : (
            <span aria-hidden className="pad flex size-14 items-center justify-center rounded-2xl [--pad:var(--kind)]">
              <KindIcon className="size-7" />
            </span>
          )}
        </div>
        <div className="space-y-0.5 px-2.5 pt-1.5">
          <p className="truncate text-sm font-semibold text-ink">{name}</p>
          <p className="truncate text-xs text-muted">
            {pending ? (
              <span role="status" className="font-semibold text-accent">Saving…</span>
            ) : copied ? (
              <span role="status" className="font-semibold text-accent">Copied</span>
            ) : (
              <>{formatBytes(meta.size)} · <time dateTime={new Date(meta.createdAt).toISOString()}>{formatRelative(meta.createdAt, now)}</time></>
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
        <footer className="mt-auto flex items-center gap-0.5 px-1 pb-1">
          {!isFile && <IconButton icon={Copy} label="Copy" busy={busy} onClick={() => void copy()} />}
          <IconButton icon={Download} label="Download" busy={busy} onClick={act(async () => void (await client.saveFile(item.id)))} />
          <IconButton icon={Star} label={fav ? 'Unfavorite' : 'Favorite'} pressed={fav} busy={busy} onClick={act(() => client.setFlags(item.id, favoriteFlags(!fav)))} />
          <span className="ml-auto"><IconButton icon={Trash} label="Delete" danger busy={busy} onClick={act(() => client.remove([item.id]))} /></span>
        </footer>
      )}
    </article>
  );
}
