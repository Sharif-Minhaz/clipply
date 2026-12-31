import { useEffect, useRef, useState, type ComponentType } from 'react';
import { FilePlus, ImagePlus, Mic, NotebookPen, Plus, X, type LucideProps } from 'lucide-react';
import { MAX_FILE_BYTES } from '@clipply/shared-schemas';
import type { ManualInput } from '@clipply/sync-engine';

import { useClipply } from './client';
import { formatBytes } from './time';
import { VoiceRecorder } from './voice';

type PickKind = 'image' | 'file';

export interface AddAction {
  icon: ComponentType<LucideProps>;
  label: string;
  onClick: () => void;
}

const errorText = (e: unknown): string => (e instanceof Error ? e.message.replace(/^\w+Error: /, '') : String(e));

/**
 * The Add button (a floating + with `dial`): add a note, an image, a file or a voice recording by hand. Added items are encrypted and synced like
 * copied ones; files and images up to MAX_FILE_BYTES (large ones in chunks) reach the other devices.
 * `className` positions the wrapper. `snippet`: it only writes snippets (the Snippets list).
 * `dial` shows the choices as a Material-style speed dial (phones); `actions` adds choices nearest the button.
 */
export function AddClip({ className = '', dial = false, actions = [], snippet = false }: { className?: string; dial?: boolean; actions?: AddAction[]; snippet?: boolean }) {
  const client = useClipply();
  const [menu, setMenu] = useState(false);
  // null = closed; otherwise the composer is open with this starting text (kept for a retry after a failed add).
  const [writing, setWriting] = useState<Written | null>(null);
  const [recording, setRecording] = useState(false);
  const [toast, setToast] = useState<{ text: string; error: boolean } | null>(null);
  const inputs = { image: useRef<HTMLInputElement>(null), file: useRef<HTMLInputElement>(null) };
  const toastTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const say = (text: string, error = false): void => {
    clearTimeout(toastTimer.current);
    setToast({ text, error });
    toastTimer.current = setTimeout(() => setToast(null), error ? 5000 : 2500);
  };
  useEffect(() => () => clearTimeout(toastTimer.current), []);

  useEffect(() => {
    if (!menu) return;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') setMenu(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [menu]);

  /**
   * Resolves true when added; errors are shown in the toast. The item is already in the list while
   * this runs (the optimistic layer) and is taken out again if it fails.
   */
  const add = async (input: ManualInput): Promise<boolean> => {
    try {
      const { duplicate } = await client.add(input);
      say(duplicate ? 'Already in history, moved to the top.' : 'Added.');
      return true;
    } catch (e) {
      say(`Could not add: ${errorText(e)}`, true);
      return false;
    }
  };

  const onPicked = async (kind: PickKind, list: FileList | null): Promise<void> => {
    const file = list?.[0];
    if (!file) return;
    if (file.size === 0) return say('That file is empty.', true);
    if (file.size > MAX_FILE_BYTES) return say(`Too large: ${formatBytes(file.size)}. The limit is ${formatBytes(MAX_FILE_BYTES)}.`, true);
    const mime = file.type || 'application/octet-stream';
    // Something that is not an image, picked from the image picker, is kept as a file.
    const type = kind === 'image' && mime.startsWith('image/') ? 'image' : 'file';
    await add({ type, name: file.name.slice(0, 255) || 'file', mime: mime.slice(0, 255), data: new Uint8Array(await file.arrayBuffer()) });
  };

  const choose = (what: 'text' | 'voice' | PickKind): void => {
    setMenu(false);
    if (what === 'text') setWriting({ text: '', title: '' });
    else if (what === 'voice') setRecording(true);
    else inputs[what].current?.click();
  };
  const items: AddAction[] = [
    { icon: NotebookPen, label: 'Text', onClick: () => choose('text') },
    { icon: ImagePlus, label: 'Image', onClick: () => choose('image') },
    { icon: FilePlus, label: 'File', onClick: () => choose('file') },
    { icon: Mic, label: 'Voice', onClick: () => choose('voice') },
    ...actions.map((a) => ({ ...a, onClick: () => (setMenu(false), a.onClick()) })),
  ];

  return (
    <>
      <div className={className}>
        <div className="relative">
          {menu && (
            <>
              <div aria-hidden className={`fixed inset-0 ${dial ? 'bg-black/40' : ''}`} onMouseDown={() => setMenu(false)} />
              {dial ? (
                <div role="menu" aria-label="Add to Clipply" className="absolute right-1 bottom-full mb-4 flex w-max origin-bottom-right animate-pop flex-col items-end gap-4">
                  {items.map((a) => <DialAction key={a.label} {...a} />)}
                </div>
              ) : (
                <div role="menu" aria-label="Add to Clipply" className="absolute top-full right-0 z-10 mt-2 w-44 origin-top-right animate-pop rounded-2xl bg-raised p-1 shadow-float ring-1 ring-line">
                  {items.map((a) => <MenuItem key={a.label} {...a} />)}
                </div>
              )}
            </>
          )}
          {toast && !menu && (
            <p role={toast.error ? 'alert' : 'status'} className={`${dial ? 'absolute right-0 bottom-full mb-3' : 'fixed right-6 bottom-6'} w-max max-w-[min(20rem,calc(100vw-2rem))] rounded-xl bg-frame px-4 py-2.5 text-sm shadow-float ${toast.error ? 'text-red-300' : 'text-frame-ink'}`}>
              {toast.text}
            </p>
          )}
          <button
            type="button"
            {...(snippet ? { 'aria-label': 'Add snippet', title: 'Add snippet' } : {
              'aria-haspopup': 'menu',
              'aria-expanded': menu,
              'aria-label': menu ? 'Close add menu' : actions.length ? 'Add to Clipply' : 'Add text, image or file',
              title: 'Add text, image or file',
            })}
            onClick={() => (snippet ? choose('text') : setMenu((m) => !m))}
            className={`relative flex items-center justify-center bg-brand text-white transition-colors hover:bg-brand-hover ${dial ? 'size-14 rounded-2xl shadow-float' : 'h-9 gap-1.5 rounded-lg pr-3.5 pl-2.5 text-sm font-medium'}`}
          >
            <Plus aria-hidden className={`${dial ? 'size-6' : 'size-4'} transition-transform ${menu ? 'rotate-45' : ''}`} />{!dial && 'Add'}
          </button>
        </div>
      </div>
      <input ref={inputs.image} type="file" accept="image/*" hidden onChange={(e) => void onPicked('image', e.target.files).finally(() => (e.target.value = ''))} />
      <input ref={inputs.file} type="file" hidden onChange={(e) => void onPicked('file', e.target.files).finally(() => (e.target.value = ''))} />
      {recording && <VoiceRecorder onAdd={add} onClose={() => setRecording(false)} />}
      {writing !== null && (
        <TextComposer
          initial={writing}
          snippet={snippet}
          error={toast?.error ? toast.text : null}
          onCancel={() => setWriting(null)}
          onSave={(written) => {
            setWriting(null);
            const { text, title } = written;
            void add({ type: 'text', text, ...(title ? { title } : {}), ...(snippet ? { snippet } : {}) }).then((ok) => !ok && setWriting(written));
          }}
        />
      )}
    </>
  );
}

function MenuItem({ icon: Icon, label, onClick }: AddAction) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className="relative z-10 flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-sm text-ink hover:bg-ink/6">
      <Icon aria-hidden strokeWidth={1.75} className="size-4 text-muted" />
      {label}
    </button>
  );
}

/**
 * Speed-dial choice: a small button with its label beside it (always shown: touch has no hover).
 */
function DialAction({ icon: Icon, label, onClick }: AddAction) {
  return (
    <button type="button" role="menuitem" onClick={onClick} className="flex items-center gap-3">
      <span className="rounded-md bg-frame px-2.5 py-1 text-sm font-medium whitespace-nowrap text-frame-ink shadow-card">{label}</span>
      <span aria-hidden className="flex size-12 items-center justify-center rounded-xl bg-raised text-ink shadow-float ring-1 ring-line">
        <Icon className="size-5" />
      </span>
    </button>
  );
}

interface Written {
  text: string;
  title: string;
}

function TextComposer({ initial, snippet, error, onCancel, onSave }: { initial: Written; snippet: boolean; error: string | null; onCancel: () => void; onSave: (written: Written) => void }) {
  const [text, setText] = useState(initial.text);
  const [title, setTitle] = useState(initial.title);
  const label = snippet ? 'Add snippet' : 'Add text';
  const save = (): void => onSave({ text, title: title.trim() });
  const ref = useRef<HTMLTextAreaElement>(null);
  const empty = text.trim() === '';

  useEffect(() => {
    ref.current?.focus();
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onCancel();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onCancel]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => e.target === e.currentTarget && onCancel()}>
      <div role="dialog" aria-modal="true" aria-label={label} className="flex max-h-full w-full max-w-2xl flex-col rounded-2xl border border-line bg-surface shadow-float">
        <header className="flex items-center border-b border-line px-4 py-3">
          <span className="font-medium text-ink">{label}</span>
          <button type="button" aria-label="Close" title="Close" onClick={onCancel} className="ml-auto rounded px-2 py-1 text-muted hover:text-ink">
            <X aria-hidden className="size-4" />
          </button>
        </header>
        {snippet && <input aria-label="Snippet name" placeholder="Name (optional), such as Home address" maxLength={64} value={title} onChange={(e) => setTitle(e.target.value)} className="border-b border-line bg-surface px-4 py-3 text-base font-medium text-ink placeholder:font-normal placeholder:text-muted focus:outline-none" />}
        <textarea
          ref={ref}
          aria-label="Text to add"
          placeholder={snippet ? 'Type or paste the text. A blank such as {name} is asked for each time you copy it.' : 'Type or paste a note, link or code…'}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && (e.ctrlKey || e.metaKey) && !empty) save();
          }}
          className="h-[40vh] min-h-32 resize-none bg-surface p-4 text-base text-ink placeholder:text-muted focus:outline-none"
        />
        <footer className="flex items-center justify-end gap-2 border-t border-line px-4 py-3">
          {error ? (
            <span role="alert" className="mr-auto text-sm text-danger">{error}</span>
          ) : (
            <span className="mr-auto hidden text-xs text-muted sm:inline">Ctrl+Enter to save</span>
          )}
          <button type="button" onClick={onCancel} className="rounded-lg px-4 py-2 text-sm text-muted hover:text-ink">Cancel</button>
          <button
            type="button"
            disabled={empty}
            onClick={save}
            className="rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white transition-colors hover:bg-brand-hover disabled:opacity-50"
          >
            Add
          </button>
        </footer>
      </div>
    </div>
  );
}
