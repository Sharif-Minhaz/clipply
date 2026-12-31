import { useSyncExternalStore } from 'react';

import { useClipply } from './client';

/** After a delete: brings the clips back while they are still waiting. `className` positions it above each shell's bars. */
export function UndoDelete({ className }: { className: string }) {
  const client = useClipply();
  const removal = useSyncExternalStore(client.subscribe, client.removal);
  if (!removal) return null;
  const { count, error } = removal;
  const clips = count === 1 ? 'Clip' : `${count} clips`;
  return (
    <div role={error ? 'alert' : 'status'} className={`flex max-w-[calc(100vw-2rem)] items-center gap-2 rounded-xl bg-frame py-1.5 pr-1.5 pl-4 text-sm text-frame-ink shadow-float ${className}`}>
      <span className="min-w-0">{error ? `${clips} not deleted. ${error}` : `${clips} moved to the trash`}</span>
      <button type="button" onClick={client.undoRemove} className="shrink-0 rounded-lg px-3 py-2 font-medium underline underline-offset-4 hover:bg-white/10">{error ? 'Close' : 'Undo'}</button>
    </div>
  );
}
