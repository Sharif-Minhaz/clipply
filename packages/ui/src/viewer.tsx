import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Check, Copy, Download, Ellipsis, ExternalLink, Maximize, Pencil, QrCode, RefreshCw, Save, Scan, ScanText, Trash, WandSparkles, X, ZoomIn, ZoomOut } from 'lucide-react';
import type { ClipView } from '@clipply/sync-engine';
import { deletesAt, withFlags } from '@clipply/sync-engine/flags';

import { useClipply } from './client';
import { useClipMenu } from './clipMenu';
import { useCopyClip } from './copyClip';
import { busyClick, useTouchGestures, zoomScroller } from './hooks';
import { ActionSelect, IconButton, KIND_ICON, KIND_LABEL, Spinner } from './components';
import { ImageEditor } from './imageEditor';
import { ImageExport } from './imageExport';
import { decode } from './imageTools';
import { ScanLanguagePicker, scanLanguages, useScanLanguage, type ScanLanguage } from './ocrLanguages';
import { findQr, isWebLink } from './qr';
import { formatBytes, formatDeletesIn, formatRelative } from './time';
import { AUTO_PREVIEW_BYTES, FilePreview, PreviewGate, previewKind } from './filePreview';
import { RichText } from './richText';
import { TRANSFORMS, type TextTransform } from './transforms';

const ZOOM_STEPS = [0.25, 0.5, 0.75, 1, 1.5, 2, 3, 4];

/** An outlined pill for a pane's secondary actions (Edit). */
const pillClass = 'flex items-center gap-1.5 rounded-lg px-3 py-1.5 ring-1 ring-line hover:bg-raised hover:text-ink';

/**
 * One item, full screen on phones and a centred card from `sm` up: a top bar (close, kind, title,
 * one line of details, delete), the content, and a bottom bar with the main actions. Plaintext
 * stays in memory.
 */
/** `action: 'scan'` (images): start copying the image's text as soon as it opens. */
/** `onPick`: after the edited image is copied to paste somewhere (Copy & close), e.g. to hide the desktop window. */
export function ItemViewer({ item, onClose, deviceName, action, onPick }: { item: ClipView; onClose: () => void; deviceName?: string | undefined; action?: 'scan' | undefined; onPick?: (() => void) | undefined }) {
  const client = useClipply();
  // `item` is as it was when opened; changes made here show here.
  const [meta, setMeta] = useState(item.meta);
  const menu = useClipMenu({ ...item, meta }, [], (flags) => setMeta((m) => withFlags(m, flags)));
  const copier = useCopyClip({ id: item.id, meta });
  const [body, setBody] = useState<Uint8Array | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const KindIcon = KIND_ICON[meta.kind];
  const now = Date.now();
  // A file is downloaded whole to preview it: large ones, and types with nothing to show, wait until asked.
  const isFile = meta.kind === 'file';
  const [load, setLoad] = useState(!isFile || meta.size <= AUTO_PREVIEW_BYTES);
  // The image editor has its own Escape (and asks before throwing edits away).
  const [editing, setEditing] = useState(false);
  const editingRef = useRef(editing);
  // The menu and the form for a snippet's blanks close themselves on Escape as well.
  editingRef.current = editing || menu.isOpen || copier.isOpen;

  useEffect(() => {
    if (!load) return;
    let alive = true;
    client.readBody(item.id).then(
      (b) => alive && setBody(b),
      (e: unknown) => alive && setError(e instanceof Error ? e.message : String(e)),
    );
    return () => {
      alive = false;
    };
  }, [client, item.id, load]);

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape' && !editingRef.current) onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const remove = (): void => {
    // Optimistic: the list hides the item now and brings it back if the delete fails.
    onClose();
    client.removeWithUndo([item.id]);
  };
  const copy = async (): Promise<void> => {
    if (!(await copier.copy())) return;
    setCopied(true);
    setTimeout(() => setCopied(false), 1200);
  };

  const ends = deletesAt(meta);
  const details = [
    formatBytes(meta.size),
    meta.mime.split(';')[0],
    formatRelative(meta.createdAt, now) + (deviceName ? `, from ${deviceName}` : ''),
    ...(meta.snippet ? ['snippet'] : []),
    ...(ends !== undefined ? [formatDeletesIn(ends, now).toLowerCase()] : []),
    ...(meta.editedAt ? [`edited ${formatRelative(meta.editedAt, now)}`] : []),
  ];
  const actions = [
    ...(meta.kind !== 'file' ? [{ icon: copied ? Check : Copy, label: copied ? 'Copied' : 'Copy', name: 'Copy', onClick: () => void copy() }] : []),
    ...(meta.kind === 'url' ? [{ icon: ExternalLink, label: 'Open', name: 'Open link', onClick: () => void client.openUrl(item.id) }] : []),
    ...(meta.kind === 'file' || meta.kind === 'image' ? [{ icon: Download, label: 'Save', name: 'Save', onClick: () => void client.saveFile(item.id) }] : []),
  ];

  const fileCard = (
    <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <span aria-hidden className="pad flex size-20 items-center justify-center rounded-2xl"><KindIcon className="size-10" /></span>
      <p className="max-w-full font-medium break-words text-ink">{meta.file?.name ?? 'File'}</p>
      <p className="text-sm text-muted">{formatBytes(meta.size)}</p>
    </div>
  );

  return (
    <div className="fixed inset-0 z-50 flex bg-black/70 sm:items-center sm:justify-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={`${KIND_LABEL[meta.kind]} item`}
        className="flex h-full w-full flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:h-[min(85vh,52rem)] sm:max-w-4xl sm:overflow-hidden sm:rounded-2xl sm:pt-0 sm:pb-0 sm:shadow-float sm:ring-1 sm:ring-line"
      >
        <header className="flex items-center gap-2 border-b border-line py-2 pr-1 pl-2">
          <IconButton icon={Trash} label="Delete" danger onClick={() => void remove()} />
          <span aria-hidden className="pad flex size-10 shrink-0 items-center justify-center">
            <KindIcon className="size-5" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-medium text-ink">{meta.title ?? (meta.kind === 'file' ? meta.file?.name : null) ?? KIND_LABEL[meta.kind]}</p>
            <p className="line-clamp-2 text-xs break-words text-muted">{details.join(' · ')}</p>
          </div>
          <IconButton icon={Ellipsis} label="More" onClick={menu.open} />
          <button ref={closeRef} type="button" aria-label="Close" title="Close" onClick={onClose} className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-ink/6 hover:text-ink">
            <X aria-hidden className="size-5" />
          </button>
        </header>
        <div className="flex min-h-0 flex-1 flex-col">
          {error ? (
            <p role="alert" className="p-6 text-sm text-danger">Could not open item: {error}</p>
          ) : !load ? (
            previewKind(meta.mime, meta.file?.name ?? '') ? <PreviewGate size={meta.size} onOpen={() => setLoad(true)}>{fileCard}</PreviewGate> : fileCard
          ) : !body ? (
            <div aria-busy="true" className="m-4 h-40 animate-pulse rounded-xl bg-raised" />
          ) : meta.kind === 'image' ? (
            editing ? (
              <ImageEditor
                bytes={body}
                mime={meta.mime}
                onClose={() => setEditing(false)}
                onSaved={onClose}
                onCopied={() => {
                  onClose();
                  onPick?.();
                }}
              />
            ) : (
              <ImageView id={item.id} bytes={body} mime={meta.mime} alt={meta.title ?? 'Clipboard image'} initialText={meta.ocr} scanNow={action === 'scan'} onEdit={() => setEditing(true)} />
            )
          ) : isFile ? (
            <FilePreview item={item} bytes={body} fallback={fileCard} />
          ) : (
            <TextPane id={item.id} text={new TextDecoder().decode(body)} mono={meta.kind === 'code' || meta.kind === 'html'} rich={meta.kind === 'html'} onSaved={onClose} />
          )}
        </div>
        {!editing && <footer className="flex gap-2 border-t border-line p-3">
            <button
              type="button"
              onClick={onClose}
              className="flex flex-1 items-center justify-center gap-2 rounded-lg py-3 text-sm font-medium text-ink ring-1 ring-line transition-colors hover:bg-raised sm:flex-none sm:px-4 sm:py-2"
            >
              <X aria-hidden className="size-4" />
              Close
            </button>
            {actions.map(({ icon: Icon, label, name, onClick }, i) => (
              <button
                key={name}
                type="button"
                aria-label={name}
                onClick={onClick}
                className={`flex flex-1 items-center justify-center gap-2 rounded-lg py-3 text-sm font-medium transition-colors sm:flex-none sm:px-4 sm:py-2 ${
                  i === 0 ? 'bg-brand text-white hover:bg-brand-hover sm:ml-auto' : 'text-ink ring-1 ring-line hover:bg-raised'
                }`}
              >
                <Icon aria-hidden className="size-4" />
                {label}
              </button>
            ))}
        </footer>}
        {menu.element}
        {copier.element}
      </div>
    </div>
  );
}

function ImagePane({ bytes, mime, alt, scanning, onEdit }: { bytes: Uint8Array; mime: string; alt: string; scanning: boolean; onEdit: () => void }) {
  const [url, setUrl] = useState<string | null>(null);
  const [zoom, setZoom] = useState<number | 'fit'>('fit');
  const scrollerRef = useRef<HTMLDivElement>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  // Two fingers zoom around the point between them; one finger pans a zoomed image.
  const gestures = useTouchGestures({
    onPinch: (k, dx, dy, at) => {
      const el = scrollerRef.current;
      const img = imgRef.current;
      if (!el || !img?.naturalWidth) return;
      const fit = Math.min(el.clientWidth / img.naturalWidth, el.clientHeight / img.naturalHeight);
      const now = zoom === 'fit' ? fit : zoom;
      const next = Math.max(fit, Math.min(ZOOM_STEPS[ZOOM_STEPS.length - 1]!, now * k));
      zoomScroller(el, next / now, at, dx, dy, () => setZoom(next <= fit * 1.01 ? 'fit' : next));
    },
    onPan: (dx, dy) => scrollerRef.current?.scrollBy(-dx, -dy),
  });

  useEffect(() => {
    const u = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [bytes, mime]);

  const current = zoom === 'fit' ? 1 : zoom;
  const step = (dir: 1 | -1): void => {
    const idx = ZOOM_STEPS.findIndex((z) => z >= current - 1e-9);
    const next = ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, (idx < 0 ? ZOOM_STEPS.length - 1 : idx) + dir))]!;
    setZoom(next);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-1 border-b border-line px-3 py-1.5 text-xs text-muted">
        <IconButton icon={ZoomOut} label="Zoom out" onClick={() => step(-1)} />
        <span aria-live="polite" className="w-12 text-center">{zoom === 'fit' ? 'Fit' : `${Math.round(zoom * 100)}%`}</span>
        <IconButton icon={ZoomIn} label="Zoom in" onClick={() => step(1)} />
        <IconButton icon={Maximize} label="Fit to window" pressed={zoom === 'fit'} onClick={() => setZoom('fit')} />
        <IconButton icon={Scan} label="Actual size" pressed={zoom === 1} onClick={() => setZoom(1)} />
        <span className="ml-auto flex flex-wrap items-center justify-end gap-2 text-sm">
          <ImageExport source={() => decode(bytes, mime)} />
          <button type="button" onClick={onEdit} aria-label="Edit" title="Edit" className={pillClass}><Pencil aria-hidden className="size-4" /> <span className="max-sm:hidden">Edit</span></button>
        </span>
      </div>
      <div className="relative flex min-h-0 flex-1 flex-col">
        <div
          ref={scrollerRef}
          {...gestures.handlers}
          className="min-h-0 flex-1 touch-none overflow-auto bg-[repeating-conic-gradient(#0000_0_25%,#ffffff0a_0_50%)] bg-[length:16px_16px]"
          onWheel={(e) => {
            if (e.ctrlKey) step(e.deltaY < 0 ? 1 : -1);
          }}
        >
          {url && (
            <img
              ref={imgRef}
              src={url}
              alt={alt}
              style={zoom === 'fit' ? undefined : { width: `calc(var(--natural-w) * ${zoom})`, maxWidth: 'none' }}
              onLoad={(e) => e.currentTarget.style.setProperty('--natural-w', `${e.currentTarget.naturalWidth}px`)}
              className={zoom === 'fit' ? 'mx-auto h-full w-full object-contain' : 'm-auto block'}
            />
          )}
        </div>
        {scanning && (
          <div role="status" className="pointer-events-none absolute inset-0 overflow-hidden bg-brand/10">
            {/* A glowing band sweeps down the image; reduced motion keeps only the tint and the label. */}
            <div aria-hidden className="absolute inset-0 border-b-2 border-accent bg-linear-to-b from-transparent via-accent/10 to-accent/35 motion-safe:animate-scan motion-reduce:hidden" />
            <span className="absolute bottom-4 left-1/2 flex -translate-x-1/2 items-center gap-2 rounded-full bg-frame/85 px-4 py-2 text-sm font-medium whitespace-nowrap text-frame-ink shadow-float">
              <Spinner className="size-4 border-frame-ink" /> Scanning for text…
            </span>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * `onSaved` runs after a successful save (the viewer closes); a failed save keeps the editor open with the error.
 * `rich`: HTML, shown formatted with its source one tap away; editing works on the source.
 */
function TextPane({ id, text, mono, rich, onSaved }: { id: string; text: string; mono: boolean; rich: boolean; onSaved: () => void }) {
  const client = useClipply();
  const [editing, setEditing] = useState(false);
  const [source, setSource] = useState(!rich);
  const [draft, setDraft] = useState(text);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const save = async (): Promise<void> => {
    setSaving(true);
    setError(null);
    try {
      await client.editText(id, draft);
      onSaved();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setSaving(false);
    }
  };

  // Applies to what is on screen; the result opens in the editor so it can be checked, saved or cancelled.
  const transform = (t: TextTransform): void => {
    setError(null);
    try {
      const next = t.apply(editing ? draft : text);
      if (next === (editing ? draft : text)) return setError('Nothing to change.');
      setDraft(next);
      setEditing(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex flex-wrap items-center gap-2 border-b border-line px-3 py-2 text-sm text-muted">
        {editing ? (
          <>
            <button type="button" {...busyClick(saving, () => void save())} className="flex items-center gap-1.5 rounded-lg bg-brand px-4 py-1.5 font-medium text-white aria-disabled:opacity-50">
              <Save aria-hidden className="size-4" /> Save
            </button>
            <button type="button" onClick={() => { setDraft(text); setEditing(false); }} className="rounded-lg px-4 py-1.5 hover:bg-raised hover:text-ink">Cancel</button>
          </>
        ) : (
          <button type="button" onClick={() => setEditing(true)} className={pillClass}>
            <Pencil aria-hidden className="size-4" /> Edit
          </button>
        )}
        {rich && !editing && (
          <div role="group" aria-label="View" className="flex rounded-lg ring-1 ring-line">
            {[false, true].map((s) => (
              <button key={String(s)} type="button" aria-pressed={source === s} onClick={() => setSource(s)} className={`rounded-lg px-3 py-1.5 ${source === s ? 'bg-raised font-medium text-ink' : 'hover:text-ink'}`}>
                {s ? 'Source' : 'Formatted'}
              </button>
            ))}
          </div>
        )}
        <ActionSelect
          icon={WandSparkles}
          label="Transform text"
          placeholder="Transform…"
          groups={[{ options: TRANSFORMS.map((t) => ({ value: t.id, label: t.label })) }]}
          onPick={(id) => {
            const t = TRANSFORMS.find((x) => x.id === id);
            if (t) transform(t);
          }}
        />
        {error ? <span role="alert" className="min-w-0 break-words text-danger">{error}</span> : editing && <span className="ml-auto hidden text-xs sm:inline">Ctrl+Enter to save</span>}
      </div>
      {editing ? (
        <textarea
          aria-label="Edit text"
          dir="auto"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !saving) {
              e.preventDefault();
              void save();
            }
          }}
          className={`min-h-0 flex-1 resize-none bg-surface p-4 text-base text-ink focus:outline-none ${mono ? 'font-mono text-sm' : ''}`}
        />
      ) : !source ? (
        <RichText html={text} />
      ) : (
        <pre dir="auto" className={`min-h-0 flex-1 overflow-auto p-4 break-words whitespace-pre-wrap text-ink ${mono ? 'font-mono text-sm leading-relaxed' : 'font-sans text-base leading-relaxed'}`}>{text}</pre>
      )}
    </div>
  );
}

/**
 * An image plus its text. OCR never runs by itself: "Copy text" recognizes the text on this device (a scan
 * sweeps the image meanwhile), copies it, and stores it with the item so it syncs and is searchable. The
 * text opens in an editor: changes there only affect what is copied next, the stored text stays as read.
 * "Scan again" replaces a stored result, such as one from before its language was supported. Picking a language
 * reads this image in it right away (English too), instead of the languages chosen in Settings; the next image
 * starts with the same pick. A QR code in the image is read on this device and offered to open or copy.
 */
function ImageView({ id, bytes, mime, alt, initialText, scanNow, onEdit }: { id: string; bytes: Uint8Array; mime: string; alt: string; initialText: string | undefined; scanNow: boolean; onEdit: () => void }) {
  const client = useClipply();
  const [text, setText] = useState(initialText);
  const [draft, setDraft] = useState(initialText ?? '');
  const [shown, setShown] = useState(!!initialText);
  const [scanning, setScanning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  // The item carries the start of its text; the rest is read when the image opens.
  useEffect(() => {
    if (!initialText) return;
    let alive = true;
    client.imageText(id).then(
      (full) => {
        if (!alive || !full) return;
        setText((t) => (t === initialText ? full : t));
        setDraft((d) => (d === initialText ? full : d));
      },
      () => {
        // The start is still shown.
      },
    );
    return () => {
      alive = false;
    };
  }, [client, id, initialText]);

  const [language, setLanguage] = useScanLanguage();
  const scan = async (choice: ScanLanguage = language): Promise<string> => {
    setScanning(true);
    try {
      const t = await client.recognizeText(id, scanLanguages(choice));
      setText(t);
      setDraft(t);
      return t;
    } finally {
      setScanning(false);
    }
  };
  // Picking a language reads the image in it at once; nothing is copied.
  const pickLanguage = async (choice: ScanLanguage): Promise<void> => {
    setLanguage(choice);
    setError(null);
    try {
      await scan(choice);
      setShown(true);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  const copyText = async (rescan = false): Promise<void> => {
    setError(null);
    try {
      const t = rescan || text === undefined ? await scan() : draft;
      setShown(true);
      if (!t.trim()) return;
      await client.copyText(t);
      setCopied(true);
      setTimeout(() => setCopied(false), 1200);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };
  // Opened from a card's scan button. The ref keeps React's dev double-run from scanning twice.
  const autoStarted = useRef(false);
  useEffect(() => {
    if (!scanNow || autoStarted.current) return;
    autoStarted.current = true;
    void copyText();
  }, [scanNow]);

  const open = shown && !!text;
  return (
    <>
      <ImagePane bytes={bytes} mime={mime} alt={alt} scanning={scanning} onEdit={onEdit} />
      <QrBar bytes={bytes} mime={mime} />
      <section aria-label="Text in image" className="flex max-h-[45vh] shrink-0 flex-col border-t border-line text-sm">
        {/* One row on a phone: the actions there show only their icons (Copy keeps a word). */}
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 text-muted">
          <ScanText aria-hidden className="size-4 shrink-0" />
          <span className="font-medium text-ink">Text<span className="max-sm:hidden"> in image</span></span>
          <span className="ml-auto flex items-center justify-end gap-1.5">
            <ScanLanguagePicker value={language} busy={scanning} onChange={(v) => void pickLanguage(v)} />
            {text === '' && !scanning && <span>No text found</span>}
            {text !== undefined && (
              <button type="button" aria-label="Scan again" title="Scan again" {...busyClick(scanning, () => void copyText(true))} className="flex items-center gap-1.5 rounded-lg px-3 py-1 hover:bg-raised hover:text-ink aria-disabled:opacity-50 max-sm:px-2">
                <RefreshCw aria-hidden className="size-4" /> <span className="max-sm:hidden">Scan again</span>
              </button>
            )}
            {open && (
              <button type="button" aria-label="Close text" title="Close text" onClick={() => setShown(false)} className="flex items-center gap-1.5 rounded-lg px-3 py-1 hover:bg-raised hover:text-ink max-sm:px-2">
                <X aria-hidden className="size-4" /> <span className="max-sm:hidden">Close</span>
              </button>
            )}
            {text !== '' && (
              <button
                type="button"
                aria-label={scanning ? 'Scanning…' : copied ? 'Copied' : 'Copy text'}
                {...busyClick(scanning, () => void copyText())}
                disabled={text !== undefined && !draft.trim()}
                className="flex items-center gap-1.5 rounded-lg px-3 py-1 whitespace-nowrap ring-1 ring-line hover:bg-raised hover:text-ink disabled:opacity-50 aria-disabled:opacity-50"
              >
                {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />}
                {scanning ? 'Scanning…' : copied ? 'Copied' : <>Copy<span className="max-sm:hidden"> text</span></>}
              </button>
            )}
          </span>
          {error && <span role="alert" className="w-full break-words text-danger">{error}</span>}
        </div>
        {open && (
          <textarea
            aria-label="Recognized text"
            dir="auto"
            value={draft}
            rows={6}
            spellCheck={false}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void copyText();
              }
            }}
            className="mx-3 mb-3 min-h-0 flex-1 resize-none rounded-lg bg-raised p-3 text-ink ring-1 ring-line focus:ring-2 focus:ring-accent focus:outline-none"
          />
        )}
      </section>
    </>
  );
}

/** The QR code in an image, if any: its text, with Open for a web link and Copy. Nothing shows while there is none. */
function QrBar({ bytes, mime }: { bytes: Uint8Array; mime: string }) {
  const client = useClipply();
  const [code, setCode] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    void findQr(bytes, mime).then((c) => alive && setCode(c));
    return () => {
      alive = false;
    };
  }, [bytes, mime]);
  if (!code) return null;
  const run = (fn: () => Promise<void>) => (): void => {
    setError(null);
    fn().catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
  };
  return (
    <section aria-label="QR code" className="flex flex-wrap items-center gap-2 border-t border-line px-3 py-2 text-sm text-muted">
      <QrCode aria-hidden className="size-4 shrink-0" />
      <span className="font-medium text-ink">QR code</span>
      <span className="min-w-0 flex-1 truncate font-mono text-xs text-ink" title={code}>{code}</span>
      {isWebLink(code) && (
        <button type="button" onClick={run(() => client.openLink(code))} className={pillClass}>
          <ExternalLink aria-hidden className="size-4" /> Open
        </button>
      )}
      <button
        type="button"
        onClick={run(async () => {
          await client.copyText(code);
          setCopied(true);
          setTimeout(() => setCopied(false), 1200);
        })}
        className={pillClass}
      >
        {copied ? <Check aria-hidden className="size-4" /> : <Copy aria-hidden className="size-4" />} {copied ? 'Copied' : 'Copy'}
      </button>
      {error && <span role="alert" className="w-full break-words text-danger">{error}</span>}
    </section>
  );
}
