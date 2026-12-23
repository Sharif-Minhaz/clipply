import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentType, type MouseEvent, type PointerEvent } from 'react';
import {
  Brush, Circle, ClipboardCopy, Crop, Ellipsis, Focus, Highlighter, ListOrdered, Lock, LockOpen, MirrorRectangular, MousePointer2, MoveUpRight, Pipette,
  Redo2, RotateCcw, RotateCw, Save, Scaling, ScanText, Slash, Square, Trash, Type, Undo2, X, type LucideProps,
} from 'lucide-react';

import { useClipply } from './client';
import { IconButton, Spinner } from './components';
import { ImageExport } from './imageExport';
import {
  clampRect, constrain, crop, decode, dragHandle, dragResize, drawShape, encode, flatten, flip, handles, hitTest, keepRatio, MAX_SIDE, moveShape, nextStep, paintDoc,
  pixelHex, rectOf, resize, rotate, shapeBounds, strokeUnit, TEXT_FONT, textFont, textSize, type Point, type Rect, type Shape, type ShapeTool,
} from './imageTools';
import { busyClick, useTouchGestures, zoomScroller } from './hooks';
import { MenuSheet } from './menuSheet';
import { ScanLanguagePicker, scanLanguages, useScanLanguage } from './ocrLanguages';

const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** `pick` copies a pixel's color; `read` copies the text in a dragged area. */
type Tool = 'select' | ShapeTool | 'crop' | 'pick' | 'read';

/** In toolbar order. Keys 1–9 and 0 pick the first ten, letters the rest. */
const TOOLS: ReadonlyArray<{ tool: Tool; label: string; icon: ComponentType<LucideProps>; key: string }> = [
  { tool: 'select', label: 'Select and move', icon: MousePointer2, key: '1' },
  { tool: 'arrow', label: 'Arrow', icon: MoveUpRight, key: '2' },
  { tool: 'rect', label: 'Rectangle', icon: Square, key: '3' },
  { tool: 'ellipse', label: 'Circle', icon: Circle, key: '4' },
  { tool: 'line', label: 'Line', icon: Slash, key: '5' },
  { tool: 'pen', label: 'Brush', icon: Brush, key: '6' },
  { tool: 'marker', label: 'Highlighter', icon: Highlighter, key: '7' },
  { tool: 'blur', label: 'Blur (hide private details)', icon: BlurIcon, key: '8' },
  { tool: 'text', label: 'Text', icon: Type, key: '9' },
  { tool: 'crop', label: 'Crop', icon: Crop, key: '0' },
  { tool: 'step', label: 'Numbered step', icon: ListOrdered, key: 'n' },
  { tool: 'spotlight', label: 'Spotlight', icon: Focus, key: 's' },
  { tool: 'pick', label: 'Pick a color', icon: Pipette, key: 'i' },
  { tool: 'read', label: 'Copy text from an area', icon: ScanText, key: 'r' },
];

const COLORS: ReadonlyArray<{ value: string; name: string }> = [
  { value: '#ef4444', name: 'Red' }, { value: '#f97316', name: 'Orange' }, { value: '#facc15', name: 'Yellow' }, { value: '#22c55e', name: 'Green' },
  { value: '#3b82f6', name: 'Blue' }, { value: '#a855f7', name: 'Purple' }, { value: '#111827', name: 'Black' }, { value: '#ffffff', name: 'White' },
];

/** Stroke widths as multiples of the image's stroke unit. */
const SIZES: ReadonlyArray<{ k: number; name: string }> = [{ k: 1, name: 'Thin' }, { k: 2, name: 'Medium' }, { k: 4, name: 'Thick' }];

/** Marks with no color of their own. */
const COLORLESS: ReadonlySet<string> = new Set(['blur', 'spotlight']);

const MAX_UNDO = 30;

/** Outline and handles of the selected mark (white under brand teal, visible on any image); never exported. */
const SELECTION = ['#ffffff', '#06adbf'] as const;

const FlipVertical = (p: LucideProps) => <MirrorRectangular {...p} className={`${p.className ?? ''} rotate-90`} />;

/** The usual "blur" symbol, which Lucide lacks: dots that shrink away from the middle, like a soft spot. */
// A 4×4 grid: few, large dots stay readable at 16–20px.
const BLUR_DOTS = [3, 9, 15, 21].flatMap((x) => [3, 9, 15, 21].map((y) => {
  const d = Math.hypot(x - 12, y - 12);
  return { x, y, r: d < 6 ? 2.7 : d < 11 ? 1.7 : 1 };
}));
function BlurIcon({ className }: LucideProps) {
  return (
    <svg aria-hidden viewBox="0 0 24 24" fill="currentColor" className={className}>
      {BLUR_DOTS.map((d) => <circle key={`${d.x},${d.y}`} cx={d.x} cy={d.y} r={d.r} />)}
    </svg>
  );
}

/** The image and the marks on it; a crop, resize or turn burns the marks in and starts a new base. */
interface Doc { base: HTMLCanvasElement; shapes: readonly Shape[] }

/** Text being typed: a new mark, or mark `index` being edited. `px` is its height on screen. */
interface TextDraft { at: Point; left: number; top: number; px: number; value: string; color: string; width: number; index?: number }

/** A mark being dragged, or one of its handles. */
interface Moving { index: number; from: Point; shape: Shape; moved: Shape; handle?: number }

/** One toolbar entry; the ones that do not fit go into the More sheet. */
interface BarItem { label: string; icon: ComponentType<LucideProps>; onClick: () => void; active?: boolean; disabled?: boolean; shortcut?: string }

/** Bigger on phones, where a finger picks them. */
function ToolButton({ icon: Icon, label, active, disabled, onClick, shortcut }: BarItem) {
  return (
    <button
      type="button"
      title={shortcut ? `${label} (${shortcut.toUpperCase()})` : label}
      aria-label={label}
      aria-keyshortcuts={shortcut}
      {...(active === undefined ? {} : { 'aria-pressed': active })}
      disabled={disabled}
      onClick={onClick}
      className={`flex size-8 items-center justify-center transition disabled:opacity-40 max-sm:size-9 ${active ? 'pad-on' : 'pad hover:brightness-95'}`}
    >
      <Icon aria-hidden className="size-4 max-sm:size-5" />
    </button>
  );
}

/** The eight resize handles: corners and the middle of each side (x, y each -1, 0 or 1). */
const RESIZE_HANDLES = [-1, 0, 1].flatMap((y) => [-1, 0, 1].flatMap((x) => (x || y ? [{ x, y }] : [])));
const RESIZE_CURSOR: Record<string, string> = { '-1,-1': 'nwse-resize', '1,1': 'nwse-resize', '1,-1': 'nesw-resize', '-1,1': 'nesw-resize', '0,-1': 'ns-resize', '0,1': 'ns-resize', '-1,0': 'ew-resize', '1,0': 'ew-resize' };
/** While resizing, the image shows at this share of the room it has, leaving space to drag it larger. */
const RESIZE_ROOM = 0.8;

/**
 * Resizing: `w`×`h` is the new size. `scale` is screen pixels per image pixel, kept while resizing so the preview
 * grows and shrinks with the size, until it would leave `room` (the editing area): then it zooms out to stay whole.
 */
interface Sizing { w: number; h: number; lock: boolean; scale: number; room: { w: number; h: number } }

/** Screen pixels per image pixel for the resize preview. */
const previewScale = (s: Sizing): number => Math.min(s.scale, s.room.w / s.w, s.room.h / s.h);

/** The space for the image inside the editing area (its size without padding). */
function room(stage: HTMLElement): { w: number; h: number } {
  const s = getComputedStyle(stage);
  return { w: stage.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight), h: stage.clientHeight - parseFloat(s.paddingTop) - parseFloat(s.paddingBottom) };
}

/** Most screen pixels per image pixel when zooming in. */
const MAX_ZOOM = 8;

/** Room for the image size at the end of a toolbar that fits on one row. */
const SIZE_LABEL = 90;

/**
 * How the toolbar fits `width`: everything on one row (with the image size), everything on two rows, or two
 * rows ending in More with `visible` of the `flow` items (Undo, Redo and More are always shown).
 */
export function fitToolbar(width: number, slot: number, flow: number, pinned: number, gap = 2): { visible: number; size: boolean } {
  const total = flow + pinned;
  if (total * slot + SIZE_LABEL <= width) return { visible: flow, size: true };
  const capacity = Math.floor((width + gap) / slot) * 2;
  return { visible: total <= capacity ? flow : Math.max(0, capacity - pinned - 1), size: false };
}

const pill = 'flex items-center gap-1.5 rounded-lg px-3 py-1.5 ring-1 ring-line hover:bg-raised hover:text-ink disabled:opacity-50 aria-disabled:opacity-50';
const primaryPill = 'flex items-center gap-1.5 rounded-lg bg-brand px-4 py-1.5 font-medium text-white transition-colors hover:bg-brand-hover disabled:opacity-50 aria-disabled:opacity-50';
// Style buttons keep the focus where it is, so a color picked while typing applies to that text.
const keepFocus = (e: MouseEvent): void => e.preventDefault();

/**
 * Edits an image in memory: marks (arrow, shapes, brush, highlighter, blur, spotlight, numbered steps, text),
 * crop, resize, turn and flip, with undo; marks can be selected, moved, reshaped and restyled. It also picks
 * colors and copies the text of an area. "Save to Clipply" adds the result as a new clip and keeps the
 * original; "Copy & close" puts it on the clipboard; Export copies or saves it as PNG, JPG or WebP.
 */
export function ImageEditor({ bytes, mime, onClose, onSaved, onCopied }: { bytes: Uint8Array; mime: string; onClose: () => void; onSaved: () => void; onCopied: () => void }) {
  const client = useClipply();
  const [history, setHistory] = useState<{ docs: Doc[]; at: number } | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const [tool, setTool] = useState<Tool>('arrow');
  const [color, setColor] = useState(COLORS[0]!.value);
  const [size, setSize] = useState(2);
  const [language, setLanguage] = useScanLanguage();
  const [areaReady, setAreaReady] = useState(false);
  const [sizing, setSizing] = useState<Sizing | null>(null);
  // Screen pixels per image pixel while zoomed in; null fits the image to the editing area.
  const [zoom, setZoom] = useState<number | null>(null);
  // A drag keeps the preview scale it started with, so the size follows the pointer evenly.
  const resizeFrom = useRef<{ x: number; y: number; w: number; h: number; scale: number; handle: { x: number; y: number } } | null>(null);
  const [text, setText] = useState<TextDraft | null>(null);
  // Index of the selected mark in the current doc.
  const [selected, setSelected] = useState<number | null>(null);
  const [busy, setBusy] = useState<'copy' | 'read' | null>(null);
  const [more, setMore] = useState(false);
  const [bar, setBar] = useState({ visible: Infinity, size: true });
  const toolbarRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<HTMLCanvasElement>(null);
  // What is being drawn right now lives outside React state: a drag repaints on every pointer move.
  const draft = useRef<Shape | null>(null);
  const areaFrom = useRef<Point | null>(null);
  const area = useRef<Rect | null>(null);
  const moving = useRef<Moving | null>(null);
  // The select tool dragging the zoomed image itself (not a mark): the last pointer position on screen.
  const panning = useRef<{ x: number; y: number } | null>(null);
  // Mirrors `text` so a commit from blur and one from a click on the image cannot both add it.
  const textRef = useRef<TextDraft | null>(null);

  useEffect(() => {
    let alive = true;
    decode(bytes, mime).then(
      (base) => alive && setHistory({ docs: [{ base, shapes: [] }], at: 0 }),
      (e: unknown) => alive && setLoadError(`Could not open the image for editing: ${message(e)}`),
    );
    return () => {
      alive = false;
    };
  }, [bytes, mime]);

  const doc = history?.docs[history.at];
  const committed = useMemo(() => (doc ? flatten(doc.base, doc.shapes) : null), [doc]);
  const unit = doc ? strokeUnit(doc.base.width, doc.base.height) : 1;
  const dirty = (history?.at ?? 0) > 0;
  const selectedShape = tool === 'select' && selected !== null ? doc?.shapes[selected] : undefined;

  const textWidth = (s: Shape & { tool: 'text' }): number => {
    const ctx = viewRef.current?.getContext('2d');
    if (!ctx) return 0;
    ctx.save();
    ctx.font = textFont(s.width);
    const w = ctx.measureText(s.text).width;
    ctx.restore();
    return w;
  };

  const paint = useCallback(() => {
    const view = viewRef.current;
    const ctx = view?.getContext('2d');
    if (!view || !ctx || !committed || !doc) return;
    const { width, height } = committed;
    if (view.width !== width || view.height !== height) {
      view.width = width;
      view.height = height;
    }
    const u = strokeUnit(width, height);
    ctx.clearRect(0, 0, width, height);
    const m = moving.current;
    const d = draft.current;
    // A text being edited is shown by its field only.
    const hidden = text?.index;
    if (m || hidden !== undefined || d?.tool === 'spotlight') {
      // Marks keep their place in the stack: a moved blur still covers what is under it, and nothing above.
      const live = doc.shapes.flatMap((s, i) => (i === hidden ? [] : [m && i === m.index ? m.moved : s]));
      paintDoc(ctx, doc.base, d?.tool === 'spotlight' ? [...live, d] : live);
    } else ctx.drawImage(committed, 0, 0);
    if (d && d.tool !== 'spotlight') drawShape(ctx, d);
    const sel = m ? m.moved : selected !== null && hidden === undefined ? doc.shapes[selected] : undefined;
    if (sel) {
      const b = shapeBounds(sel, textWidth);
      const pad = u * 4;
      const grip = u * 5;
      ctx.save();
      SELECTION.forEach((c, i) => {
        ctx.strokeStyle = c;
        ctx.lineWidth = u * (i ? 2 : 4);
        ctx.setLineDash(i ? [u * 6, u * 4] : []);
        ctx.strokeRect(b.x - pad, b.y - pad, b.w + pad * 2, b.h + pad * 2);
      });
      ctx.setLineDash([]);
      ctx.fillStyle = SELECTION[0];
      ctx.strokeStyle = SELECTION[1];
      ctx.lineWidth = u * 2;
      for (const h of handles(sel)) {
        ctx.fillRect(h.x - grip, h.y - grip, grip * 2, grip * 2);
        ctx.strokeRect(h.x - grip, h.y - grip, grip * 2, grip * 2);
      }
      ctx.restore();
    }
    const r = area.current;
    if (r) {
      ctx.save();
      ctx.fillStyle = 'rgb(0 0 0 / 0.55)';
      ctx.beginPath();
      ctx.rect(0, 0, width, height);
      ctx.rect(r.x, r.y, r.w, r.h);
      ctx.fill('evenodd');
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = u * 2;
      ctx.setLineDash([u * 6, u * 4]);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      ctx.restore();
    }
  }, [committed, doc, selected, text]);
  useEffect(paint, [paint]);

  /** Adds a state after the current one (dropping any redo), keeping the last MAX_UNDO. */
  const push = (make: (d: Doc) => Doc): void =>
    setHistory((h) => {
      if (!h) return h;
      const docs = [...h.docs.slice(0, h.at + 1), make(h.docs[h.at]!)].slice(-MAX_UNDO);
      return { docs, at: docs.length - 1 };
    });
  const addShape = (s: Shape): void => push((d) => ({ ...d, shapes: [...d.shapes, s] }));
  const replaceShape = (index: number, s: Shape | null): void =>
    push((d) => ({ ...d, shapes: s ? d.shapes.map((x, i) => (i === index ? s : x)) : d.shapes.filter((_, i) => i !== index) }));
  const bake = (make: (flat: HTMLCanvasElement) => HTMLCanvasElement): void => {
    setSelected(null);
    setZoom(null);
    push((d) => ({ base: make(flatten(d.base, d.shapes)), shapes: [] }));
  };
  const removeSelected = (): void => {
    if (selected === null) return;
    setSelected(null);
    replaceShape(selected, null);
  };

  const clearArea = (): void => {
    area.current = null;
    areaFrom.current = null;
    setAreaReady(false);
    paint();
  };
  const applyCrop = (): void => {
    const r = area.current;
    clearArea();
    if (r) bake((c) => crop(c, r));
  };
  const step = (by: 1 | -1): void => {
    showText(null);
    setSelected(null);
    clearArea();
    setSizing(null);
    setHistory((h) => h && { ...h, at: Math.min(h.docs.length - 1, Math.max(0, h.at + by)) });
  };

  const showText = (t: TextDraft | null): void => {
    textRef.current = t;
    setText(t);
  };
  function commitText(): void {
    const t = textRef.current;
    if (!t) return;
    showText(null);
    const s: Shape = { tool: 'text', color: t.color, width: t.width, a: t.at, text: t.value };
    if (t.index !== undefined) replaceShape(t.index, t.value.trim() ? s : null);
    else if (t.value.trim()) addShape(s);
  }
  const openText = (at: Point, value: string, textColor: string, width: number, index?: number): void => {
    const view = viewRef.current!;
    const r = view.getBoundingClientRect();
    const stageEl = stageRef.current!;
    const stage = stageEl.getBoundingClientRect();
    const scale = r.width / view.width;
    // Relative to the editing area's content, which scrolls when zoomed in.
    const left = r.left - stage.left + stageEl.scrollLeft + at.x * scale;
    const top = r.top - stage.top + stageEl.scrollTop + at.y * scale;
    showText({ at, left, top, px: textSize(width) * scale, value, color: textColor, width, ...(index === undefined ? {} : { index }) });
  };

  const toImage = (e: { clientX: number; clientY: number }): Point => {
    const view = viewRef.current!;
    const r = view.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * view.width) / r.width, y: ((e.clientY - r.top) * view.height) / r.height };
  };
  const hitAt = (p: Point): number | null => (doc ? hitTest(doc.shapes, p, unit * 6, textWidth) : null);

  /** Opens the text mark under `p` for editing; false when there is none. */
  const editTextAt = (p: Point): boolean => {
    const hit = hitAt(p);
    const s = hit === null ? undefined : doc?.shapes[hit];
    if (hit === null || s?.tool !== 'text') return false;
    setSelected(null);
    openText(s.a, s.text, s.color, s.width, hit);
    return true;
  };

  // On click, not pointer down: the press moves focus (finishing any text being typed) before the new field opens.
  const onClick = (e: MouseEvent<HTMLCanvasElement>): void => {
    if (tool !== 'text' || !doc) return;
    const p = toImage(e);
    if (!editTextAt(p)) openText(p, '', color, unit * size);
  };

  const pickColor = (p: Point): void => {
    const hex = committed && pixelHex(committed, p);
    if (!hex) return;
    setColor(hex);
    client.copyText(hex).then(
      () => setNote({ text: `Copied ${hex}` }),
      (e: unknown) => setNote({ text: message(e), error: true }),
    );
  };

  const readArea = async (r: Rect): Promise<void> => {
    if (!doc) return;
    setBusy('read');
    setNote(null);
    try {
      // Small areas are read at twice the size: Tesseract misses small text.
      const part = crop(doc.base, r);
      const big = r.w * r.h <= 1_000_000 ? resize(part, r.w * 2, r.h * 2) : part;
      const found = await client.recognizeImage(await encode(big, 'image/png'), scanLanguages(language));
      if (!found.trim()) setNote({ text: 'No text found there.' });
      else {
        await client.copyText(found);
        setNote({ text: `Copied: ${found.length > 80 ? `${found.slice(0, 80)}…` : found}` });
      }
    } catch (e) {
      setNote({ text: message(e), error: true });
    } finally {
      setBusy(null);
      clearArea();
    }
  };

  /** Zooms by `k` around the screen point `at` (fingers or pointer), panning by `dx`/`dy`; never below fitting. */
  const zoomBy = (k: number, at: { x: number; y: number }, dx = 0, dy = 0): void => {
    const view = viewRef.current;
    const stage = stageRef.current;
    if (!view || !stage || sizing) return;
    const space = room(stage);
    const fit = Math.min(1, space.w / view.width, space.h / view.height);
    const now = view.getBoundingClientRect().width / view.width;
    const next = Math.max(fit, Math.min(MAX_ZOOM, now * k));
    zoomScroller(stage, next / now, at, dx, dy, () => setZoom(next <= fit * 1.01 ? null : next));
  };
  // Two fingers zoom and pan; one finger keeps drawing.
  const gestures = useTouchGestures({ onPinch: (k, dx, dy, at) => zoomBy(k, at, dx, dy) });

  const onDown = (e: PointerEvent<HTMLCanvasElement>): void => {
    // A second finger turns the touch into a pinch: what the first one started is dropped.
    if (gestures.pinching()) {
      draft.current = null;
      moving.current = null;
      panning.current = null;
      if (areaFrom.current) {
        areaFrom.current = null;
        area.current = null;
        setAreaReady(false);
      }
      return paint();
    }
    if (!doc || e.button !== 0 || tool === 'text' || busy === 'read' || sizing) return;
    const p = toImage(e);
    if (tool === 'pick') return pickColor(p);
    if (tool === 'step') return addShape({ tool: 'step', color, width: unit * size, a: p, n: nextStep(doc.shapes) });
    if (tool === 'select') {
      const current = selected !== null ? doc.shapes[selected] : undefined;
      const grip = current ? handles(current).findIndex((h) => Math.hypot(h.x - p.x, h.y - p.y) <= unit * 10) : -1;
      const hit = grip >= 0 ? selected : hitAt(p);
      setSelected(hit);
      e.currentTarget.setPointerCapture(e.pointerId);
      // Off the marks, a drag moves the zoomed image around.
      if (hit === null) {
        panning.current = { x: e.clientX, y: e.clientY };
        return;
      }
      const shape = doc.shapes[hit]!;
      moving.current = { index: hit, from: p, shape, moved: shape, ...(grip >= 0 ? { handle: grip } : {}) };
      return;
    }
    e.currentTarget.setPointerCapture(e.pointerId);
    if (tool === 'crop' || tool === 'read') {
      areaFrom.current = p;
      area.current = { ...p, w: 0, h: 0 };
      setAreaReady(false);
    } else {
      const width = unit * size;
      draft.current = tool === 'pen' || tool === 'marker' ? { tool, color, width, points: [p] } : { tool, color, width, a: p, b: p };
    }
    paint();
  };

  const onMove = (e: PointerEvent<HTMLCanvasElement>): void => {
    const pan = panning.current;
    if (pan) {
      stageRef.current?.scrollBy(pan.x - e.clientX, pan.y - e.clientY);
      panning.current = { x: e.clientX, y: e.clientY };
      return;
    }
    const p = toImage(e);
    const m = moving.current;
    if (m) {
      const line = m.shape.tool === 'line' || m.shape.tool === 'arrow';
      if (m.handle !== undefined) {
        // Shift keeps a line at 45° steps and a box square, around the end or corner that stays.
        const anchor = handles(m.shape)[line ? 1 - m.handle : 3 - m.handle]!;
        m.moved = dragHandle(m.shape, m.handle, e.shiftKey ? constrain(anchor, p, line ? 'angle' : 'square') : p);
      } else {
        // Shift moves straight across or straight down.
        const dx = p.x - m.from.x;
        const dy = p.y - m.from.y;
        const across = Math.abs(dx) >= Math.abs(dy);
        m.moved = moveShape(m.shape, e.shiftKey && !across ? 0 : dx, e.shiftKey && across ? 0 : dy);
      }
      return paint();
    }
    // Shows what a press would pick up.
    if (tool === 'select') e.currentTarget.style.cursor = hitAt(p) !== null ? 'move' : zoom ? 'grab' : 'default';
    if (areaFrom.current) {
      area.current = rectOf(areaFrom.current, e.shiftKey ? constrain(areaFrom.current, p, 'square') : p);
      return paint();
    }
    const s = draft.current;
    if (!s) return;
    if ('points' in s) s.points.push(p);
    else if ('b' in s) s.b = e.shiftKey ? constrain(s.a, p, s.tool === 'line' || s.tool === 'arrow' ? 'angle' : 'square') : p;
    paint();
  };

  const onUp = (): void => {
    panning.current = null;
    const m = moving.current;
    if (m) {
      moving.current = null;
      if (m.moved === m.shape) return paint();
      return replaceShape(m.index, m.moved);
    }
    if (areaFrom.current) {
      areaFrom.current = null;
      const r = area.current && committed ? clampRect(area.current, committed.width, committed.height) : null;
      area.current = r && r.w >= 4 && r.h >= 4 ? r : null;
      if (tool === 'read' && area.current) void readArea(area.current);
      else setAreaReady(!!area.current);
      return paint();
    }
    const s = draft.current;
    draft.current = null;
    // A click with a shape tool draws nothing; with the brush it leaves a dot.
    if (s && ('points' in s || ('b' in s && Math.hypot(s.b.x - s.a.x, s.b.y - s.a.y) >= 2))) addShape(s);
    else paint();
  };

  const pickTool = (t: Tool): void => {
    commitText();
    setSelected(null);
    clearArea();
    setSizing(null);
    setNote(null);
    setTool(t);
  };

  /** A color or size from the style row: for the next marks, and for the selected mark or the text being typed. */
  const restyle = (patch: { color: string } | { width: number }): void => {
    const t = textRef.current;
    if (t) showText({ ...t, ...patch, ...('width' in patch ? { px: (t.px * textSize(patch.width)) / textSize(t.width) } : {}) });
    else if (selectedShape && selected !== null) replaceShape(selected, { ...selectedShape, ...patch });
  };

  const close = (): void => {
    if (dirty && !window.confirm('Discard your changes to this image?')) return;
    onClose();
  };

  // Waits for the clipboard: on desktop the window hides for pasting right after.
  const copyAndClose = async (): Promise<void> => {
    if (!committed) return;
    setBusy('copy');
    setNote(null);
    try {
      await client.copyImage(await encode(committed, 'image/png'), 'image/png');
      onCopied();
    } catch (e) {
      setNote({ text: message(e), error: true });
    } finally {
      setBusy(null);
    }
  };

  /**
   * Closes at once: encoding and storing a large image takes a while on a phone. The list shows the new clip
   * as "Saving…" from the moment it is handed over; the original stays as it was. A failure is reported here,
   * as the editor is gone by then (a duplicate is no failure: the image is already in Clipply).
   */
  const save = (): void => {
    if (!committed) return;
    const image = committed;
    onSaved();
    void encode(image, 'image/png')
      .then((data) => client.add({ type: 'image', name: 'image.png', mime: 'image/png', data }))
      .catch((e: unknown) => window.alert(`Clipply could not save the edited image: ${message(e)}`));
  };

  // On the window, not the editor: a click that removes the focused control (Apply, Crop) leaves focus on the page.
  // The viewer ignores Escape while the editor is open; typing in a field is left alone.
  const onKey = (e: KeyboardEvent): void => {
    const t = e.target;
    // The More sheet closes itself on Escape.
    if (more || t instanceof HTMLInputElement || t instanceof HTMLSelectElement || t instanceof HTMLTextAreaElement) return;
    const key = e.key.toLowerCase();
    const shortcut = !e.ctrlKey && !e.metaKey && !e.altKey ? TOOLS.find((x) => x.key === key) : undefined;
    if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y')) {
      e.preventDefault();
      step(key === 'y' || e.shiftKey ? 1 : -1);
    } else if (shortcut) {
      e.preventDefault();
      pickTool(shortcut.tool);
    } else if ((e.key === 'Delete' || e.key === 'Backspace') && selected !== null) {
      e.preventDefault();
      removeSelected();
    } else if (e.key === 'Enter' && areaReady && !(t instanceof HTMLButtonElement)) {
      e.preventDefault();
      applyCrop();
    } else if (e.key === 'Enter' && sizing && !(t instanceof HTMLButtonElement)) {
      e.preventDefault();
      applyResize();
    } else if (e.key === 'Escape') {
      if (area.current) clearArea();
      else if (sizing) setSizing(null);
      else if (selected !== null) setSelected(null);
      else close();
    }
  };
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;
  useEffect(() => {
    const listener = (e: KeyboardEvent): void => onKeyRef.current(e);
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, []);

  const sizingValid = !!sizing && [sizing.w, sizing.h].every((n) => Number.isInteger(n) && n >= 1 && n <= MAX_SIDE);
  const setSide = (side: 'w' | 'h', n: number): void =>
    setSizing((s) => {
      if (!s || !doc) return s;
      const { width, height } = doc.base;
      if (side === 'w') return { ...s, w: n, h: s.lock && n > 0 ? keepRatio(n, width, height) : s.h };
      return { ...s, h: n, w: s.lock && n > 0 ? keepRatio(n, height, width) : s.w };
    });
  const numberClass = 'w-20 rounded-lg border border-line bg-surface px-2 py-1 text-ink tabular-nums';
  function applyResize(): void {
    if (!sizing || !sizingValid) return;
    const { w, h } = sizing;
    setSizing(null);
    bake((c) => resize(c, w, h));
  }
  const openResize = (): void => {
    commitText();
    clearArea();
    setSelected(null);
    const stage = stageRef.current;
    if (sizing || !doc || !stage) return setSizing(null);
    setZoom(null);
    const space = room(stage);
    const fit = Math.min(1, space.w / doc.base.width, space.h / doc.base.height);
    setSizing({ w: doc.base.width, h: doc.base.height, lock: true, scale: fit * RESIZE_ROOM, room: space });
  };
  const onResizeMove = (e: PointerEvent<HTMLElement>): void => {
    const from = resizeFrom.current;
    if (!from || !sizing) return;
    const corner = !!(from.handle.x && from.handle.y);
    const next = dragResize(from, from.handle, (e.clientX - from.x) / from.scale, (e.clientY - from.y) / from.scale, sizing.lock);
    // A side stretches one way, so the proportions are no longer kept.
    setSizing({ ...sizing, ...next, lock: corner && sizing.lock });
  };
  const percent = (n: number, of: number): number => Math.round((n / of) * 100);

  // The style row edits the selected mark's style when there is one, else sets it for the next marks.
  const styled = tool === 'select' ? selectedShape : undefined;
  const styleTool = styled?.tool ?? tool;
  const styleColor = text?.color ?? styled?.color ?? color;
  const styleSize = styled ? Math.max(1, Math.round(styled.width / unit)) : size;
  const showColors = (tool !== 'select' || !!styled) && !COLORLESS.has(styleTool);
  const showSizes = (tool !== 'select' || !!styled) && styleTool !== 'spotlight';
  const swatches = COLORS.some((c) => c.value === styleColor) ? COLORS : [...COLORS, { value: styleColor, name: `Picked color ${styleColor}` }];

  // Tools, then image changes; Undo and Redo stay on the bar whatever its width.
  const flow: BarItem[] = [
    ...TOOLS.map((t) => ({ label: t.label, icon: t.icon, shortcut: t.key, active: tool === t.tool && !sizing, onClick: () => pickTool(t.tool) })),
    { label: 'Rotate left', icon: RotateCcw, disabled: !doc, onClick: () => bake((c) => rotate(c, -1)) },
    { label: 'Rotate right', icon: RotateCw, disabled: !doc, onClick: () => bake((c) => rotate(c, 1)) },
    { label: 'Flip horizontally', icon: MirrorRectangular, disabled: !doc, onClick: () => bake((c) => flip(c, 'x')) },
    { label: 'Flip vertically', icon: FlipVertical, disabled: !doc, onClick: () => bake((c) => flip(c, 'y')) },
    {
      label: 'Resize',
      icon: Scaling,
      active: !!sizing,
      onClick: () => {
        commitText();
        clearArea();
        openResize();
      },
    },
  ];
  const pinned: BarItem[] = [
    { label: 'Undo', icon: Undo2, disabled: !history || history.at === 0, onClick: () => step(-1) },
    { label: 'Redo', icon: Redo2, disabled: !history || history.at >= history.docs.length - 1, onClick: () => step(1) },
  ];
  const shown = flow.slice(0, bar.visible);
  const hidden = flow.slice(bar.visible);

  // Measured before paint, and again whenever the bar's width changes (rotating a phone, resizing the window).
  useLayoutEffect(() => {
    const el = toolbarRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const measure = (): void => {
      const button = el.querySelector('button');
      const style = getComputedStyle(el);
      const width = el.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
      if (!button || width <= 0) return;
      const gap = parseFloat(style.columnGap) || 0;
      const next = fitToolbar(width, button.offsetWidth + gap, flow.length, pinned.length, gap);
      setBar((b) => (b.visible === next.visible && b.size === next.size ? b : next));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [flow.length, pinned.length]);

  const hint: Partial<Record<Tool, string>> = {
    select: styled ? 'Drag to move, drag a corner to reshape. Shift keeps it straight.' : 'Click a mark to select it. Double-click text to edit it.',
    text: 'Click the image to type; Enter to finish. Click text to edit it.',
    step: 'Click to place the next number.',
    spotlight: 'Drag over what to keep bright.',
    pick: 'Click the image to copy a color; it becomes the drawing color.',
    read: busy === 'read' ? 'Reading…' : 'Drag over text to copy it.',
  };

  return (
    <div className="relative flex min-h-0 flex-1 flex-col text-sm text-muted">
      {/* Covers the editor until the image is on the clipboard; only then does it close. */}
      {busy === 'copy' && (
        <div role="status" className="absolute inset-0 z-30 flex items-center justify-center gap-2.5 bg-surface/75 text-base font-medium text-ink backdrop-blur-sm">
          <Spinner className="size-5 border-accent" /> Copying image…
        </div>
      )}
      <div ref={toolbarRef} role="toolbar" aria-label="Image tools" className="flex flex-wrap items-center gap-1 border-b border-line px-2 py-1.5">
        {[...shown, ...pinned].map((b) => <ToolButton key={b.label} {...b} />)}
        {hidden.length > 0 && <ToolButton label="More tools" icon={Ellipsis} active={hidden.some((b) => b.active)} onClick={() => setMore(true)} />}
        {bar.size && doc && <span className="ml-auto px-1 text-xs tabular-nums">{doc.base.width} × {doc.base.height}</span>}
      </div>
      {more && (
        <MenuSheet
          title={doc ? `More tools · ${doc.base.width} × ${doc.base.height}` : 'More tools'}
          onClose={() => setMore(false)}
          items={hidden.map((b) => ({ label: b.label, icon: b.icon, run: b.onClick, active: b.active, disabled: b.disabled, hint: b.shortcut?.toUpperCase() }))}
        />
      )}

      <div className="flex min-h-11 flex-wrap items-center gap-2 border-b border-line px-3 py-1.5">
        {sizing ? (
          <>
            {(['w', 'h'] as const).map((side) => (
              <label key={side} className="flex items-center gap-1.5">
                {side.toUpperCase()}
                <input
                  type="number"
                  min={1}
                  max={MAX_SIDE}
                  value={sizing[side] || ''}
                  onChange={(e) => setSide(side, Number(e.target.value))}
                  onKeyDown={(e) => e.key === 'Enter' && applyResize()}
                  className={numberClass}
                />
              </label>
            ))}
            <IconButton icon={sizing.lock ? Lock : LockOpen} label={sizing.lock ? 'Keep proportions: on' : 'Keep proportions: off'} pressed={sizing.lock} onClick={() => setSizing({ ...sizing, lock: !sizing.lock })} />
            {doc && (
              <span className="text-xs tabular-nums">
                {percent(sizing.w, doc.base.width) === percent(sizing.h, doc.base.height)
                  ? `${percent(sizing.w, doc.base.width)}%`
                  : `${percent(sizing.w, doc.base.width)}% × ${percent(sizing.h, doc.base.height)}%`}
              </span>
            )}
            <button type="button" disabled={!sizingValid} onClick={applyResize} className={primaryPill}>Apply</button>
            <button type="button" onClick={() => setSizing(null)} className="rounded-lg px-3 py-1.5 hover:bg-raised hover:text-ink">Cancel</button>
          </>
        ) : tool === 'crop' ? (
          areaReady ? (
            <>
              <button type="button" onClick={applyCrop} className={primaryPill}><Crop aria-hidden className="size-4" /> Crop</button>
              <button type="button" onClick={clearArea} className="rounded-lg px-3 py-1.5 hover:bg-raised hover:text-ink">Cancel</button>
            </>
          ) : (
            <span>Drag over the part of the image to keep. Shift makes it square.</span>
          )
        ) : (
          <>
            {tool === 'read' && <ScanLanguagePicker value={language} busy={busy === 'read'} onChange={setLanguage} />}
            {tool === 'pick' && <span aria-hidden className="size-6 rounded-full ring-1 ring-line" style={{ background: color }} />}
            {showColors && tool !== 'pick' && (
              <div role="group" aria-label="Color" className="flex flex-wrap items-center gap-1">
                {swatches.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    title={c.name}
                    aria-label={c.name}
                    aria-pressed={styleColor === c.value}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      setColor(c.value);
                      restyle({ color: c.value });
                    }}
                    style={{ background: c.value }}
                    className={`size-6 rounded-full ring-1 ring-line transition ${styleColor === c.value ? 'ring-2 ring-accent ring-offset-2 ring-offset-surface' : ''}`}
                  />
                ))}
              </div>
            )}
            {showSizes && tool !== 'pick' && tool !== 'read' && (
              <div role="group" aria-label={styleTool === 'blur' ? 'Block size' : styleTool === 'text' ? 'Text size' : 'Thickness'} className="flex items-center gap-0.5">
                {SIZES.map((s) => (
                  <button
                    key={s.k}
                    type="button"
                    title={s.name}
                    aria-label={s.name}
                    aria-pressed={styleSize === s.k}
                    onMouseDown={keepFocus}
                    onClick={() => {
                      setSize(s.k);
                      restyle({ width: unit * s.k });
                    }}
                    className={`flex size-8 items-center justify-center rounded-lg ${styleSize === s.k ? 'bg-raised text-ink ring-1 ring-line' : 'hover:bg-raised'}`}
                  >
                    <span aria-hidden className="rounded-full bg-current" style={{ width: 2 + s.k * 2, height: 2 + s.k * 2 }} />
                  </button>
                ))}
              </div>
            )}
            {styled && <button type="button" onClick={removeSelected} className={pill}><Trash aria-hidden className="size-4" /> Delete</button>}
            {zoom && (
              <button type="button" onClick={() => setZoom(null)} title="Fit the image" className={`${pill} order-last ml-auto tabular-nums`}>
                Fit · {Math.round(zoom * 100)}%
              </button>
            )}
            {note ? (
              <span role={note.error ? 'alert' : 'status'} className={`min-w-0 break-words ${note.error ? 'text-danger' : 'font-medium text-accent'}`}>{note.text}</span>
            ) : (
              hint[tool] && <span className="hidden sm:inline">{hint[tool]}</span>
            )}
          </>
        )}
      </div>

      {/* Centred by auto margins rather than flex centring, so a zoomed image scrolls to every edge. */}
      <div
        ref={stageRef}
        {...gestures.handlers}
        onWheel={(e) => e.ctrlKey && zoomBy(e.deltaY < 0 ? 1.15 : 1 / 1.15, { x: e.clientX, y: e.clientY })}
        className="relative flex min-h-0 flex-1 touch-none overflow-auto bg-[repeating-conic-gradient(#0000_0_25%,#ffffff0a_0_50%)] bg-[length:16px_16px] p-3"
      >
        {loadError ? (
          <p role="alert" className="m-auto text-danger">{loadError}</p>
        ) : !doc ? (
          <div aria-busy="true" className="m-auto h-40 w-full animate-pulse rounded-xl bg-raised" />
        ) : (
          <canvas
            ref={viewRef}
            aria-label="Image being edited"
            onClick={onClick}
            onDoubleClick={(e) => tool === 'select' && editTextAt(toImage(e))}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            style={
              sizing
                ? // The preview stretches to the new size; the pixels change on Apply.
                  { width: sizing.w * previewScale(sizing), height: sizing.h * previewScale(sizing), maxWidth: 'none', maxHeight: 'none' }
                : {
                    cursor: tool === 'text' ? 'text' : tool === 'select' ? 'default' : tool === 'pick' ? 'copy' : 'crosshair',
                    ...(zoom && committed ? { width: committed.width * zoom, height: committed.height * zoom, maxWidth: 'none', maxHeight: 'none' } : {}),
                  }
            }
            className="m-auto max-h-full max-w-full shrink-0 touch-none shadow-card"
          />
        )}
        {sizing && doc && (
          // Centred over the image like the canvas itself, so no measuring is needed.
          <div
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 outline-2 outline-accent outline-dashed"
            style={{ width: sizing.w * previewScale(sizing), height: sizing.h * previewScale(sizing) }}
          >
            {RESIZE_HANDLES.map((handle) => (
              <span
                key={`${handle.x},${handle.y}`}
                onPointerDown={(e) => {
                  e.preventDefault();
                  // Enter then applies, rather than pressing whatever control was clicked last.
                  if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
                  e.currentTarget.setPointerCapture(e.pointerId);
                  resizeFrom.current = { x: e.clientX, y: e.clientY, w: sizing.w, h: sizing.h, scale: previewScale(sizing), handle };
                }}
                onPointerMove={onResizeMove}
                onPointerUp={() => (resizeFrom.current = null)}
                onPointerCancel={() => (resizeFrom.current = null)}
                style={{ left: `${((handle.x + 1) / 2) * 100}%`, top: `${((handle.y + 1) / 2) * 100}%`, cursor: RESIZE_CURSOR[`${handle.x},${handle.y}`] }}
                className="pointer-events-auto absolute size-3.5 -translate-x-1/2 -translate-y-1/2 touch-none rounded-sm border-2 border-accent bg-white shadow max-sm:size-5"
              />
            ))}
          </div>
        )}
        {text && (
          <input
            autoFocus
            aria-label="Text to add"
            value={text.value}
            onChange={(e) => showText({ ...text, value: e.target.value })}
            onBlur={commitText}
            onKeyDown={(e) => {
              if (e.key === 'Enter') commitText();
              else if (e.key === 'Escape') showText(null);
              else return;
              e.preventDefault();
            }}
            style={{ left: text.left, top: text.top, fontSize: text.px, color: text.color, fontFamily: TEXT_FONT, lineHeight: 1 }}
            className="absolute min-w-24 bg-transparent p-0 font-semibold outline-2 outline-accent outline-dashed"
          />
        )}
      </div>

      {/* One row on a phone too: Cancel and the dropdowns go to icons, Copy & close and Save to Clipply to one word. */}
      <footer className="flex flex-wrap items-center gap-2 border-t border-line p-3">
        <button type="button" onClick={close} aria-label="Cancel" title="Cancel" className={`${pill} max-sm:px-2.5`}>
          <X aria-hidden className="size-4" /> <span className="max-sm:hidden">Cancel</span>
        </button>
        {committed && <ImageExport source={async () => committed} />}
        <span className="ml-auto flex items-center gap-2">
          <button type="button" {...busyClick(!!busy, () => void copyAndClose())} disabled={!committed} aria-label="Copy & close" className={`${pill} max-sm:px-2.5`}>
            <ClipboardCopy aria-hidden className="size-4" /> {busy === 'copy' ? 'Copying…' : <><span className="sm:hidden">Copy</span><span className="max-sm:hidden">Copy & close</span></>}
          </button>
          <button type="button" {...busyClick(!!busy, save)} disabled={!committed} aria-label="Save to Clipply" className={`${primaryPill} max-sm:px-3`}>
            <Save aria-hidden className="size-4" /> <span className="sm:hidden">Save</span><span className="max-sm:hidden">Save to Clipply</span>
          </button>
        </span>
      </footer>
    </div>
  );
}
