import { useState } from 'react';
import { buttonClass, friendlyError, LockScreen, SettingRow, SettingsSection } from '@clipply/ui';

import type { LockState, UnlockResult } from '../../electron/shared/api';
import { MIN_PASSCODE } from '../../electron/shared/api';

const field = 'w-full rounded-lg border border-line bg-surface px-2.5 py-1.5 text-sm';

const wrong = ({ waitMs }: UnlockResult): string =>
  waitMs > 0 ? `Wrong passcode. Try again in ${Math.ceil(waitMs / 1000)} seconds.` : 'Wrong passcode.';

/** Asks for the passcode and hands it to `check`. */
function PasscodeForm({ button, check }: { button: string; check: (passcode: string) => Promise<UnlockResult> }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        setValue('');
        check(value).then((r) => setError(r.ok ? null : wrong(r)), (e2: unknown) => setError(friendlyError(e2)));
      }}
    >
      <div className="flex gap-2">
        <input type="password" aria-label="Passcode" placeholder="Passcode" autoFocus autoComplete="off" value={value} onChange={(e) => setValue(e.target.value)} className={field} />
        <button type="submit" disabled={!value} className={buttonClass.primary}>{button}</button>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
    </form>
  );
}

/** Shown instead of the app; the main process answers nothing else until the passcode is right. */
export function PasscodeLock() {
  const [error, setError] = useState<string | null>(null);
  const erase = (): void => {
    if (!window.confirm('Erase Clipply on this computer? This deletes the clipboard history and keys here, and Clipply starts again as new. Clips already synced stay in your account. Clips that were never synced are lost for good.')) return;
    window.clipply.lock.erase().catch((e: unknown) => setError(friendlyError(e)));
  };
  return (
    <LockScreen>
      <div className="w-72 max-w-full space-y-4 text-center">
        <PasscodeForm button="Unlock" check={window.clipply.lock.unlock} />
        {error && <p role="alert" className="text-sm text-danger">{error}</p>}
        <button type="button" onClick={erase} className="rounded px-2 py-1 text-xs text-muted hover:text-ink">Forgot the passcode?</button>
      </div>
    </LockScreen>
  );
}

function NewPasscodeForm({ onDone }: { onDone: () => void }) {
  const [first, setFirst] = useState('');
  const [second, setSecond] = useState('');
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={(e) => {
        e.preventDefault();
        if (first !== second) return setError('The two passcodes are different.');
        window.clipply.lock.turnOn(first).then(onDone, (e2: unknown) => setError(friendlyError(e2)));
      }}
    >
      <div className="flex flex-wrap gap-2">
        <input type="password" aria-label="New passcode" placeholder={`New passcode (${MIN_PASSCODE} or more)`} autoFocus autoComplete="new-password" value={first} onChange={(e) => setFirst(e.target.value)} className={`${field} min-w-48 flex-1`} />
        <input type="password" aria-label="Repeat passcode" placeholder="Repeat passcode" autoComplete="new-password" value={second} onChange={(e) => setSecond(e.target.value)} className={`${field} min-w-40 flex-1`} />
        <button type="submit" disabled={first.length < MIN_PASSCODE || !second} className={buttonClass.primary}>Turn on</button>
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      <p className="text-xs text-muted">Nobody can recover it for you. If you forget it, the way back in is to erase Clipply on this computer.</p>
    </form>
  );
}

export function LockSettings({ state }: { state: LockState }) {
  const [open, setOpen] = useState(false);
  const on = state !== 'off';
  return (
    <SettingsSection title="App lock">
      <SettingRow label="Ask for a passcode" hint="When Clipply starts, and after 5 minutes out of use. Copying and syncing go on.">
        <div className="flex gap-2">
          {on && <button type="button" onClick={() => void window.clipply.lock.now()} className={buttonClass.plain}>Lock now</button>}
          <button type="button" aria-expanded={open} onClick={() => setOpen(!open)} className={buttonClass.plain}>{open ? 'Cancel' : on ? 'Turn off' : 'Set a passcode'}</button>
        </div>
      </SettingRow>
      {open && (on ? (
        <PasscodeForm
          button="Turn off"
          check={async (p) => {
            const r = await window.clipply.lock.turnOff(p);
            if (r.ok) setOpen(false);
            return r;
          }}
        />
      ) : <NewPasscodeForm onDone={() => setOpen(false)} />)}
    </SettingsSection>
  );
}
