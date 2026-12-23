import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SplashScreen } from '@capacitor/splash-screen';
import { ClipboardPaste, Clipboard, Images, Laptop, Settings as SettingsIcon, Star } from 'lucide-react';
import { AddClip, ClipList, ClipplyProvider, DevicesPanel, FirstRunServerPrompt, friendlyError, ItemViewer, JoinRequestBanner, MEDIA_KINDS, Page, PendingApprovalsBadge, RepoLink, ScrollToTop, SearchStrip, Segmented, SyncButton, TEXT_KINDS, UndoDelete, UpdateNotice, useDeviceNames, usePendingApprovals } from '@clipply/ui';
import type { ClipKind } from '@clipply/shared-schemas';
import type { ClipView, ListFilter } from '@clipply/sync-engine';

import { LockGate } from './LockGate';
import logo from './logo.png';
import { log } from './services/log';
import { boot, type Runtime } from './services/runtime';
import { SettingsScreen } from './screens/SettingsScreen';

type Tab = 'clipboard' | 'favorites' | 'media' | 'devices' | 'settings';
const TABS: Array<{ tab: Tab; label: string; icon: typeof Clipboard }> = [
  { tab: 'clipboard', label: 'Clipboard', icon: Clipboard },
  { tab: 'favorites', label: 'Saved', icon: Star },
  { tab: 'media', label: 'Media', icon: Images },
  { tab: 'devices', label: 'Devices', icon: Laptop },
  { tab: 'settings', label: 'Settings', icon: SettingsIcon },
];

export function App() {
  const [rt, setRt] = useState<Runtime | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    boot().then(setRt, (e: unknown) => {
      log.error('startup failed', { error: e });
      setError(e instanceof Error ? e.message : String(e));
    });
  }, []);
  // The launch splash covers startup until there is something to show.
  useEffect(() => {
    if (rt || error) void SplashScreen.hide();
  }, [rt, error]);

  if (error) return <Centered><p role="alert" className="text-sm text-danger">Clipply could not start: {error}</p></Centered>;
  if (!rt) return <Centered><div aria-busy="true" className="size-8 animate-pulse rounded-full bg-raised" /></Centered>;
  return (
    <ClipplyProvider client={rt.client}>
      <LockGate lock={rt.lock}><Shell rt={rt} /></LockGate>
    </ClipplyProvider>
  );
}

function Centered({ children }: { children: ReactNode }) {
  return <div className="flex h-dvh items-center justify-center bg-surface p-6 text-ink">{children}</div>;
}

function Shell({ rt }: { rt: Runtime }) {
  const [tab, setTab] = useState<Tab>('clipboard');
  const pendingApprovals = usePendingApprovals(rt.account);
  const mainRef = useRef<HTMLElement>(null);
  return (
    <div className="relative isolate h-dvh bg-surface pt-[env(safe-area-inset-top)] text-ink">
      {/* The list runs under the floating bar; the padding keeps its end reachable. */}
      <main ref={mainRef} className="h-full overflow-y-auto pb-(--tabbar)">
        {tab !== 'devices' && (
          <div className="px-4 pt-4 empty:hidden"><JoinRequestBanner account={rt.account} onReview={() => setTab('devices')} /></div>
        )}
        {tab === 'clipboard' && <History rt={rt} tab={0} base={{ snippet: false }} home empty="Nothing saved yet. Tap + then Save clipboard to save what you copied, share text or files to Clipply, or use the Clipply tile in Quick Settings." />}
        {tab === 'favorites' && <Saved rt={rt} />}
        {tab === 'media' && <History rt={rt} tab={2} base={{ kinds: MEDIA_KINDS }} grid empty="No images or files yet. Share an image or file to Clipply, or take a screenshot." />}
        {tab === 'devices' && <Page title="Devices"><DevicesPanel account={rt.account} /></Page>}
        {tab === 'settings' && <SettingsScreen rt={rt} />}
      </main>
      {/* Bottom centre above the tab bar, level with the + button; under the + menu's dimmed backdrop (z-20). */}
      <ScrollToTop target={mainRef} className="absolute bottom-[calc(var(--tabbar)+1.25rem)] left-1/2 z-10 -translate-x-1/2" />
      <UndoDelete className="absolute bottom-[calc(var(--tabbar)+5rem)] left-1/2 z-10 -translate-x-1/2 whitespace-nowrap" />
      <FirstRunServerPrompt account={rt.account} />
      <nav aria-label="Main" className="absolute inset-x-0 bottom-0 z-10 grid grid-cols-5 border-t border-line bg-raised px-1 pb-[env(safe-area-inset-bottom)] text-muted">
        {TABS.map(({ tab: t, label, icon: Icon }) => (
          <button
            key={t}
            type="button"
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => setTab(t)}
            className={`flex h-15 flex-col items-center justify-center gap-1 text-[0.75rem] ${tab === t || (t === 'devices' && pendingApprovals > 0) ? 'font-medium text-accent' : ''}`}
          >
            <span className={`relative flex items-center justify-center`}>
              <Icon aria-hidden strokeWidth={tab === t ? 2 : 1.75} className="size-5.5" />
              {t === 'devices' && <PendingApprovalsBadge count={pendingApprovals} className="absolute -top-2 left-3" />}
            </span>
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}

/** Favorites and snippets share a tab: a sixth would leave no room for the labels. */
function Saved({ rt }: { rt: Runtime }) {
  const [show, setShow] = useState<'favorites' | 'snippets'>('favorites');
  const top = <Segmented label="Saved clips" value={show} onChange={setShow} options={[{ value: 'favorites', label: 'Favorites' }, { value: 'snippets', label: 'Snippets' }]} />;
  return show === 'favorites'
    ? <History key="favorites" rt={rt} tab={1} top={top} base={{ favorite: true, snippet: false }} empty="Star a clip to keep it here for quick access." />
    : <History key="snippets" rt={rt} tab={1} top={top} base={{ snippet: true }} empty="Save text you use often, such as an address or a reply. Tap + to add one, or choose Save as snippet in the menu of any text clip." />;
}

/** `home`: the main list, with update notices and every way to add. `top` sits above the list. */
function History({ rt, tab, base, empty, grid, home, top }: { rt: Runtime; tab: number; base: ListFilter; empty: string; grid?: boolean; home?: boolean; top?: ReactNode }) {
  const [query, setQuery] = useState('');
  const [kinds, setKinds] = useState<ClipKind[]>([]);
  const [open, setOpen] = useState<{ item: ClipView; action: 'scan' | undefined } | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const deviceNames = useDeviceNames(rt.account);
  const filter: ListFilter = { ...base, ...(query ? { query } : {}), ...(kinds.length ? { kinds } : {}) };

  const saveClipboard = (): void => {
    rt.captureNow().then(setToast, (e: unknown) => setToast(friendlyError(e)));
    setTimeout(() => setToast(null), 2500);
  };

  return (
    <>
    {/* The floating button and toast stay outside the spaced list: space-y gives every child but the last a bottom margin, which moved the button when the toast appeared. */}
    <SearchStrip
      hero
      heading={
        <div className="flex w-full items-center gap-2.5">
          <img src={logo} alt="" className="size-7 rounded-md" />
          <h1 className="text-lg font-semibold">{TABS[tab]!.label}</h1>
          <RepoLink className="-mr-1 ml-auto text-muted hover:bg-ink/6 hover:text-ink" />
        </div>
      }
      query={query} onQuery={setQuery} kinds={kinds} onKinds={setKinds} action={<SyncButton account={rt.account} />}
      {...(base.snippet ? { kindOptions: [...TEXT_KINDS] } : base.kinds ? { kindOptions: base.kinds } : {})}
    />
    <div className="space-y-2 px-4 pt-2 pb-20">
      {top}
      {home && <UpdateNotice client={rt.updates} />}
      <ClipList filter={filter} onOpen={(item, action) => setOpen({ item, action })} emptyText={empty} deviceNames={deviceNames} layout={grid ? 'grid' : 'list'} pageSize={50} censor={rt.settings().censorScreenshots} />
    </div>
      {open && <ItemViewer item={open.item} deviceName={deviceNames[open.item.meta.originDeviceId]} action={open.action} onClose={() => setOpen(null)} />}
      {(home || base.snippet) && (
        <AddClip
          dial
          snippet={!!base.snippet}
          className="fixed right-4 bottom-[calc(var(--tabbar)+0.875rem)] z-20"
          actions={home ? [{ icon: ClipboardPaste, label: 'Save clipboard', onClick: saveClipboard }] : []}
        />
      )}
      {toast && <p role="status" className="fixed inset-x-4 bottom-[calc(var(--tabbar)+5rem)] rounded-xl bg-frame px-4 py-3 text-center text-sm text-frame-ink shadow-float">{toast}</p>}
    </>
  );
}
