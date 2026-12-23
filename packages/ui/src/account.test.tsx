import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { AccountStatus, DeviceInfo } from '@clipply/sync-engine';

import { DevicesPanel, JoinRequestBanner, PendingApprovalsBadge, usePendingApprovals, type AccountClient } from './account';
import { FirstRunServerPrompt, ServerSettings } from './server';

afterEach(cleanup);

const KEY = 'ABCDE-FGHJK-MNPQR-STVWX-YZ012-34567-89ABC-DEFGH-JKMNP-QRSTV-WXYZ0';

function fake(initial: Partial<AccountStatus>, devices: DeviceInfo[] = []) {
  let status: AccountStatus = { configured: true, signedIn: false, vault: 'none', sync: { state: 'off', pending: 0 }, ...initial };
  const listeners = new Set<() => void>();
  const set = (p: Partial<AccountStatus>): void => {
    status = { ...status, ...p };
    listeners.forEach((l) => l());
  };
  const client: AccountClient = {
    status: async () => status,
    onStatus: (cb) => (listeners.add(cb), () => listeners.delete(cb)),
    signIn: vi.fn(async () => {
      set({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' });
      return { recoveryKey: KEY };
    }),
    signOut: vi.fn(async () => set({ signedIn: false })),
    renameAccount: vi.fn(async (name: string) => set({ accountName: name })),
    joinCode: vi.fn(async () => ({ code: 'ABCDE-FGHJK-MNPQR-STVWX', expiresAt: Date.now() + 900_000 })),
    syncNow: vi.fn(async () => {}),
    enrollment: vi.fn(async () => ({ approverName: 'Laptop', code: '1234 5678 9012' })),
    acceptEnrollment: vi.fn(async () => set({ vault: 'ready', deviceStatus: 'authorized' })),
    recover: vi.fn(async () => {}),
    devices: async () => devices,
    deviceNames: async () => ({}),
    startApproval: vi.fn(async () => ({ code: '1111 2222 3333' })),
    approvalCode: vi.fn(async () => ({ code: '4444 5555 6666' })),
    confirmApproval: vi.fn(async () => {}),
    revoke: vi.fn(async () => ({})),
    replaceRecoveryKey: vi.fn(async () => ({ recoveryKey: 'NEWKY-NEWKY' })),
    setSyncPaused: vi.fn(async () => {}),
    setServerUrl: vi.fn(async (url: string | null) => set({ configured: url !== null, serverUrl: url ?? undefined })),
    rename: vi.fn(async () => {}),
    pairingQr: vi.fn(async () => 'clipply-pair:1:test'),
    checkPairing: vi.fn(async (): Promise<{ name: string } | null> => null),
    signInByQr: vi.fn(async () => false),
  };
  return Object.assign(client, { set });
}

const dev = (p: Partial<DeviceInfo>): DeviceInfo => ({ id: 'd', name: 'Phone', platform: 'android', status: 'authorized', lastSeenAt: Date.now(), isThisDevice: false, ...p });

describe('DevicesPanel', () => {
  it('hides removed devices from the list', async () => {
    const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' }, [
      dev({ id: 'a', name: 'Laptop', platform: 'ubuntu', isThisDevice: true }),
      dev({ id: 'b', name: 'Old phone', status: 'revoked' }),
    ]);
    render(<DevicesPanel account={client} />);
    expect(await screen.findByText('Laptop')).toBeTruthy();
    expect(screen.queryByText('Old phone')).toBeNull();
    expect(screen.queryByText('Removed')).toBeNull();
  });

  it('labels the account and renames it; a refused name keeps the form open', async () => {
    const user = userEvent.setup();
    const client = fake({ signedIn: true, accountName: 'Realme C25S', vault: 'ready', deviceStatus: 'authorized' });
    render(<DevicesPanel account={client} />);
    expect(await screen.findByRole('heading', { name: 'Account' })).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Rename account' }));
    const field = screen.getByLabelText('Account name');
    await user.clear(field);
    expect((screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement).disabled).toBe(true);
    await user.type(field, ' Home ');

    vi.mocked(client.renameAccount).mockRejectedValueOnce(new Error('PATCH /v1/account → 409: account_name_in_use'));
    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect((await screen.findByRole('alert')).textContent).toContain('already has that name');
    expect(screen.getByLabelText('Account name')).toBeTruthy();

    await user.click(screen.getByRole('button', { name: 'Save' }));
    expect(await screen.findByText('Home')).toBeTruthy();
    expect(client.renameAccount).toHaveBeenLastCalledWith('Home');
    expect(screen.queryByLabelText('Account name')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows which devices are active, keeps that current, and drops it when the server cannot be reached', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const ago = Date.now() - 2 * 3_600_000;
      const laptop = dev({ id: 'a', name: 'Laptop', platform: 'ubuntu', isThisDevice: true, active: true });
      const phone = dev({ id: 'b', name: 'Phone', lastSeenAt: ago, lastSyncAt: ago, active: false });
      const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' }, [laptop, phone]);
      const devices = vi.spyOn(client, 'devices');
      render(<DevicesPanel account={client} />);
      expect(await screen.findAllByText('Active now')).toHaveLength(1);
      expect(screen.getByText('Last active 2 hours ago')).toBeTruthy();

      devices.mockResolvedValue([laptop, { ...phone, active: true, lastSeenAt: Date.now() }]);
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.getAllByText('Active now')).toHaveLength(2);

      devices.mockRejectedValue(new Error('offline'));
      await act(() => vi.advanceTimersByTimeAsync(30_000));
      expect(screen.queryByText('Active now')).toBeNull();
      expect(screen.queryByRole('alert')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('clears another account\'s leftovers only after confirmation, then signs in', async () => {
    const user = userEvent.setup();
    const client = fake({});
    const ok = client.signIn as ReturnType<typeof vi.fn>;
    ok.mockRejectedValueOnce(new Error('POST /v1/auth/password → 409: device_id_taken'));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<DevicesPanel account={client} />);
    await user.type(await screen.findByLabelText('Account name'), 'Sharif');
    await user.type(screen.getByLabelText('Server password'), 'server-password');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    await waitFor(() => expect(ok).toHaveBeenCalledTimes(2));
    expect(ok).toHaveBeenCalledWith({ name: 'Sharif', password: 'server-password', create: true });
    expect(confirm).toHaveBeenCalledOnce();
    expect(client.signOut).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  it('signs in and will not dismiss the recovery key until its last group is typed', async () => {
    const user = userEvent.setup();
    const client = fake({});
    render(<DevicesPanel account={client} />);
    await user.type(await screen.findByLabelText('Account name'), 'Sharif');
    await user.type(screen.getByLabelText('Server password'), 'server-password');
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    const dialog = await screen.findByRole('dialog', { name: 'Your recovery key' });
    expect(within(dialog).getByText(KEY)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /copy/i })).toBeNull();
    const done = within(dialog).getByRole('button', { name: 'I saved my recovery key' });
    expect((done as HTMLButtonElement).disabled).toBe(true);
    // Letter O for zero is accepted, as the recovery-key parser accepts it.
    await user.type(within(dialog).getByRole('textbox'), 'wxyzo');
    expect((done as HTMLButtonElement).disabled).toBe(false);
    await user.click(done);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('approves a pending device only after showing the code', async () => {
    const user = userEvent.setup();
    const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' }, [
      dev({ id: 'me', name: 'Laptop', platform: 'ubuntu', isThisDevice: true }),
      dev({ id: 'new', name: 'Phone', status: 'pending' }),
    ]);
    render(<DevicesPanel account={client} />);
    await user.click(await screen.findByRole('button', { name: 'Approve' }));
    expect(await screen.findByLabelText('Code 1111 2222 3333')).toBeTruthy();
    expect(client.confirmApproval).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: /Codes match, approve/ }));
    await waitFor(() => expect(client.confirmApproval).toHaveBeenCalledWith('new'));
  });

  it('shows the enrollment code on a pending device and accepts on confirmation', async () => {
    const user = userEvent.setup();
    const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'needs_enrollment', deviceStatus: 'pending' });
    render(<DevicesPanel account={client} />);
    expect(await screen.findByLabelText('Code 1234 5678 9012')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: /Codes match/ }));
    await waitFor(() => expect(client.acceptEnrollment).toHaveBeenCalled());
  });

  it('connects a server from the Devices screen', async () => {
    const account = fake({ configured: false });
    render(<DevicesPanel account={account} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Connect a server' }));
    await user.type(screen.getByLabelText('Server address'), ' https://clipply.example.com ');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(account.setServerUrl).toHaveBeenCalledWith('https://clipply.example.com'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});

describe('sign in on a later device', () => {
  it('shows this device\'s QR first and signs in once a connected phone has scanned it', async () => {
    const user = userEvent.setup();
    const client = fake({});
    (client.signInByQr as ReturnType<typeof vi.fn>).mockResolvedValueOnce(false).mockResolvedValue(true);
    render(<DevicesPanel account={client} />);
    await user.click(await screen.findByLabelText('Add this device to my account'));
    expect(await screen.findByRole('img', { name: 'Pairing QR code' })).toBeTruthy();
    expect(screen.queryByLabelText('Join code')).toBeNull();
    await waitFor(() => expect(client.signInByQr).toHaveBeenCalledTimes(2), { timeout: 10_000 });
  }, 12_000);

  it('joins with a code, or with the account name and server password when no other device is at hand', async () => {
    const user = userEvent.setup();
    const client = fake({});
    render(<DevicesPanel account={client} />);
    await user.click(await screen.findByLabelText('Add this device to my account'));
    await user.click(screen.getByRole('button', { name: 'Enter a join code instead' }));
    await user.type(screen.getByLabelText('Join code'), 'abcde fghjk mnpqr stvwx');
    await user.click(screen.getByRole('button', { name: 'Add this device' }));
    await waitFor(() => expect(client.signIn).toHaveBeenCalledWith({ code: 'abcde fghjk mnpqr stvwx' }));

    client.set({ signedIn: false });
    await user.click(await screen.findByLabelText('Add this device to my account'));
    await user.click(screen.getByRole('button', { name: 'Enter a join code instead' }));
    await user.click(screen.getByRole('button', { name: /Use the account name and server password/ }));
    await user.type(screen.getByLabelText('Account name'), 'Sharif');
    await user.type(screen.getByLabelText('Server password'), 'server-password');
    await user.click(screen.getByRole('button', { name: 'Add this device' }));
    await waitFor(() => expect(client.signIn).toHaveBeenLastCalledWith({ name: 'Sharif', password: 'server-password', create: false }));
  });
});

describe('add a device', () => {
  it('shows a one-time join code for the new device to sign in with', async () => {
    const user = userEvent.setup();
    const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' });
    render(<DevicesPanel account={client} />);
    await user.click(await screen.findByRole('button', { name: /Show a join code/ }));
    expect(await screen.findByLabelText('Code ABCDE-FGHJK-MNPQR-STVWX')).toBeTruthy();
    expect(screen.getByText('Sharif')).toBeTruthy();
  });
});

describe('server settings', () => {
  it('asks before a server change removes this device\'s history, and only then allows it', async () => {
    const account = fake({ configured: true, serverUrl: 'https://old.example.com' });
    vi.mocked(account.setServerUrl).mockRejectedValueOnce(new Error("Error invoking remote method 'account:set-server-url': Error: account_data_at_risk"));
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true);
    render(<ServerSettings account={account} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Configure' }));
    const field = await screen.findByLabelText('Server address');
    await user.clear(field);
    await user.type(field, 'https://new.example.com');
    await user.click(screen.getByRole('button', { name: 'Save' }));
    await waitFor(() => expect(account.setServerUrl).toHaveBeenLastCalledWith('https://new.example.com', true));
    expect(account.setServerUrl).toHaveBeenNthCalledWith(1, 'https://new.example.com');
    expect(confirm).toHaveBeenCalledOnce();
    confirm.mockRestore();
  });

  afterEach(() => localStorage.clear());

  it('opens the server dialog once on first start, and not again after it was closed', async () => {
    const account = fake({ configured: false });
    const { unmount } = render(<FirstRunServerPrompt account={account} />);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    unmount();
    render(<FirstRunServerPrompt account={account} />);
    await waitFor(() => expect(account.setServerUrl).not.toHaveBeenCalled());
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('keeps one Settings entry, and the address is locked while signed in', async () => {
    const account = fake({ configured: true, signedIn: true, serverUrl: 'https://clipply.example.com' });
    render(<ServerSettings account={account} />);
    expect(await screen.findByText('https://clipply.example.com')).toBeTruthy();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Configure' }));
    expect((await screen.findByLabelText('Server address') as HTMLInputElement).disabled).toBe(true);
    expect(screen.getByText(/Sign out on the Devices screen/)).toBeTruthy();
  });
});

describe('pending approvals badge', () => {
  function DevicesTab({ account }: { account: AccountClient }) {
    return <button type="button">Devices<PendingApprovalsBadge count={usePendingApprovals(account)} /></button>;
  }

  it('counts waiting devices on the Devices tab and clears once they are handled', async () => {
    const client = fake({ signedIn: true, vault: 'ready', deviceStatus: 'authorized', joinRequests: [{ id: 'p', name: 'Pixel 8' }, { id: 'q', name: 'Galaxy' }] });
    render(<DevicesTab account={client} />);
    expect(await screen.findByRole('button', { name: 'Devices, 2 devices wait for approval' })).toBeTruthy();
    client.set({ joinRequests: [{ id: 'q', name: 'Galaxy' }] });
    expect(await screen.findByRole('button', { name: 'Devices, 1 device waits for approval' })).toBeTruthy();
    client.set({ joinRequests: [] });
    expect(await screen.findByRole('button', { name: 'Devices' })).toBeTruthy();
  });

  it('shows nothing on a device that cannot approve yet', async () => {
    render(<DevicesTab account={fake({ signedIn: true, vault: 'needs_enrollment', joinRequests: [{ id: 'p', name: 'Pixel 8' }] })} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByRole('button', { name: 'Devices' })).toBeTruthy();
  });
});

describe('JoinRequestBanner', () => {
  it('asks a connected device to review a waiting one and disappears once it is handled', async () => {
    const user = userEvent.setup();
    const client = fake({ signedIn: true, vault: 'ready', deviceStatus: 'authorized', joinRequests: [{ id: 'p', name: 'Pixel 8' }] });
    const onReview = vi.fn();
    render(<JoinRequestBanner account={client} onReview={onReview} />);
    expect(await screen.findByText('Pixel 8')).toBeTruthy();
    await user.click(screen.getByRole('button', { name: 'Review' }));
    expect(onReview).toHaveBeenCalledOnce();
    client.set({ joinRequests: [] });
    await waitFor(() => expect(screen.queryByText('Pixel 8')).toBeNull());
  });

  it('stays hidden on a device that is not connected yet', async () => {
    render(<JoinRequestBanner account={fake({ signedIn: true, vault: 'needs_enrollment', joinRequests: [{ id: 'p', name: 'Pixel 8' }] })} onReview={() => {}} />);
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.queryByText('Pixel 8')).toBeNull();
  });
});

describe('QR pairing', () => {
  it('shows a pairing QR on a waiting device and switches to connecting once paired', async () => {
    const client = fake({ signedIn: true, vault: 'needs_enrollment', deviceStatus: 'pending' });
    let paired = false;
    client.enrollment = vi.fn(async () => (paired ? { approverName: 'Laptop', code: '1', paired: true } : null));
    render(<DevicesPanel account={client} />);
    expect(await screen.findByRole('img', { name: 'Pairing QR code' })).toBeTruthy();
    paired = true;
    expect(await screen.findByText(/Connecting to Laptop/, {}, { timeout: 4000 })).toBeTruthy();
  });

  it('lets a connected device show its QR and reports the device that scanned it', async () => {
    const user = userEvent.setup();
    const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' });
    (client.checkPairing as ReturnType<typeof vi.fn>).mockResolvedValueOnce(null).mockResolvedValue({ name: 'Pixel 8' });
    render(<DevicesPanel account={client} />);
    await user.click(await screen.findByRole('button', { name: /Show this device’s QR code/ }));
    expect(await screen.findByRole('img', { name: 'Pairing QR code' })).toBeTruthy();
    expect(await screen.findByText('Pixel 8 is connected.', {}, { timeout: 6000 })).toBeTruthy();
    expect(screen.queryByRole('img', { name: 'Pairing QR code' })).toBeNull();
  });

  it('offers scanning only where a camera scanner exists', async () => {
    const client = fake({ signedIn: true, accountName: 'Sharif', vault: 'ready', deviceStatus: 'authorized' });
    render(<DevicesPanel account={client} />);
    await screen.findByRole('button', { name: /Show this device’s QR code/ });
    expect(screen.queryByRole('button', { name: /Scan its QR code/ })).toBeNull();
  });
});
