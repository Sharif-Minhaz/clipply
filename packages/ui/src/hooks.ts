import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { flushSync } from 'react-dom';
import type { ClipView, ListFilter } from '@clipply/sync-engine';

import { useClipply } from './client';

/** Live, filtered page of history (`offset`/`limit`). Reloads on every change event; out-of-order responses are dropped. */
export function useClipList(filter: ListFilter): { items: ClipView[] | null; total: number; error: Error | null } {
  const client = useClipply();
  const [items, setItems] = useState<ClipView[] | null>(null);
  const [total, setTotal] = useState(0);
  const [error, setError] = useState<Error | null>(null);
  const key = JSON.stringify(filter);
  const latest = useRef(0);

  useEffect(() => {
    let alive = true;
    const load = (): void => {
      const ticket = ++latest.current;
      client.list(JSON.parse(key) as ListFilter).then(
        (result) => {
          if (alive && ticket === latest.current) {
            setItems(result.items);
            setTotal(result.total);
            setError(null);
          }
        },
        (e: unknown) => {
          if (alive && ticket === latest.current) setError(e instanceof Error ? e : new Error(String(e)));
        },
      );
    };
    load();
    const off = client.subscribe(load);
    return () => {
      alive = false;
      off();
    };
  }, [client, key]);

  return { items, total, error };
}

/** A link item's Open Graph image (as a blob: URL) and title; nothing until loaded or when there is none. */
export function useLinkPreview(id: string, enabled: boolean): { title?: string; imageUrl?: string } {
  const client = useClipply();
  const [preview, setPreview] = useState<{ title?: string; imageUrl?: string }>({});

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let created: string | null = null;
    client.linkPreview(id).then(
      (p) => {
        if (!alive || !p) return;
        if (p.image) created = URL.createObjectURL(new Blob([p.image as Uint8Array<ArrayBuffer>], { type: p.imageMime ?? 'image/png' }));
        setPreview({ ...(p.title ? { title: p.title } : {}), ...(created ? { imageUrl: created } : {}) });
      },
      () => {
        // No preview: the card shows the plain link.
      },
    );
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
      setPreview({});
    };
  }, [client, id, enabled]);

  return preview;
}

/** Decrypted thumbnail as a short-lived blob: URL; revoked on unmount so plaintext does not linger. */
export function useThumbUrl(id: string, enabled: boolean): string | null {
  const client = useClipply();
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    let alive = true;
    let created: string | null = null;
    client.readThumb(id).then(
      (bytes) => {
        if (!alive || !bytes) return;
        created = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>]));
        setUrl(created);
      },
      () => {
        // A missing or unreadable thumbnail falls back to the kind placeholder.
      },
    );
    return () => {
      alive = false;
      if (created) URL.revokeObjectURL(created);
      setUrl(null);
    };
  }, [client, id, enabled]);

  return url;
}

/** A per-device choice kept in local storage (not synced); `fallback` when unset, unknown or storage is blocked. */
export function useStoredChoice<T extends string>(key: string, options: readonly T[], fallback: T): [T, (v: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const v = localStorage.getItem(key);
      return options.find((o) => o === v) ?? fallback;
    } catch {
      return fallback;
    }
  });
  const choose = (v: T): void => {
    setValue(v);
    try {
      localStorage.setItem(key, v);
    } catch {
      // Storage blocked: the choice still holds until the app restarts.
    }
  };
  return [value, choose];
}

/**
 * One action at a time: `act(fn)` gives a handler that runs `fn` with `busy` set, ignoring calls while another runs.
 * Show `busy` with `aria-disabled`, not `disabled`: disabling the focused button drops focus to <body>, so
 * the arrow keys would stop moving through clips after Enter.
 */
export function useBusy(): { busy: boolean; act: (fn: () => Promise<void>) => () => Promise<void> } {
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const act = (fn: () => Promise<void>) => async (): Promise<void> => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try {
      await fn();
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, act };
}

/** Spread on a button that `busy` blocks: it ignores clicks and says so with `aria-disabled`, but keeps focus (see `useBusy`). */
export function busyClick<H>(busy: boolean, onClick: H): { onClick: H | undefined; 'aria-disabled': true | undefined } {
  return { onClick: busy ? undefined : onClick, 'aria-disabled': busy || undefined };
}

/**
 * Touch-and-hold (half a second, finger still) or a right-click calls `onLongPress`. The click that ends a hold is
 * swallowed, so holding a card does not also copy it.
 */
export function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const start = useRef<{ x: number; y: number } | null>(null);
  const held = useRef(false);
  const cancel = (): void => {
    clearTimeout(timer.current);
    start.current = null;
  };
  return {
    onPointerDown: (e: ReactPointerEvent) => {
      held.current = false;
      if (e.pointerType !== 'touch') return;
      start.current = { x: e.clientX, y: e.clientY };
      timer.current = setTimeout(() => {
        held.current = true;
        onLongPress();
      }, 500);
    },
    onPointerMove: (e: ReactPointerEvent) => {
      const s = start.current;
      if (s && Math.hypot(e.clientX - s.x, e.clientY - s.y) > 10) cancel();
    },
    onPointerUp: cancel,
    onPointerCancel: cancel,
    onContextMenu: (e: ReactMouseEvent) => {
      e.preventDefault();
      onLongPress();
    },
    onClickCapture: (e: ReactMouseEvent) => {
      if (!held.current) return;
      held.current = false;
      e.preventDefault();
      e.stopPropagation();
    },
  };
}

/**
 * Touch gestures on an element. Two fingers pinch: `onPinch` gets the scale step since the last move, how far
 * the point between the fingers moved, and that point. With `onPan`, one finger pans. Mouse and pen are left
 * alone. The handlers run in the capture phase, so a pinch keeps a drawing canvas inside from seeing its moves.
 */
export function useTouchGestures({ onPinch, onPan }: {
  onPinch: (k: number, dx: number, dy: number, at: { x: number; y: number }) => void;
  onPan?: (dx: number, dy: number) => void;
}) {
  const points = useRef(new Map<number, { x: number; y: number }>());
  const last = useRef<{ d: number; x: number; y: number } | null>(null);
  const span = (): { d: number; x: number; y: number } => {
    const [a, b] = [...points.current.values()] as [{ x: number; y: number }, { x: number; y: number }];
    return { d: Math.hypot(a.x - b.x, a.y - b.y) || 1, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  };
  const lift = (e: ReactPointerEvent): void => {
    points.current.delete(e.pointerId);
    last.current = points.current.size >= 2 ? span() : null;
  };
  return {
    /** Two or more fingers are down. */
    pinching: (): boolean => points.current.size >= 2,
    handlers: {
      onPointerDownCapture: (e: ReactPointerEvent) => {
        if (e.pointerType !== 'touch') return;
        points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (points.current.size >= 2) last.current = span();
      },
      onPointerMoveCapture: (e: ReactPointerEvent) => {
        const before = points.current.get(e.pointerId);
        if (!before) return;
        points.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
        if (points.current.size >= 2 && last.current) {
          const now = span();
          onPinch(now.d / last.current.d, now.x - last.current.x, now.y - last.current.y, now);
          last.current = now;
          e.stopPropagation();
        } else if (onPan) onPan(e.clientX - before.x, e.clientY - before.y);
      },
      onPointerUpCapture: lift,
      onPointerCancelCapture: lift,
    },
  };
}

/**
 * Zooms a scroll container's content by `step` around the screen point `at` (kept in place), then moves it by
 * `dx`/`dy`. `apply` changes the content size; it must render before the scroll is set, hence flushSync.
 */
export function zoomScroller(el: HTMLElement, step: number, at: { x: number; y: number }, dx: number, dy: number, apply: () => void): void {
  flushSync(apply);
  const r = el.getBoundingClientRect();
  const mx = at.x - r.left;
  const my = at.y - r.top;
  el.scrollLeft = (el.scrollLeft + mx) * step - mx - dx;
  el.scrollTop = (el.scrollTop + my) * step - my - dy;
}
