import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { Lock } from 'lucide-react';

/** Covers the whole app, menus and dialogs included, and keeps keyboard and screen readers out of it. `children`: how to unlock. */
export function LockScreen({ children }: { children?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const others = [...document.body.children].filter((el): el is HTMLElement => el instanceof HTMLElement && el !== ref.current && !el.inert);
    for (const el of others) el.inert = true;
    return () => {
      for (const el of others) el.inert = false;
    };
  }, []);
  return createPortal(
    <div ref={ref} role="dialog" aria-modal="true" aria-label="Clipply is locked" className="fixed inset-0 z-100 flex flex-col items-center justify-center gap-5 bg-surface p-6 text-ink">
      <span aria-hidden className="pad flex size-14 items-center justify-center rounded-2xl"><Lock strokeWidth={1.75} className="size-6" /></span>
      <h1 className="text-lg font-medium">Clipply is locked</h1>
      {children}
    </div>,
    document.body,
  );
}
