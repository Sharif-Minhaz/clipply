import { useEffect, useState } from 'react';
import { AppVersion, BackupPanel, CensorScreenshotsRow, friendlyError, Page, buttonClass, OCR_LANGUAGES_NOTE, OcrLanguageRows, selectClass, ServerSettings, SettingRow, SettingsSection, SimilarPanel, StoragePanel, SwitchRow, ThemeSwitcher, UpdatePanel } from '@clipply/ui';

import { LockSettings } from './Passcode';
import type { DesktopStatus } from '../../electron/shared/api';
import type { Settings } from '../../electron/main/settings';

const RETENTION = [
  { days: 1, label: '1 day' },
  { days: 7, label: '7 days' },
  { days: 30, label: '30 days' },
  { days: 90, label: '90 days' },
  { days: 365, label: '1 year' },
  { days: 0, label: 'Forever' },
];

const PROVIDER_LABEL: Record<string, string> = {
  'xwayland-helper': 'Background helper on XWayland',
  'electron-x11': 'X11',
  'electron-win32': 'Windows clipboard',
};

export function SettingsScreen({ status, onChanged }: { status: DesktopStatus; onChanged: () => void }) {
  const [settings, setSettings] = useState<Settings | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  useEffect(() => {
    void window.clipply.getSettings().then(setSettings);
  }, []);

  const update = async (patch: Partial<Settings>): Promise<void> => {
    setSettings(await window.clipply.updateSettings(patch));
    onChanged();
  };

  if (!settings) return <div className="p-8 text-sm text-muted">Loading settings…</div>;

  return (
    <Page title="Settings" aside={<>Clipply <AppVersion client={window.clipply.updates} className="tabular-nums" /></>}>
      {message && <p role="status" className="rounded-xl bg-accent/15 px-4 py-3 text-sm text-ink">{message}</p>}

      <SettingsSection title="Appearance">
        <SettingRow label="Theme"><ThemeSwitcher /></SettingRow>
      </SettingsSection>

      <ServerSettings account={window.clipply.account} />

      <SettingsSection title="Capture" description="Copies flagged as passwords by password managers are never saved.">
        <SwitchRow label="Watch the clipboard" checked={settings.monitoring} onChange={(v) => void update({ monitoring: v })} />
        <SwitchRow
          label="Keep formatting of copied text"
          hint="Bold, links, lists and tables are saved as rich text. Plain text, links and code are saved as before."
          checked={settings.keepFormatting}
          onChange={(v) => void update({ keepFormatting: v })}
        />
        <SwitchRow label="Save copied images" checked={settings.captureImages} onChange={(v) => void update({ captureImages: v })} />
        <SwitchRow
          label="Import new screenshots"
          hint={status.screenshotDir ? `${status.screenshotDir}${status.screenshotWatching ? '' : ' (waiting for this folder)'}` : undefined}
          checked={settings.screenshots}
          onChange={(v) => void update({ screenshots: v })}
        />
        <SwitchRow
          label="Show link previews"
          hint="Fetches the page’s preview image. The site sees your IP address, and a one-time link (sign-in, password reset) may be used up."
          checked={settings.linkPreviews}
          onChange={(v) => void update({ linkPreviews: v })}
        />
      </SettingsSection>

      {status.provider === 'electron-win32' ? (
        // Finding the focused app on Windows needs a native call; activeApp.ts is X11 only (docs/desktop.md).
        <SettingsSection title="Excluded apps">
          <p className="text-sm text-muted">Not available on Windows yet. Password managers that mark their copies as private (KeePass, KeePassXC, Bitwarden and others) are skipped anyway.</p>
        </SettingsSection>
      ) : (
      <SettingsSection title="Excluded apps" description="Copies made in these apps are never saved. One window class per line, for example keepassxc.">
        <div className="space-y-2">
          <textarea
            aria-label="Excluded apps"
            rows={3}
            defaultValue={settings.excludedApps.join('\n')}
            onBlur={(e) => void update({ excludedApps: [...new Set(e.target.value.split('\n').map((x) => x.trim().toLowerCase()).filter(Boolean))] }).catch((err: unknown) => setMessage(friendlyError(err)))}
            className="w-full rounded-lg border border-line bg-surface px-3 py-2 font-mono text-sm"
          />
          <p className="text-xs text-muted">
            Find an app’s class by running <code className="font-mono">xprop WM_CLASS</code> and clicking its window.
            {status.session === 'wayland' && ' On Wayland this works for apps that run through XWayland only.'}
          </p>
        </div>
      </SettingsSection>
      )}

      <SettingsSection title="History" description="Favorites and snippets are always kept.">
        <CensorScreenshotsRow checked={settings.censorScreenshots} onChange={(v) => void update({ censorScreenshots: v })} />
        <SettingRow label={<label htmlFor="retention">Keep clips for</label>}>
          <select id="retention" value={settings.retentionDays} onChange={(e) => void update({ retentionDays: Number(e.target.value) })} className={selectClass}>
            {RETENTION.map((r) => <option key={r.days} value={r.days}>{r.label}</option>)}
          </select>
        </SettingRow>
        <StoragePanel />
        <SimilarPanel />
      </SettingsSection>

      <LockSettings state={status.lock} />

      <SettingsSection title="Text in images" description={OCR_LANGUAGES_NOTE}>
        <OcrLanguageRows value={settings.ocrLanguages} onChange={(ocrLanguages) => void update({ ocrLanguages })} />
      </SettingsSection>

      <SettingsSection title="Backup" description="Save your history to an encrypted file, or bring one back in.">
        <BackupPanel actions={window.clipply} />
      </SettingsSection>

      <SettingsSection title="Desktop">
        <SwitchRow label="Start Clipply when I log in" checked={settings.launchAtLogin} onChange={(v) => void update({ launchAtLogin: v })} />
        <SwitchRow label="Keep running in the tray when the window is closed" checked={settings.closeToTray} onChange={(v) => void update({ closeToTray: v })} />
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2.5">
          <span className="text-sm font-medium">
            Open Clipply with <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-sans text-xs font-medium">Super</kbd>{' + '}
            <kbd className="rounded border border-line bg-surface px-1.5 py-0.5 font-sans text-xs font-medium">V</kbd>
            {status.session === 'wayland' && <span className="mt-0.5 block text-xs font-normal text-muted">Added as a GNOME custom shortcut. GNOME’s notification list moves to Super + M. Also adds Super + Shift + V: the next clip when you paste in order.</span>}
          </span>
          {status.gnomeShortcut ? (
            <span className="text-sm font-medium text-accent">Ready</span>
          ) : status.session === 'wayland' ? (
            <button
              type="button"
              onClick={() =>
                void window.clipply.installGnomeShortcut().then(
                  () => {
                    setMessage('Super + V now opens Clipply.');
                    onChanged();
                  },
                  (e: unknown) => setMessage(`The shortcut was not added: ${friendlyError(e)}`),
                )
              }
              className={buttonClass.plain}
            >
              Add shortcut
            </button>
          ) : (
            <span className="text-sm text-muted">{status.globalShortcut ? 'Ready' : 'Unavailable'}</span>
          )}
        </div>
      </SettingsSection>

      <SettingsSection title="Updates">
        <UpdatePanel client={window.clipply.updates} autoCheck={settings.checkUpdates} onAutoCheck={(v) => void update({ checkUpdates: v })} />
      </SettingsSection>

      <SettingsSection title="Security" description="History is encrypted on disk with XChaCha20-Poly1305. The keys live in your system keyring.">
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2.5 text-sm">
          <dt className="text-muted">Key storage</dt>
          <dd>{status.keyringBackend === 'gnome_libsecret' ? 'GNOME Keyring' : status.keyringBackend === 'dpapi' ? 'Windows (DPAPI)' : status.keyringBackend}</dd>
          <dt className="text-muted">Clipboard access</dt>
          <dd>{(status && PROVIDER_LABEL[status.provider]) ?? status.provider}</dd>
          <dt className="text-muted">Unreadable clips</dt>
          <dd>{status.corrupt ?? 0}</dd>
        </dl>
      </SettingsSection>
    </Page>
  );
}
