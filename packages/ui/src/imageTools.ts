/**
 * Canvas work behind the image editor: decode and encode, crop/resize/rotate/flip, and the marks drawn
 * on top (pen, marker, line, arrow, rectangle, ellipse, blur, spotlight, numbered step, text). Marks are kept as shapes in image
 * pixels so undo is free and they are only burned into pixels on export or before a crop/resize/turn.
 */

export type ImageType = 'image/png' | 'image/jpeg' | 'image/webp';

export const IMAGE_FORMATS: ReadonlyArray<{ mime: ImageType; ext: string; label: string }> = [
  { mime: 'image/png', ext: 'png', label: 'PNG' },
  { mime: 'image/jpeg', ext: 'jpg', label: 'JPG' },
  { mime: 'image/webp', ext: 'webp', label: 'WebP' },
];

/** Largest side the editor makes; browsers refuse canvases much past this. */
export const MAX_SIDE = 16_384;

export interface Point { x: number; y: number }
export interface Rect { x: number; y: number; w: number; h: number }

export type Shape =
  | { tool: 'pen' | 'marker'; color: string; width: number; points: Point[] }
  | { tool: 'line' | 'arrow' | 'rect' | 'ellipse' | 'blur' | 'spotlight'; color: string; width: number; a: Point; b: Point }
  | { tool: 'text'; color: string; width: number; a: Point; text: string }
  | { tool: 'step'; color: string; width: number; a: Point; n: number };

export type ShapeTool = Shape['tool'];

export const rectOf = (a: Point, b: Point): Rect => ({ x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y) });

/** `r` cut to the image and to whole pixels; null when nothing is left. */
export function clampRect(r: Rect, width: number, height: number): Rect | null {
  const x = Math.max(0, Math.round(r.x));
  const y = Math.max(0, Math.round(r.y));
  const w = Math.min(width, Math.round(r.x + r.w)) - x;
  const h = Math.min(height, Math.round(r.y + r.h)) - y;
  return w >= 1 && h >= 1 ? { x, y, w, h } : null;
}

/** The other side for a new `side` length that keeps `w`:`h`, at least 1px. */
export const keepRatio = (side: number, from: number, to: number): number => Math.max(1, Math.round((side * to) / from));

/**
 * The size a resize handle gives. `handle` is the edge or corner (x and y each -1, 0 or 1; 0 leaves that side);
 * `dx`/`dy` is how far it moved, in image pixels. The image stays centred, so an edge moves by half the change
 * in size: the size changes by twice the drag, keeping the handle under the pointer. With `lock`, a corner keeps
 * the proportions, following whichever side changed more. Whole pixels, 1 to MAX_SIDE.
 */
export function dragResize(start: { w: number; h: number }, handle: { x: number; y: number }, dx: number, dy: number, lock: boolean): { w: number; h: number } {
  let w = start.w + handle.x * 2 * dx;
  let h = start.h + handle.y * 2 * dy;
  if (lock && handle.x && handle.y) {
    const r = Math.abs(w / start.w - 1) >= Math.abs(h / start.h - 1) ? w / start.w : h / start.h;
    [w, h] = [start.w * r, start.h * r];
  }
  const side = (n: number): number => Math.min(MAX_SIDE, Math.max(1, Math.round(n)));
  return { w: side(w), h: side(h) };
}

/** One stroke unit for an image: marks look the same weight on a phone screenshot and a 4K one. */
export const strokeUnit = (width: number, height: number): number => Math.max(1, Math.round(Math.max(width, height) / 600));

/** Text height for a mark of stroke `width`. */
export const textSize = (width: number): number => Math.round(width * 6);

/** Radius of a numbered step badge of stroke `width`. */
export const stepRadius = (width: number): number => Math.round(width * 5 + 6);

/** The next step badge's number: one past the highest, so deleting one never renumbers the rest. */
export const nextStep = (shapes: readonly Shape[]): number => 1 + Math.max(0, ...shapes.map((s) => (s.tool === 'step' ? s.n : 0)));

export const toHex = (r: number, g: number, b: number): string => `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('')}`;

/** Dark text on light colors, white on dark ones (WCAG relative luminance of a #rrggbb color). */
export function inkOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.4 ? '#111827' : '#ffffff';
}

/** Where a drag to `p` ends with Shift held: lines at 45° steps, boxes square. */
export function constrain(a: Point, p: Point, mode: 'angle' | 'square'): Point {
  const dx = p.x - a.x;
  const dy = p.y - a.y;
  if (mode === 'square') {
    const side = Math.max(Math.abs(dx), Math.abs(dy));
    return { x: a.x + (dx < 0 ? -side : side), y: a.y + (dy < 0 ? -side : side) };
  }
  const step = Math.PI / 4;
  const angle = Math.round(Math.atan2(dy, dx) / step) * step;
  const length = Math.hypot(dx, dy);
  return { x: a.x + Math.cos(angle) * length, y: a.y + Math.sin(angle) * length };
}

/** The points that reshape a mark when dragged: a line's two ends, or a box's four corners (tl, tr, bl, br). */
export function handles(s: Shape): Point[] {
  if (!('b' in s)) return [];
  if (s.tool === 'line' || s.tool === 'arrow') return [s.a, s.b];
  const r = rectOf(s.a, s.b);
  return [{ x: r.x, y: r.y }, { x: r.x + r.w, y: r.y }, { x: r.x, y: r.y + r.h }, { x: r.x + r.w, y: r.y + r.h }];
}

/** `s` with handle `i` dragged to `p`; a box keeps the opposite corner where it was. */
export function dragHandle(s: Shape, i: number, p: Point): Shape {
  if (!('b' in s)) return s;
  if (s.tool === 'line' || s.tool === 'arrow') return i === 0 ? { ...s, a: p } : { ...s, b: p };
  return { ...s, a: handles(s)[3 - i]!, b: p };
}

export const TEXT_FONT = '"Atkinson Hyperlegible Next Variable", ui-sans-serif, system-ui, sans-serif';

/** The canvas font of a text mark of stroke `width`. */
export const textFont = (width: number): string => `600 ${textSize(width)}px ${TEXT_FONT}`;

/** How far a mark's ink reaches past its points: half the drawn line. */
const reach = (s: Shape): number => (s.tool === 'marker' ? s.width * 2 : ['pen', 'line', 'arrow', 'rect', 'ellipse'].includes(s.tool) ? s.width / 2 : 0);

/** The box a mark covers; `textWidth` measures a text mark (a canvas's measureText). */
export function shapeBounds(s: Shape, textWidth: (s: Shape & { tool: 'text' }) => number): Rect {
  if (s.tool === 'text') return { x: s.a.x, y: s.a.y, w: textWidth(s), h: textSize(s.width) };
  if (s.tool === 'step') {
    const r = stepRadius(s.width);
    return { x: s.a.x - r, y: s.a.y - r, w: r * 2, h: r * 2 };
  }
  const pts = 'points' in s ? s.points : [s.a, s.b];
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const r = reach(s);
  const x = Math.min(...xs) - r;
  const y = Math.min(...ys) - r;
  return { x, y, w: Math.max(...xs) + r - x, h: Math.max(...ys) + r - y };
}

const distToSegment = (p: Point, a: Point, b: Point): number => {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const t = dx || dy ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy))) : 0;
  return Math.hypot(p.x - (a.x + t * dx), p.y - (a.y + t * dy));
};

/**
 * The topmost mark under `p` (lines by their stroke, a spotlight by its edge so it does not cover the marks in it,
 * the rest by their box), within `slack` pixels; null for none.
 */
export function hitTest(shapes: readonly Shape[], p: Point, slack: number, textWidth: (s: Shape & { tool: 'text' }) => number): number | null {
  for (let i = shapes.length - 1; i >= 0; i--) {
    const s = shapes[i]!;
    const near = slack + reach(s);
    const pts = 'points' in s ? s.points : s.tool === 'line' || s.tool === 'arrow' ? [s.a, s.b] : null;
    if (pts) {
      if (pts.some((a, j) => distToSegment(p, a, pts[j + 1] ?? a) <= near)) return i;
    } else {
      const r = shapeBounds(s, textWidth);
      const inside = (pad: number): boolean => p.x >= r.x - pad && p.x <= r.x + r.w + pad && p.y >= r.y - pad && p.y <= r.y + r.h + pad;
      if (inside(slack) && (s.tool !== 'spotlight' || !inside(-slack))) return i;
    }
  }
  return null;
}

/** `s` moved by `dx`, `dy`. */
export function moveShape(s: Shape, dx: number, dy: number): Shape {
  const by = (p: Point): Point => ({ x: p.x + dx, y: p.y + dy });
  if ('points' in s) return { ...s, points: s.points.map(by) };
  if ('b' in s) return { ...s, a: by(s.a), b: by(s.b) };
  return { ...s, a: by(s.a) };
}

export function blank(width: number, height: number): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = width;
  c.height = height;
  return c;
}

const ctx2d = (c: HTMLCanvasElement): CanvasRenderingContext2D => {
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('This device cannot draw images');
  return ctx;
};

/** A fresh canvas of `width`×`height` with `paint` run on it. */
function redraw(width: number, height: number, paint: (ctx: CanvasRenderingContext2D) => void): HTMLCanvasElement {
  const c = blank(width, height);
  const ctx = ctx2d(c);
  ctx.imageSmoothingQuality = 'high';
  paint(ctx);
  return c;
}

export async function decode(bytes: Uint8Array, mime: string): Promise<HTMLCanvasElement> {
  const bmp = await createImageBitmap(new Blob([bytes as Uint8Array<ArrayBuffer>], { type: mime }));
  try {
    return redraw(bmp.width, bmp.height, (ctx) => ctx.drawImage(bmp, 0, 0));
  } finally {
    bmp.close();
  }
}

/** JPEG has no transparency, so it is laid on white rather than the encoder's black. */
export async function encode(src: HTMLCanvasElement, mime: ImageType, quality = 0.92): Promise<Uint8Array> {
  const c = mime === 'image/jpeg'
    ? redraw(src.width, src.height, (ctx) => {
        ctx.fillStyle = '#fff';
        ctx.fillRect(0, 0, src.width, src.height);
        ctx.drawImage(src, 0, 0);
      })
    : src;
  const blob = await new Promise<Blob | null>((resolve) => c.toBlob(resolve, mime, quality));
  // An encoder the browser lacks silently falls back to PNG.
  if (!blob || blob.type !== mime) throw new Error(`This device cannot make ${IMAGE_FORMATS.find((f) => f.mime === mime)?.label ?? mime} images`);
  return new Uint8Array(await blob.arrayBuffer());
}

export const crop = (src: HTMLCanvasElement, r: Rect): HTMLCanvasElement =>
  redraw(r.w, r.h, (ctx) => ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h));

export const resize = (src: HTMLCanvasElement, width: number, height: number): HTMLCanvasElement =>
  redraw(width, height, (ctx) => ctx.drawImage(src, 0, 0, width, height));

/** A quarter turn, clockwise for 1. */
export const rotate = (src: HTMLCanvasElement, dir: 1 | -1): HTMLCanvasElement =>
  redraw(src.height, src.width, (ctx) => {
    ctx.translate(src.height / 2, src.width / 2);
    ctx.rotate((dir * Math.PI) / 2);
    ctx.drawImage(src, -src.width / 2, -src.height / 2);
  });

/** Mirrors left-right (`x`) or upside down (`y`). */
export const flip = (src: HTMLCanvasElement, axis: 'x' | 'y'): HTMLCanvasElement =>
  redraw(src.width, src.height, (ctx) => {
    ctx.translate(axis === 'x' ? src.width : 0, axis === 'y' ? src.height : 0);
    ctx.scale(axis === 'x' ? -1 : 1, axis === 'y' ? -1 : 1);
    ctx.drawImage(src, 0, 0);
  });

/**
 * Draws the image and its marks. Spotlights dim everything outside all of them at once, under the other
 * marks, so two spotlights do not dim each other and an arrow outside one stays bright.
 */
export function paintDoc(ctx: CanvasRenderingContext2D, base: HTMLCanvasElement, shapes: readonly Shape[]): void {
  ctx.drawImage(base, 0, 0);
  const spots = shapes.flatMap((s) => (s.tool === 'spotlight' ? [rectOf(s.a, s.b)] : []));
  if (spots.length) {
    const veil = redraw(base.width, base.height, (v) => {
      v.fillStyle = 'rgb(0 0 0 / 0.6)';
      v.fillRect(0, 0, base.width, base.height);
      for (const r of spots) v.clearRect(r.x, r.y, r.w, r.h);
    });
    ctx.drawImage(veil, 0, 0);
  }
  for (const s of shapes) drawShape(ctx, s);
}

/** The image with its marks burned in. */
export const flatten = (base: HTMLCanvasElement, shapes: readonly Shape[]): HTMLCanvasElement =>
  redraw(base.width, base.height, (ctx) => paintDoc(ctx, base, shapes));

/** The color of the pixel at `p`, or null outside the image. */
export function pixelHex(src: HTMLCanvasElement, p: Point): string | null {
  const x = Math.floor(p.x);
  const y = Math.floor(p.y);
  if (x < 0 || y < 0 || x >= src.width || y >= src.height) return null;
  const [r, g, b] = ctx2d(src).getImageData(x, y, 1, 1).data;
  return toHex(r!, g!, b!);
}

/** `quality` for JPG and WebP (PNG has none), or the most that fits in `maxBytes` (any format). */
export type ExportSize = { quality: number } | { maxBytes: number };

/**
 * Encodes to fit `size`. For a byte limit, lossy formats take the best quality that fits; when even a low
 * quality is too big (or for PNG), the image shrinks by a quarter and tries again.
 */
export async function encodeSized(src: HTMLCanvasElement, mime: ImageType, size: ExportSize): Promise<Uint8Array> {
  if ('quality' in size) return encode(src, mime, size.quality);
  let c = src;
  for (let round = 0; round < 10; round++) {
    if (mime === 'image/png') {
      const data = await encode(c, mime);
      if (data.length <= size.maxBytes) return data;
    } else {
      let [lo, hi, best] = [0.3, 0.95, null as Uint8Array | null];
      for (let i = 0; i < 6; i++) {
        const q = (lo + hi) / 2;
        const data = await encode(c, mime, q);
        if (data.length <= size.maxBytes) [lo, best] = [q, data];
        else hi = q;
      }
      if (best) return best;
    }
    c = resize(c, Math.max(1, Math.round(c.width * 0.75)), Math.max(1, Math.round(c.height * 0.75)));
  }
  throw new Error('The image cannot be made that small');
}

/**
 * Blur is a coarse mosaic of what is under it rather than a soft blur: a soft blur of text can often
 * be read back, big blocks cannot.
 */
function pixelate(ctx: CanvasRenderingContext2D, area: Rect, block: number): void {
  const r = clampRect(area, ctx.canvas.width, ctx.canvas.height);
  if (!r) return;
  const small = redraw(Math.max(1, Math.round(r.w / block)), Math.max(1, Math.round(r.h / block)), (s) =>
    s.drawImage(ctx.canvas, r.x, r.y, r.w, r.h, 0, 0, s.canvas.width, s.canvas.height),
  );
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(small, 0, 0, small.width, small.height, r.x, r.y, r.w, r.h);
}

export function drawShape(ctx: CanvasRenderingContext2D, s: Shape): void {
  ctx.save();
  ctx.strokeStyle = s.color;
  ctx.fillStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  switch (s.tool) {
    case 'pen':
    case 'marker': {
      if (s.tool === 'marker') {
        ctx.globalAlpha = 0.4;
        ctx.lineWidth = s.width * 4;
      }
      const [first, ...rest] = s.points;
      if (!first) break;
      ctx.beginPath();
      ctx.moveTo(first.x, first.y);
      // A tap leaves a dot.
      for (const p of rest.length ? rest : [{ x: first.x + 0.01, y: first.y }]) ctx.lineTo(p.x, p.y);
      ctx.stroke();
      break;
    }
    case 'line':
    case 'arrow': {
      const { a, b } = s;
      const angle = Math.atan2(b.y - a.y, b.x - a.x);
      const head = s.tool === 'arrow' ? s.width * 3 + 8 : 0;
      // The shaft stops inside the head so its round end does not poke past the tip.
      const end = { x: b.x - Math.cos(angle) * head * 0.6, y: b.y - Math.sin(angle) * head * 0.6 };
      ctx.beginPath();
      ctx.moveTo(a.x, a.y);
      ctx.lineTo(end.x, end.y);
      ctx.stroke();
      if (head) {
        ctx.beginPath();
        ctx.moveTo(b.x, b.y);
        ctx.lineTo(b.x - head * Math.cos(angle - 0.45), b.y - head * Math.sin(angle - 0.45));
        ctx.lineTo(b.x - head * Math.cos(angle + 0.45), b.y - head * Math.sin(angle + 0.45));
        ctx.closePath();
        ctx.fill();
      }
      break;
    }
    case 'rect': {
      const r = rectOf(s.a, s.b);
      ctx.strokeRect(r.x, r.y, r.w, r.h);
      break;
    }
    case 'ellipse': {
      const r = rectOf(s.a, s.b);
      ctx.beginPath();
      ctx.ellipse(r.x + r.w / 2, r.y + r.h / 2, r.w / 2, r.h / 2, 0, 0, Math.PI * 2);
      ctx.stroke();
      break;
    }
    case 'blur':
      pixelate(ctx, rectOf(s.a, s.b), Math.max(6, s.width * 4));
      break;
    case 'text':
      ctx.font = textFont(s.width);
      ctx.textBaseline = 'top';
      ctx.fillText(s.text, s.a.x, s.a.y);
      break;
    case 'step': {
      const r = stepRadius(s.width);
      ctx.beginPath();
      ctx.arc(s.a.x, s.a.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = inkOn(s.color);
      ctx.font = `700 ${Math.round(r * (s.n > 9 ? 1 : 1.2))}px ${TEXT_FONT}`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(String(s.n), s.a.x, s.a.y + r * 0.05);
      break;
    }
    case 'spotlight':
      // Drawn by paintDoc, all spotlights together.
      break;
  }
  ctx.restore();
}
