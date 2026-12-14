import { useEffect, useState } from 'react';
import type { AccountStatus } from '@clipply/sync-engine';

import type { AccountClient } from './account';

/** The account status, kept current. Its own module so account.tsx and server.tsx share it without importing each other. */
export function useAccountStatus(account: AccountClient): AccountStatus | null {
  const [status, setStatus] = useState<AccountStatus | null>(null);
  useEffect(() => {
    const load = (): void => void account.status().then(setStatus);
    load();
    return account.onStatus(load);
  }, [account]);
  return status;
}
