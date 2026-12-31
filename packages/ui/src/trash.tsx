import { useEffect, useState } from 'react';
import { Trash } from 'lucide-react';
import type { ClipView } from '@clipply/sync-engine';
import { deletesAt, TRASH_MS } from '@clipply/sync-engine/flags';

import { useClipply } from './client';
import { CensorOverlay, KIND_ICON, KIND_LABEL, Pager, useCensor } from './components';
import { friendlyError } from './errors';
import { FullDialog } from './fullDialog';
import { busyClick, useBusy, useClipList, useThumbUrl } from './hooks';
import { buttonClass, SettingRow } from './settings';
import { useStorageStats } from './storage';
import { formatBytes, formatDeletesIn } from './time';

const PAGE = 50;
const DAYS = TRASH_MS / 86_400_000;
const HINT = `Deleted clips stay here for ${DAYS} days, on all your devices.`;
const count = (n: number): string => `${n} clip${n === 1 ? '' : 's'}`;

/** What was deleted in the last days: restore it, or delete it for good. `censor`: the "Censor screenshots" setting. */
export function TrashPanel({ censor = false }: { censor?: boolean }) {
  const client = useClipply();
  const [page, setPage] = useState(0);
  const { items, total, error: loadError } = useClipList({ trashed: true, offset: page * PAGE, limit: PAGE });
  const { busy, act } = useBusy();
  const [error, setError] = useState<string | null>(null);

  // A clip deleted a moment ago still waits for its undo; here it can be restored instead.
  useEffect(() => client.flushRemovals(), [client]);

  const run = (fn: () => Promise<unknown>) => act(async () => {
    setError(null);
    await fn().catch((e: unknown) => setError(friendlyError(e)));
  });
  const last = Math.max(0, Math.ceil(total / PAGE) - 1);
  if (items && page > last) setPage(last);

  if (loadError) return <p role="alert" className="text-sm text-danger">Could not load the trash: {loadError.message}</p>;
  if (!items) return <div aria-busy="true" className="h-20 animate-pulse rounded-2xl bg-raised" />;
  return (
    <div className="space-y-3 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
        <p className="min-w-0 flex-1 basis-40 px-1 text-xs text-muted">{HINT}</p>
        {total > 0 && (
          <button
            type="button"
            {...busyClick(busy, () => {
              if (window.confirm(`Delete ${count(total)} in the trash for good? They go from all your devices, and this cannot be undone.`)) void run(() => client.emptyTrash())();
            })}
            className={buttonClass.danger}
          >
            Empty trash
          </button>
        )}
      </div>
      {error && <p role="alert" className="px-1 text-danger">{error}</p>}
      {total === 0 ? (
        <div className="flex flex-col items-center gap-4 py-16 text-center">
          <span aria-hidden className="flex size-16 items-center justify-center rounded-2xl bg-raised text-accent shadow-card ring-1 ring-line/50"><Trash className="size-7" /></span>
          <p className="text-base text-muted">The trash is empty.</p>
        </div>
      ) : (
        <ul className="divide-y divide-line overflow-hidden rounded-2xl bg-raised ring-1 ring-line">
          {items.map((item) => (
            <TrashItem
              key={item.id}
              item={item}
              censor={censor}
              busy={busy}
              onRestore={run(() => client.restore([item.id]))}
              onRemove={() => {
                if (window.confirm('Delete this clip for good? It goes from all your devices, and this cannot be undone.')) void run(() => client.removeForGood([item.id]))();
              }}
            />
          ))}
        </ul>
      )}
      <Pager page={page} pageSize={PAGE} total={total} onPage={setPage} />
    </div>
  );
}

function TrashItem({ item, censor, busy, onRestore, onRemove }: { item: ClipView; censor: boolean; busy: boolean; onRestore: () => void; onRemove: () => void }) {
  const { meta } = item;
  const thumb = useThumbUrl(item.id, item.hasThumb);
  const { blurred, eye } = useCensor(censor && !!thumb);
  const KindIcon = KIND_ICON[meta.kind];
  const ends = deletesAt(meta);
  return (
    <li className="space-y-2 px-4 py-3">
      <div className="flex gap-3">
        {thumb ? (
          <span className="relative block size-16 shrink-0 overflow-hidden rounded-lg ring-1 ring-line">
            <img src={thumb} alt="" className="size-full object-cover" />
            {blurred && <CensorOverlay />}
          </span>
        ) : (
          <KindIcon aria-hidden strokeWidth={1.75} className="mt-0.5 size-4 shrink-0 text-muted" />
        )}
        <div className="min-w-0 flex-1">
          {meta.title && <p className="truncate font-medium text-ink">{meta.title}</p>}
          {item.preview && <p dir="auto" className={`line-clamp-3 break-words whitespace-pre-wrap text-ink ${meta.kind === 'code' ? 'font-mono text-xs leading-5' : ''}`}>{item.preview}</p>}
          <p className="mt-1 text-xs text-muted tabular-nums">
            {KIND_LABEL[meta.kind]} · {formatBytes(meta.size)}{ends !== undefined && ` · ${formatDeletesIn(ends, Date.now())}`}
          </p>
        </div>
      </div>
      <div className="flex flex-wrap items-center justify-end gap-2">
        {eye}
        <button type="button" {...busyClick(busy, onRemove)} className={buttonClass.danger}>Delete for good</button>
        <button type="button" {...busyClick(busy, onRestore)} className={buttonClass.plain}>Restore</button>
      </div>
    </li>
  );
}

/** The way into the trash from Settings, for the phone: its tab bar has no room for one more. */
export function TrashRow({ censor }: { censor: boolean }) {
  const stats = useStorageStats();
  const [open, setOpen] = useState(false);
  return (
    <>
      <SettingRow label="Trash" hint={stats && stats.trash.count > 0 ? `${count(stats.trash.count)}, ${formatBytes(stats.trash.bytes)}` : HINT}>
        <button type="button" onClick={() => setOpen(true)} className={buttonClass.plain}>Open trash</button>
      </SettingRow>
      {open && (
        <FullDialog label="Trash" title="Trash" onClose={() => setOpen(false)}>
          <div className="min-h-0 flex-1 overflow-auto p-4"><TrashPanel censor={censor} /></div>
        </FullDialog>
      )}
    </>
  );
}
