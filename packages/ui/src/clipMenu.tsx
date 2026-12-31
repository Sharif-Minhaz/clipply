import { useCallback, useState, type ReactNode } from 'react';
import { Link, Pencil, QrCode, TextQuote, Timer, TimerOff } from 'lucide-react';
import type { ClipFlags, ClipView } from '@clipply/sync-engine';
import { isFavorite, TEXT_KINDS } from '@clipply/sync-engine/flags';

import { useClipply } from './client';
import { MenuSheet, Sheet, type SheetItem } from './menuSheet';
import { ClipQr } from './qrCode';
import { RenameForm } from './rename';
import { SecretLink } from './shareLink';

const MINUTE = 60_000;
const EXPIRY: ReadonlyArray<[label: string, ms: number]> = [
  ['10 minutes', 10 * MINUTE], ['1 hour', 60 * MINUTE], ['1 day', 1440 * MINUTE], ['1 week', 7 * 1440 * MINUTE],
];

/**
 * A clip's less common actions: name it, keep it as a snippet, let it delete itself. `extra` leads the menu.
 * `onChanged` hears of a change as it is sent, for a view that shows a copy of the clip. Put `element` anywhere.
 */
export function useClipMenu({ id, meta, preview }: Pick<ClipView, 'id' | 'meta' | 'preview'>, extra: readonly SheetItem[] = [], onChanged?: (flags: ClipFlags) => void): { open: () => void; isOpen: boolean; element: ReactNode } {
  const client = useClipply();
  const [mode, setMode] = useState<'menu' | 'name' | 'expiry' | 'qr' | 'share' | null>(null);
  const close = useCallback(() => setMode(null), []);
  const set = (flags: ClipFlags): void => {
    onChanged?.(flags);
    void client.setFlags(id, flags);
  };
  const title = meta.title ?? (preview || 'Clip');
  const expires = meta.expiresAt !== undefined;

  const element =
    mode === 'menu' ? (
      <MenuSheet
        title={title}
        mono={!meta.title && TEXT_KINDS.has(meta.kind)}
        onClose={close}
        items={[
          ...extra,
          { label: meta.title ? 'Rename' : 'Name this clip', icon: Pencil, run: () => setMode('name') },
          ...(TEXT_KINDS.has(meta.kind)
            ? [{ label: meta.snippet ? 'Move back to history' : 'Save as snippet', icon: TextQuote, run: () => set({ snippet: !meta.snippet }) }]
            : []),
          // A favorite is there to stay, and every snippet is one.
          ...(isFavorite(meta) ? [] : [{ label: expires ? 'Change when it deletes itself' : 'Delete itself after…', icon: Timer, run: () => setMode('expiry') }]),
          ...(TEXT_KINDS.has(meta.kind)
            ? [
                { label: 'Show as QR code', icon: QrCode, run: () => setMode('qr') },
                { label: 'Share as secret link', icon: Link, run: () => setMode('share') },
              ]
            : []),
        ]}
      />
    ) : mode === 'expiry' ? (
      <MenuSheet
        title="Delete from all your devices after"
        onClose={close}
        items={[
          ...EXPIRY.map(([label, ms]) => ({ label, icon: Timer, run: () => set({ expiresAt: Date.now() + ms }) })),
          ...(expires ? [{ label: 'Keep it', icon: TimerOff, run: () => set({ expiresAt: null }) }] : []),
        ]}
      />
    ) : mode === 'qr' ? (
      <Sheet role="dialog" label="QR code" onClose={close}>
        <div className="space-y-3 p-2">
          <p className="truncate text-sm font-medium">{title}</p>
          <ClipQr id={id} kind={meta.kind} />
        </div>
      </Sheet>
    ) : mode === 'share' ? (
      <Sheet role="dialog" label="Secret link" onClose={close}>
        <div className="space-y-3 p-2">
          <p className="truncate text-sm font-medium">{title}</p>
          <SecretLink id={id} />
        </div>
      </Sheet>
    ) : mode === 'name' ? (
      <Sheet role="dialog" label="Name this clip" onClose={close}>
        <div className="space-y-2 p-2">
          <p className="text-sm font-medium">Name</p>
          <RenameForm
            optional
            label="Clip name"
            name={meta.title ?? ''}
            onCancel={close}
            onSave={(name) => {
              close();
              set({ title: name });
            }}
          />
          <p className="text-xs text-muted">Search finds a clip by its name too.</p>
        </div>
      </Sheet>
    ) : null;

  return { open: () => setMode('menu'), isOpen: mode !== null, element };
}
