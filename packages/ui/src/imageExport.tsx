import { useState } from 'react';
import { Download, SlidersHorizontal } from 'lucide-react';

import { useClipply } from './client';
import { ActionSelect } from './components';
import { useStoredChoice } from './hooks';
import { encodeSized, IMAGE_FORMATS, type ExportSize, type ImageType } from './imageTools';
import { formatBytes } from './time';
import { friendlyError } from './errors';

/** Binary sizes, as formatBytes shows them, so "Under 1 MB" never reads as 1.0 MB+. */
const SIZES: ReadonlyArray<{ value: string; label: string; size: ExportSize }> = [
  { value: 'high', label: 'High quality', size: { quality: 0.92 } },
  { value: 'medium', label: 'Medium quality', size: { quality: 0.8 } },
  { value: 'low', label: 'Low quality', size: { quality: 0.6 } },
  { value: '1mb', label: 'Under 1 MB', size: { maxBytes: 1024 * 1024 } },
  { value: '500kb', label: 'Under 500 KB', size: { maxBytes: 500 * 1024 } },
];

/**
 * "Export…": copy or save the image as PNG, JPG or WebP, at the quality (JPG, WebP) or size limit (any
 * format) picked beside it. `source` makes the pixels when picked (the original decoded, or the edited
 * image). Copy offers only the types this platform's clipboard pastes.
 */
export function ImageExport({ source }: { source: () => Promise<HTMLCanvasElement> }) {
  const client = useClipply();
  const [sizeChoice, setSizeChoice] = useStoredChoice('clipply.exportSize', SIZES.map((s) => s.value), 'high');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<{ text: string; error?: boolean } | null>(null);
  const formats = (mimes: readonly ImageType[]) => IMAGE_FORMATS.filter((f) => mimes.includes(f.mime));

  const run = async (value: string): Promise<void> => {
    const [action, mime] = value.split(':') as ['copy' | 'save', ImageType];
    const format = IMAGE_FORMATS.find((f) => f.mime === mime);
    const size = SIZES.find((s) => s.value === sizeChoice)!.size;
    if (!format) return;
    setBusy(true);
    setNote(null);
    try {
      const data = await encodeSized(await source(), mime, size);
      if (action === 'copy') await client.copyImage(data, mime);
      else if (!(await client.saveBytes(`image.${format.ext}`, data))) return;
      setNote({ text: `${action === 'copy' ? 'Copied' : 'Saved'} as ${format.label} · ${formatBytes(data.length)}` });
      setTimeout(() => setNote(null), 2500);
    } catch (e) {
      setNote({ text: friendlyError(e), error: true });
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <ActionSelect
        icon={Download}
        label="Export image"
        placeholder={busy ? 'Working…' : 'Export…'}
        disabled={busy}
        groups={[
          { label: 'Copy as', options: formats(client.copyImageTypes).map((f) => ({ value: `copy:${f.mime}`, label: `Copy as ${f.label}` })) },
          { label: 'Save as', options: IMAGE_FORMATS.map((f) => ({ value: `save:${f.mime}`, label: `Save as ${f.label}…` })) },
        ]}
        onPick={(v) => void run(v)}
      />
      <ActionSelect icon={SlidersHorizontal} label="Export quality" value={sizeChoice} disabled={busy} groups={[{ options: SIZES }]} onPick={setSizeChoice} />
      {note && <span role={note.error ? 'alert' : 'status'} className={`min-w-0 break-words ${note.error ? 'text-danger' : 'font-semibold text-accent'}`}>{note.text}</span>}
    </>
  );
}
