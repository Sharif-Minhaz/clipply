import { describe, expect, it } from 'vitest';

import { clampRect, constrain, dragHandle, handles, hitTest, inkOn, keepRatio, moveShape, nextStep, rectOf, shapeBounds, strokeUnit, toHex, type Shape } from './imageTools';
import { isWebLink } from './qr';

describe('image editor geometry', () => {
  it('turns a drag in any direction into a rectangle, cut to the image', () => {
    expect(rectOf({ x: 50, y: 40 }, { x: 10, y: 60 })).toEqual({ x: 10, y: 40, w: 40, h: 20 });
    expect(clampRect({ x: -5.4, y: 90, w: 30, h: 50 }, 100, 120)).toEqual({ x: 0, y: 90, w: 25, h: 30 });
    expect(clampRect({ x: 120, y: 0, w: 10, h: 10 }, 100, 100)).toBeNull();
  });

  it('keeps proportions when resizing, and scales strokes with the image', () => {
    expect(keepRatio(960, 1920, 1080)).toBe(540);
    expect(keepRatio(1, 4000, 10)).toBe(1);
    expect(strokeUnit(390, 844)).toBe(1);
    expect(strokeUnit(3840, 2160)).toBe(6);
  });
});

describe('selecting and moving marks', () => {
  const textWidth = (s: { text: string }): number => s.text.length * 10;
  const shapes: Shape[] = [
    { tool: 'blur', color: '#000', width: 2, a: { x: 10, y: 10 }, b: { x: 110, y: 60 } },
    { tool: 'arrow', color: '#f00', width: 4, a: { x: 0, y: 200 }, b: { x: 200, y: 200 } },
    { tool: 'text', color: '#000', width: 2, a: { x: 50, y: 30 }, text: 'Hi there' },
  ];

  it('picks the topmost mark: lines by their stroke, the rest by their box', () => {
    expect(hitTest(shapes, { x: 60, y: 35 }, 3, textWidth)).toBe(2);
    expect(hitTest(shapes, { x: 20, y: 50 }, 3, textWidth)).toBe(0);
    expect(hitTest(shapes, { x: 100, y: 204 }, 3, textWidth)).toBe(1);
    expect(hitTest(shapes, { x: 100, y: 220 }, 3, textWidth)).toBeNull();
  });

  it('moves every point of a mark and nothing else', () => {
    expect(moveShape(shapes[0]!, 5, -5)).toEqual({ ...shapes[0], a: { x: 15, y: 5 }, b: { x: 115, y: 55 } });
    const pen: Shape = { tool: 'pen', color: '#000', width: 2, points: [{ x: 1, y: 1 }, { x: 3, y: 4 }] };
    expect(moveShape(pen, 1, 1)).toEqual({ ...pen, points: [{ x: 2, y: 2 }, { x: 4, y: 5 }] });
    expect(shapeBounds(shapes[2]!, textWidth)).toEqual({ x: 50, y: 30, w: 80, h: 12 });
  });
});

describe('drawing helpers', () => {
  it('keeps lines at 45° steps and boxes square while Shift is held', () => {
    // The drag's length is kept; only its direction snaps.
    const flat = constrain({ x: 0, y: 0 }, { x: 10, y: 3 }, 'angle');
    expect([flat.x, flat.y]).toEqual([Math.hypot(10, 3), 0]);
    const diag = constrain({ x: 0, y: 0 }, { x: 10, y: 9 }, 'angle');
    expect(diag.x).toBeCloseTo(diag.y);
    expect(constrain({ x: 0, y: 0 }, { x: 10, y: -4 }, 'square')).toEqual({ x: 10, y: -10 });
  });

  it('reshapes a box from any corner, keeping the opposite one, and a line from either end', () => {
    const box: Shape = { tool: 'rect', color: '#000', width: 2, a: { x: 10, y: 10 }, b: { x: 50, y: 30 } };
    expect(handles(box)).toEqual([{ x: 10, y: 10 }, { x: 50, y: 10 }, { x: 10, y: 30 }, { x: 50, y: 30 }]);
    const moved = dragHandle(box, 1, { x: 80, y: 0 });
    expect('b' in moved && rectOf(moved.a, moved.b)).toEqual({ x: 10, y: 0, w: 70, h: 30 });
    const line: Shape = { tool: 'arrow', color: '#000', width: 2, a: { x: 0, y: 0 }, b: { x: 5, y: 5 } };
    expect(dragHandle(line, 0, { x: 1, y: 2 })).toEqual({ ...line, a: { x: 1, y: 2 } });
    expect(handles({ tool: 'text', color: '#000', width: 2, a: { x: 0, y: 0 }, text: 'x' })).toEqual([]);
  });

  it('numbers steps past the highest, and picks text that reads on a color', () => {
    const step = (n: number): Shape => ({ tool: 'step', color: '#000', width: 2, a: { x: 0, y: 0 }, n });
    expect(nextStep([])).toBe(1);
    expect(nextStep([step(1), step(4)])).toBe(5);
    expect(inkOn('#facc15')).toBe('#111827');
    expect(inkOn('#3b82f6')).toBe('#ffffff');
    expect(toHex(6, 173, 191)).toBe('#06adbf');
  });

  it('selects a spotlight by its edge, so marks inside it stay reachable', () => {
    const spot: Shape = { tool: 'spotlight', color: '#000', width: 2, a: { x: 0, y: 0 }, b: { x: 100, y: 100 } };
    expect(hitTest([spot], { x: 50, y: 50 }, 4, () => 0)).toBeNull();
    expect(hitTest([spot], { x: 1, y: 50 }, 4, () => 0)).toBe(0);
  });

  it('offers to open only web links read from a QR code', () => {
    expect(isWebLink(' https://example.com/x ')).toBe(true);
    expect(isWebLink('javascript:alert(1)')).toBe(false);
    expect(isWebLink('WIFI:S:home;T:WPA;P:secret;;')).toBe(false);
  });
});

describe('editor toolbar', () => {
  it('fits one row with the image size, else two rows, else two rows ending in More', async () => {
    const { fitToolbar } = await import('./imageEditor');
    // 19 tools and image changes, plus Undo and Redo.
    expect(fitToolbar(900, 34, 19, 2)).toEqual({ visible: 19, size: true });
    expect(fitToolbar(600, 34, 19, 2)).toEqual({ visible: 19, size: false });
    // A 390px phone with 40px buttons: 8 a row, the last row ending in Undo, Redo, More.
    expect(fitToolbar(374, 42, 19, 2)).toEqual({ visible: 13, size: false });
  });
});

describe('resizing by handles', () => {
  it('grows by twice the drag (the image stays centred), corners keep proportions when locked, sides stretch', async () => {
    const { dragResize } = await import('./imageTools');
    const start = { w: 800, h: 500 };
    expect(dragResize(start, { x: 1, y: 0 }, 50, 999, true)).toEqual({ w: 900, h: 500 });
    expect(dragResize(start, { x: -1, y: 0 }, 50, 0, false)).toEqual({ w: 700, h: 500 });
    expect(dragResize(start, { x: 1, y: 1 }, -200, -10, true)).toEqual({ w: 400, h: 250 });
    expect(dragResize(start, { x: 1, y: 1 }, -200, -10, false)).toEqual({ w: 400, h: 480 });
    expect(dragResize(start, { x: 0, y: -1 }, 0, 400, false)).toEqual({ w: 800, h: 1 });
  });
});
