import { useEffect, useRef, useState, type ReactNode } from 'react';
import { SplashScreen } from '@capacitor/splash-screen';
import { ClipboardPaste, Clipboard, Images, Laptop, Settings as SettingsIcon, Star } from 'lucide-react';
import { AddClip, ClipList, ClipplyProvider, DevicesPanel, FirstRunServerPrompt, friendlyError, ItemViewer, JoinRequestBanner, MEDIA_KINDS, Page, PageBackdrop, PendingApprovalsBadge, RepoLink, ScrollToTop, SearchStrip, SyncButton, UpdateNotice, useDeviceNames, usePendingApprovals } from '@clipply/ui';
import type { ClipKind } from '@clipply/shared-schemas';
import type { ClipView, ListFilter } from '@clipply/sync-engine';

import logo from './logo.png';
import { log } from './services/log';
import { boot, type Runtime } from './services/runtime';
import { SettingsScreen } from './screens/SettingsScreen';

type Tab = 'clipboard' | 'favorites' | 'media' | 'devices' | 'settings';
const TABS: Array<{ tab: Tab; label: string; icon: typeof Clipboard; hint?: string }> = [
  { tab: 'clipboard', label: 'Clipboard', icon: Clipboard, hint: 'Your copied items' },
  { tab: 'favorites', label: 'Favorites', icon: Star, hint: 'Your starred clips' },
  { tab: 'media', label: 'Media', icon: Images, hint: 'Your images and files' },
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
      <Shell rt={rt} />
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
      <PageBackdrop />
      {/* The list runs under the floating bar; the padding keeps its end reachable. */}
      <main ref={mainRef} className="h-full overflow-y-auto pb-(--tabbar)">
        {tab !== 'devices' && (
          <div className="px-4 pt-4 empty:hidden"><JoinRequestBanner account={rt.account} onReview={() => setTab('devices')} /></div>
        )}
        {tab === 'clipboard' && <History rt={rt} tab={0} base={{}} empty="Nothing saved yet. Tap + then Save clipboard to save what you copied, share text or files to Clipply, or use the Clipply tile in Quick Settings." />}
        {tab === 'favorites' && <History rt={rt} tab={1} base={{ favorite: true }} empty="Star a clip to keep it here for quick access." />}
        {tab === 'media' && <History rt={rt} tab={2} base={{ kinds: MEDIA_KINDS }} grid empty="No images or files yet. Share an image or file to Clipply, or take a screenshot." />}
        {tab === 'devices' && <Page title="Devices"><DevicesPanel account={rt.account} /></Page>}
        {tab === 'settings' && <SettingsScreen rt={rt} />}
      </main>
      {/* Bottom centre above the tab bar, level with the + button; under the + menu's dimmed backdrop (z-20). */}
      <ScrollToTop target={mainRef} className="absolute bottom-[calc(var(--tabbar)+1.25rem)] left-1/2 z-10 -translate-x-1/2" />
      <FirstRunServerPrompt account={rt.account} />
      <div aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 z-10 h-[calc(var(--tabbar)+1rem)] bg-linear-to-t from-surface from-25% to-transparent" />
      <nav aria-label="Main" className="absolute inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+0.5rem)] z-10 grid grid-cols-5 rounded-3xl bg-raised p-1.5 text-muted shadow-float ring-1 ring-line/60">
        {TABS.map(({ tab: t, label, icon: Icon }) => (
          <button
            key={t}
            type="button"
            aria-current={tab === t ? 'page' : undefined}
            onClick={() => setTab(t)}
            className={`flex flex-col items-center gap-0.5 rounded-2xl py-1 text-xs ${tab === t || (t === 'devices' && pendingApprovals > 0) ? 'font-semibold text-accent' : ''}`}
          >
            <span className={`relative flex h-8 w-14 items-center justify-center transition ${tab === t ? 'pad-on' : ''}`}>
              <Icon aria-hidden className="size-6" />
              {t === 'devices' && <PendingApprovalsBadge count={pendingApprovals} className="absolute -top-1 right-1.5" />}
            </span>
            {label}
          </button>
        ))}
      </nav>
    </div>
  );
}

function History({ rt, tab, base, empty, grid }: { rt: Runtime; tab: number; base: ListFilter; empty: string; grid?: boolean }) {
  const { hint } = TABS[tab]!;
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
          <img src={logo} alt="" className="size-8 rounded-lg" />
          <div>
            <h1 className="text-lg leading-tight font-bold tracking-tight">Clipply</h1>
            <p className="text-xs leading-none text-white/80">{hint}</p>
          </div>
          <RepoLink className="ml-auto text-white/80 hover:bg-white/15 hover:text-white" />
        </div>
      }
      query={query} onQuery={setQuery} kinds={kinds} onKinds={setKinds} action={<SyncButton account={rt.account} />}
      {...(base.kinds ? { kindOptions: base.kinds } : {})}
    />
    <div className="space-y-2 px-3 pt-2 pb-20">
      {Object.keys(base).length === 0 && <UpdateNotice client={rt.updates} />}
      <ClipList filter={filter} onOpen={(item, action) => setOpen({ item, action })} emptyText={empty} deviceNames={deviceNames} layout={grid ? 'grid' : 'list'} pageSize={50} censor={rt.settings().censorScreenshots} />
    </div>
      {open && <ItemViewer item={open.item} deviceName={deviceNames[open.item.meta.originDeviceId]} action={open.action} onClose={() => setOpen(null)} />}
      {Object.keys(base).length === 0 && (
        <AddClip
          dial
          className="fixed right-4 bottom-[calc(var(--tabbar)+0.875rem)] z-20"
          actions={[{ icon: ClipboardPaste, label: 'Save clipboard', tone: 'var(--color-kind-url)', onClick: saveClipboard }]}
        />
      )}
      {toast && <p role="status" className="fixed inset-x-4 bottom-[calc(var(--tabbar)+5rem)] rounded-xl bg-frame px-4 py-3 text-center text-sm text-frame-ink shadow-lg">{toast}</p>}
    </>
  );
}
