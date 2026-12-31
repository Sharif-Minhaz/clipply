import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

/** A dialog for a long list: the whole screen on phones, a large sheet on the desktop. Escape or a click beside it closes it. */
export function FullDialog({ label, title, onClose, children }: { label: string; title: ReactNode; onClose: () => void; children: ReactNode }) {
  const closeRef = useRef<HTMLButtonElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;

  useEffect(() => {
    closeRef.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') latest.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  return (
    <div className="fixed inset-0 z-50 flex bg-black/70 sm:items-center sm:justify-center sm:p-6" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label={label} className="flex h-full w-full flex-col bg-surface pt-[env(safe-area-inset-top)] pb-[env(safe-area-inset-bottom)] sm:h-[min(85vh,52rem)] sm:max-w-3xl sm:overflow-hidden sm:rounded-2xl sm:pt-0 sm:pb-0 sm:shadow-float sm:ring-1 sm:ring-line">
        <header className="flex items-center gap-2 border-b border-line py-2 pr-3 pl-1">
          <button ref={closeRef} type="button" aria-label="Close" onClick={onClose} className="flex size-11 shrink-0 items-center justify-center rounded-lg text-muted hover:bg-ink/6 hover:text-ink"><X aria-hidden className="size-5" /></button>
          <p className="min-w-0 flex-1 truncate text-base font-medium text-ink">{title}</p>
        </header>
        {children}
      </div>
    </div>
  );
}
