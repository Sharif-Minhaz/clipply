import { useId, useState, type ReactNode } from 'react';
import type { ClipView } from '@clipply/sync-engine';

import { blanksIn, fillBlanks } from './blanks';
import { useClipply } from './client';
import { Sheet } from './menuSheet';
import { buttonClass } from './settings';

interface Filling {
  text: string;
  names: string[];
  /** null: cancelled. */
  finish: (values: ReadonlyMap<string, string> | null) => void;
}

/**
 * Copies a clip; a snippet with blanks (`Hi {name}`) asks for them first. `copy` resolves with whether something
 * was copied. Put `element` anywhere.
 */
export function useCopyClip({ id, meta }: Pick<ClipView, 'id' | 'meta'>): { copy: () => Promise<boolean>; isOpen: boolean; element: ReactNode } {
  const client = useClipply();
  const [filling, setFilling] = useState<Filling | null>(null);

  const copy = async (): Promise<boolean> => {
    if (meta.snippet && (meta.kind === 'text' || meta.kind === 'url')) {
      const text = new TextDecoder().decode(await client.readBody(id));
      const names = blanksIn(text);
      if (names.length > 0) {
        const values = await new Promise<ReadonlyMap<string, string> | null>((finish) => setFilling({ text, names, finish }));
        setFilling(null);
        if (values) await client.copyText(fillBlanks(text, values));
        return values !== null;
      }
    }
    await client.copy(id);
    return true;
  };

  return { copy, isOpen: filling !== null, element: filling && <BlanksForm {...filling} /> };
}

function BlanksForm({ text, names, finish }: Filling) {
  const [values, setValues] = useState<ReadonlyMap<string, string>>(new Map());
  const id = useId();
  return (
    <Sheet role="dialog" label="Fill in the blanks" onClose={() => finish(null)}>
      <form
        className="space-y-3 p-2"
        onSubmit={(e) => {
          e.preventDefault();
          finish(values);
        }}
      >
        <p className="line-clamp-4 text-sm break-words whitespace-pre-wrap text-muted">{fillBlanks(text, values)}</p>
        {names.map((name, i) => (
          <div key={name} className="space-y-1">
            <label htmlFor={`${id}${i}`} className="block text-sm font-medium">{name}</label>
            <input
              id={`${id}${i}`}
              autoFocus={i === 0}
              autoComplete="off"
              value={values.get(name) ?? ''}
              onChange={(e) => setValues(new Map(values).set(name, e.target.value))}
              className="w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm max-sm:text-base"
            />
          </div>
        ))}
        <div className="flex justify-end gap-2">
          <button type="button" onClick={() => finish(null)} className={buttonClass.plain}>Cancel</button>
          <button type="submit" className={buttonClass.primary}>Copy</button>
        </div>
      </form>
    </Sheet>
  );
}
