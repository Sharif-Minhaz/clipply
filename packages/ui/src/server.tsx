import { useEffect, useId, useState } from 'react';
import { Server, X } from 'lucide-react';
import { ACCOUNT_DATA_AT_RISK } from '@clipply/shared-schemas';

import type { AccountClient } from './account';
import { useAccountStatus } from './accountStatus';
import { errorText, friendlyError } from './errors';
import { busyClick } from './hooks';
import { buttonClass, SettingRow, SettingsSection } from './settings';

/** Set once the first-run prompt was shown, so it does not come back on every start (Settings, Server opens it again). */
const PROMPTED_KEY = 'clipply.serverPrompted';

/** The sync server's address. Database and storage are the deployer's business (deploy/.env), not the app's. */
export function ServerDialog({ account, onClose }: { account: AccountClient; onClose: () => void }) {
  const status = useAccountStatus(account);
  const id = useId();
  const [url, setUrl] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => setUrl(status?.serverUrl ?? ''), [status?.serverUrl]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  if (!status) return null;

  const typed = url.trim();
  const locked = status.signedIn;
  const save = (): void => {
    if (!typed || busy || locked) return;
    if (typed === status.serverUrl) return onClose();
    setBusy(true);
    setError(null);
    const attempt = async (): Promise<void> => {
      try {
        await account.setServerUrl(typed);
      } catch (e) {
        // The new server does not know the account this device holds: only the person can decide to drop it.
        if (!errorText(e).endsWith(ACCOUNT_DATA_AT_RISK)) throw e;
        if (!window.confirm(`${typed} does not know the account this device was connected to. Using it removes this device's clipboard history and keys. Clips already synced stay on the old server. Continue?`)) return;
        await account.setServerUrl(typed, true);
      }
      onClose();
    };
    attempt().catch((e: unknown) => setError(friendlyError(e))).finally(() => setBusy(false));
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div role="dialog" aria-modal="true" aria-label="Server" className="w-full max-w-lg rounded-2xl border border-line bg-surface shadow-2xl">
        <header className="flex items-center border-b border-line px-4 py-3">
          <span className="font-semibold text-ink">Server</span>
          <button type="button" aria-label="Close" title="Close" onClick={onClose} className="ml-auto rounded px-2 py-1 text-muted hover:text-ink">
            <X aria-hidden className="size-4" />
          </button>
        </header>
        <div className="space-y-3 p-4">
          <p className="text-sm text-muted">Sync and devices need your own Clipply server. Without one, history stays on this device.</p>
          <label htmlFor={id} className="block text-sm font-semibold text-ink">Server address</label>
          <input
            id={id} type="url" inputMode="url" autoCapitalize="off" autoCorrect="off" spellCheck={false} placeholder="https://clipply.example.com" disabled={locked}
            className="w-full min-w-0 rounded-lg border border-line bg-raised px-2.5 py-1.5 text-sm text-ink disabled:opacity-60"
            value={url} onChange={(e) => setUrl(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && save()}
          />
          <p className="text-xs text-muted">{locked ? 'Sign out on the Devices screen to change the server.' : 'Use https. Clipply checks that a server answers there.'}</p>
          {error && <p role="alert" className="text-sm text-danger">{error}</p>}
          <div className="flex justify-end gap-2">
            <button type="button" className={buttonClass.plain} onClick={onClose}>Cancel</button>
            <button type="button" className={buttonClass.primary} disabled={locked || !typed} {...busyClick(busy, save)}>{busy ? 'Checking…' : 'Save'}</button>
          </div>
        </div>
      </div>
    </div>
  );
}

/** The one Settings entry for the server. */
export function ServerSettings({ account }: { account: AccountClient }) {
  const status = useAccountStatus(account);
  const [open, setOpen] = useState(false);
  return (
    <SettingsSection title="Server">
      <SettingRow label="Sync server" hint={status?.serverUrl ?? 'Not set: sync is off'}>
        <button type="button" className={buttonClass.plain} onClick={() => setOpen(true)}><Server aria-hidden className="size-4" /> Configure</button>
      </SettingRow>
      {open && <ServerDialog account={account} onClose={() => setOpen(false)} />}
    </SettingsSection>
  );
}

/** On the very first start without a server: offer to connect one. Closing it keeps Clipply local-only. */
export function FirstRunServerPrompt({ account }: { account: AccountClient }) {
  const status = useAccountStatus(account);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (status && !status.configured && !localStorage.getItem(PROMPTED_KEY)) setOpen(true);
  }, [status]);
  if (!open) return null;
  return <ServerDialog account={account} onClose={() => {
    localStorage.setItem(PROMPTED_KEY, '1');
    setOpen(false);
  }} />;
}
