import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { buttonClass, friendlyError, LockScreen } from '@clipply/ui';

import type { Runtime } from './services/runtime';

/** Away for longer than this (another app, screen off): ask again. */
const LOCK_AFTER_MS = 60_000;

/**
 * Covers the app while it is locked. It stays mounted underneath, so a half-written note survives. `covered`: left
 * a moment ago; already hidden, so nothing shows for an instant when it comes back locked.
 */
export function LockGate({ lock, children }: { lock: Runtime['lock']; children: ReactNode }) {
  const [state, setState] = useState<'open' | 'covered' | 'locked'>(lock.isOn() ? 'locked' : 'open');
  const [error, setError] = useState<string | null>(null);
  const unlock = useCallback(() => {
    lock.unlock().then((ok) => ok && setState('open'), (e: unknown) => setError(friendlyError(e)));
  }, [lock]);

  useEffect(() => {
    let leftAt = 0;
    const onChange = (): void => {
      if (document.visibilityState === 'hidden') {
        leftAt = Date.now();
        if (lock.isOn()) setState((s) => (s === 'open' ? 'covered' : s));
      } else {
        const long = Date.now() - leftAt >= LOCK_AFTER_MS;
        setState((s) => (s !== 'covered' ? s : long ? 'locked' : 'open'));
      }
    };
    document.addEventListener('visibilitychange', onChange);
    return () => document.removeEventListener('visibilitychange', onChange);
  }, [lock]);

  useEffect(() => {
    if (state === 'locked') unlock();
  }, [state, unlock]);

  return (
    <>
      {children}
      {state !== 'open' && (
        <LockScreen>
          {error && <p role="alert" className="text-center text-sm text-danger">{error}</p>}
          <button type="button" onClick={unlock} className={buttonClass.primary}>Unlock</button>
        </LockScreen>
      )}
    </>
  );
}
