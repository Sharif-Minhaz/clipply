import { useEffect, type ComponentType } from 'react';
import { createPortal } from 'react-dom';
import type { LucideProps } from 'lucide-react';

export interface SheetItem {
  label: string;
  icon: ComponentType<LucideProps>;
  run: () => void;
  /** The current choice (a tool in use). */
  active?: boolean | undefined;
  disabled?: boolean | undefined;
  /** Keyboard shortcut shown at the end of the row. */
  hint?: string | undefined;
}

/**
 * A short list of actions: a sheet from the bottom on phones, a small card on larger screens. Picking one
 * closes it first. On the page itself, not inside the caller, whose layout containment (a card) or
 * clipping would hold a fixed element.
 */
export function MenuSheet({ title, mono, items, onClose }: { title: string; mono?: boolean; items: readonly SheetItem[]; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 sm:items-center" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="menu" aria-label={title} className="max-h-[80vh] w-full animate-pop overflow-y-auto rounded-t-2xl bg-raised p-2 pb-[calc(env(safe-area-inset-bottom)+0.5rem)] text-ink shadow-float sm:w-80 sm:rounded-2xl sm:pb-2">
        <p className={`truncate px-3 py-2 text-xs text-muted ${mono ? 'font-mono' : 'font-semibold'}`} title={title}>{title}</p>
        {items.map(({ label, icon: Icon, run, active, disabled, hint }, i) => (
          <button
            key={label}
            type="button"
            role="menuitem"
            autoFocus={i === 0}
            disabled={disabled}
            {...(active ? { 'aria-current': true } : {})}
            onClick={() => {
              onClose();
              run();
            }}
            className={`flex w-full items-center gap-3 rounded-xl px-2 py-1.5 text-left hover:bg-surface focus-visible:bg-surface disabled:opacity-40 ${active ? 'font-semibold' : ''}`}
          >
            <span aria-hidden className={`flex size-9 shrink-0 items-center justify-center ${active ? 'pad-on' : 'pad'}`}><Icon className="size-4.5" /></span> {label}
            {hint && <kbd className="ml-auto hidden font-sans text-xs text-muted sm:inline">{hint}</kbd>}
          </button>
        ))}
      </div>
    </div>,
    document.body,
  );
}
