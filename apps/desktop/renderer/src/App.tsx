import { useCallback, useEffect, useRef, useState } from 'react';
import logo from './logo.png';
import { Clipboard, Images, Laptop, Pause, Play, Settings as SettingsIcon, Star, TextQuote, Trash } from 'lucide-react';
import { AddClip, AppVersion, ClipList, FirstRunServerPrompt, ItemViewer, JoinRequestBanner, MEDIA_KINDS, Page, PendingApprovalsBadge, RepoLink, ScrollToTop, SearchStrip, SyncButton, TEXT_KINDS, TrashPanel, UndoDelete, UpdateNotice, useDeviceNames, usePendingApprovals } from '@clipply/ui';
import type { ClipKind } from '@clipply/shared-schemas';
import type { ClipView, ListFilter } from '@clipply/sync-engine';

import type { DesktopStatus } from '../../electron/shared/api';
import { DevicesScreen } from './DevicesScreen';
import { PasscodeLock } from './Passcode';
import { SettingsScreen } from './SettingsScreen';
import { VaultProblem } from './VaultProblem';

type Tab = 'clipboard' | 'favorites' | 'snippets' | 'media' | 'trash' | 'devices' | 'settings';

const NAV: Array<{ tab: Tab; label: string; icon: typeof Clipboard }> = [
  { tab: 'clipboard', label: 'Clipboard', icon: Clipboard },
  { tab: 'favorites', label: 'Favorites', icon: Star },
  { tab: 'snippets', label: 'Snippets', icon: TextQuote },
  { tab: 'media', label: 'Media', icon: Images },
  { tab: 'trash', label: 'Trash', icon: Trash },
  { tab: 'devices', label: 'Devices', icon: Laptop },
  { tab: 'settings', label: 'Settings', icon: SettingsIcon },
];

export function useStatus(): [DesktopStatus | null, () => void] {
  const [status, setStatus] = useState<DesktopStatus | null>(null);
  const refresh = useCallback(() => void window.clipply.getStatus().then(setStatus), []);
  useEffect(() => {
    refresh();
    const offStatus = window.clipply.onStatus(refresh);
    const offChanged = window.clipply.onChanged(refresh);
    return () => {
      offStatus();
      offChanged();
    };
  }, [refresh]);
  return [status, refresh];
}

/** Nothing of the app is mounted before it is known not to be locked. */
export function App() {
  const [status, refresh] = useStatus();
  if (!status) return <div className="h-screen bg-surface" />;
  if (status.lock === 'locked') return <PasscodeLock />;
  return <Shell status={status} refresh={refresh} />;
}

function Shell({ status, refresh }: { status: DesktopStatus; refresh: () => void }) {
  const [tab, setTab] = useState<Tab>('clipboard');
  const pendingApprovals = usePendingApprovals(window.clipply.account);
  const mainRef = useRef<HTMLElement>(null);

  if (status.vault !== 'ready') return <VaultProblem status={status} />;

  return (
    <div className="flex h-screen bg-surface text-ink">
      <nav aria-label="Main" className="flex w-60 shrink-0 flex-col gap-0.5 overflow-y-auto border-r border-line bg-surface px-3 py-4">
        <div className="mb-5 flex items-center gap-2.5 pl-1.5">
          <img src={logo} alt="" className="size-7 rounded-md" />
          <span className="text-base font-semibold">Clipply</span>
          <AppVersion client={window.clipply.updates} className="text-xs text-muted tabular-nums" />
          <RepoLink className="ml-auto text-muted hover:bg-ink/6 hover:text-ink" />
        </div>
        {NAV.map(({ tab: t, label, icon: Icon }) => (
          <button
            key={t}
            type="button"
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => setTab(t)}
            className={`flex h-9 shrink-0 items-center gap-2.5 rounded-lg px-2.5 text-sm transition-colors ${
              tab === t ? 'bg-raised font-medium text-ink ring-1 ring-line'
              // A device waiting for approval: the tab stands out until someone looks.
              : t === 'devices' && pendingApprovals > 0 ? 'bg-accent/10 font-medium text-ink'
              : 'text-muted hover:bg-ink/5 hover:text-ink'
            }`}
          >
            <Icon aria-hidden strokeWidth={1.75} className="size-4" />
            {label}
            {t === 'clipboard' && <span className="ml-auto text-xs font-normal text-muted tabular-nums">{status.items}</span>}
            {t === 'devices' && <PendingApprovalsBadge count={pendingApprovals} className="ml-auto" />}
          </button>
        ))}
        <div className="mt-auto space-y-1">
          <button
            type="button"
            onClick={() => void window.clipply.updateSettings({ monitoring: !status.monitoring }).then(refresh)}
            title={status.monitoring ? 'Pause watching the clipboard' : 'Resume watching the clipboard'}
            className="flex w-full items-center gap-2.5 rounded-lg px-2.5 py-2 text-left text-xs text-muted transition-colors hover:bg-ink/5"
          >
            <span aria-hidden className={`mx-1 size-2 shrink-0 rounded-full ${status.monitoring ? 'bg-accent' : 'bg-muted/50'}`} />
            <span className="min-w-0 flex-1">
              <span className="block text-ink">{status.monitoring ? 'Watching the clipboard' : 'Paused'}</span>
              <span className="block tabular-nums">{status.activity.reduce((a, b) => a + b, 0)} in the last 24 hours</span>
            </span>
            {status.monitoring ? <Pause aria-hidden strokeWidth={1.75} className="size-4" /> : <Play aria-hidden strokeWidth={1.75} className="size-4" />}
          </button>
        </div>
      </nav>
      <div className="relative isolate min-w-0 flex-1">
      <main ref={mainRef} className="h-full overflow-y-auto">
        <div className="px-6 pt-4 empty:hidden"><UpdateNotice client={window.clipply.updates} /></div>
        {tab !== 'devices' && (
          <div className="px-6 pt-4 empty:hidden"><JoinRequestBanner account={window.clipply.account} onReview={() => setTab('devices')} /></div>
        )}
        {tab === 'clipboard' && <HistoryScreen censor={status.censorScreenshots} base={{ snippet: false }} add empty="Nothing copied yet. Copy something anywhere and it lands here." />}
        {tab === 'favorites' && <HistoryScreen censor={status.censorScreenshots} base={{ favorite: true, snippet: false }} empty="Star a clip to keep it here for quick access." />}
        {tab === 'snippets' && <HistoryScreen key="snippets" censor={false} base={{ snippet: true }} add empty="Save text you use often, such as an address or a reply. Add one here, or choose Save as snippet in the menu of any text clip." />}
        {tab === 'media' && <HistoryScreen censor={status.censorScreenshots} base={{ kinds: MEDIA_KINDS }} grid empty="No images or files yet. Copy an image or add a file and it shows up here." />}
        {tab === 'trash' && <Page title="Trash"><TrashPanel censor={status.censorScreenshots} /></Page>}
        {tab === 'devices' && <DevicesScreen />}
        {tab === 'settings' && <SettingsScreen status={status} onChanged={refresh} />}
      </main>
      {/* Bottom centre, level with the + button in the corner. */}
      <ScrollToTop target={mainRef} className="absolute bottom-9.5 left-1/2 z-10 -translate-x-1/2" />
      <UndoDelete className="absolute bottom-6 left-1/2 z-10 -translate-x-1/2" />
      <FirstRunServerPrompt account={window.clipply.account} />
      </div>
    </div>
  );
}

/** `add`: with the Add button. */
function HistoryScreen({ base, empty, grid, censor, add }: { base: ListFilter; empty: string; grid?: boolean; censor: boolean; add?: boolean }) {
  const [query, setQuery] = useState('');
  const [kinds, setKinds] = useState<ClipKind[]>([]);
  const [open, setOpen] = useState<{ item: ClipView; action: 'scan' | undefined } | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const deviceNames = useDeviceNames(window.clipply.account);

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === '/' && document.activeElement?.tagName !== 'INPUT' && document.activeElement?.tagName !== 'TEXTAREA') {
        e.preventDefault();
        searchRef.current?.focus();
      }
      // Ctrl+F from anywhere except an open viewer (its editor keeps the keys).
      if (e.key.toLowerCase() === 'f' && (e.ctrlKey || e.metaKey) && !e.altKey && !document.querySelector('[role="dialog"]')) {
        e.preventDefault();
        searchRef.current?.select();
      }
      // Type to search, Enter copies the best match and hides the window (the clip's button sees a keyboard click).
      if (e.key === 'Enter' && document.activeElement === searchRef.current) {
        e.preventDefault();
        document.querySelector<HTMLElement>('[data-clip-primary]')?.click();
      }
    };
    // Opened with the global shortcut: ready to type at once, unless something else already has focus.
    const onFocus = (): void => {
      if (document.activeElement === document.body) searchRef.current?.select();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('focus', onFocus);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const filter: ListFilter = { ...base, ...(query ? { query } : {}), ...(kinds.length ? { kinds } : {}) };
  return (
    <div className="pb-8">
      <SearchStrip query={query} onQuery={setQuery} kinds={kinds} onKinds={setKinds} inputRef={searchRef} searchShortcut="Ctrl F" action={<><SyncButton account={window.clipply.account} />{add && <AddClip className="shrink-0" snippet={!!base.snippet} />}</>} {...(base.snippet ? { kindOptions: [...TEXT_KINDS] } : base.kinds ? { kindOptions: base.kinds } : {})} />
      <div className="mx-auto max-w-[calc(56rem+3rem)] px-4 pt-2 sm:px-6">
        <ClipList filter={filter} onOpen={(item, action) => setOpen({ item, action })} emptyText={empty} deviceNames={deviceNames} layout={grid ? 'grid' : 'list'} censor={censor} onPick={() => void window.clipply.hideWindow()} />
      </div>
      {open && <ItemViewer item={open.item} deviceName={deviceNames[open.item.meta.originDeviceId]} action={open.action} onClose={() => setOpen(null)} onPick={() => void window.clipply.hideWindow()} />}
    </div>
  );
}
