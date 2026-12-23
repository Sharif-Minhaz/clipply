import { useState } from 'react';
import { Pencil, X } from 'lucide-react';

import { buttonClass } from './settings';

/** A small icon button at the end of a row. */
export const rowButton = 'flex size-9 shrink-0 items-center justify-center rounded-lg text-muted transition-colors';

export function RenameButton({ name, onClick }: { name: string; onClick: () => void }) {
  return (
    <button type="button" aria-label={`Rename ${name}`} title="Rename" onClick={onClick} className={`${rowButton} hover:bg-surface hover:text-ink`}>
      <Pencil aria-hidden className="size-4" />
    </button>
  );
}

/** Takes the place of a name while it is edited. `optional`: saving it empty takes the name away. */
export function RenameForm({ label, name, onSave, onCancel, optional = false }: { label: string; name: string; onSave: (name: string) => void; onCancel: () => void; optional?: boolean }) {
  const [value, setValue] = useState(name);
  const next = value.trim();
  return (
    <form
      className="flex gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (next === name) onCancel();
        else if (next || optional) onSave(next);
      }}
    >
      <input aria-label={label} autoFocus maxLength={64} value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && onCancel()} className="min-w-0 flex-1 rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm" />
      <button type="submit" disabled={!next && !optional} className={buttonClass.primary}>Save</button>
      <button type="button" aria-label="Cancel" title="Cancel" onClick={onCancel} className={`${rowButton} hover:bg-surface hover:text-ink`}><X aria-hidden className="size-4" /></button>
    </form>
  );
}
