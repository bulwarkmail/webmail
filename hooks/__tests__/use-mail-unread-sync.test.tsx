import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import { emitPushStateChange } from '@/lib/push-events';
import { useMailDuty } from '@/hooks/use-mail-duty';
import { useMailUnreadSync } from '@/hooks/use-mail-unread-sync';
import { useAllInboxesUnread } from '@/hooks/use-all-inboxes-unread';
import { runInitialDataLoad } from '@/stores/email/folder-list';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';

// #2567: on Calendar, Contacts and Settings the rail's Mail badge and the
// favicon/title badge kept the count of the last visit to Mail, and a reload
// on those pages did not refresh it until Mail was opened.

const inbox = (unread: number): Mailbox => ({
  id: 'inbox', name: 'Inbox', role: 'inbox', sortOrder: 0, totalEmails: 10, unreadEmails: unread,
  totalThreads: 10, unreadThreads: unread, isSubscribed: true,
}) as Mailbox;

const clientFor = (id = 'acct') => ({
  getAccountId: () => id,
  isPushStreamLive: () => false,
}) as unknown as IJMAPClient;

function DutyView() {
  useMailDuty(true);
  return null;
}

function useBadge() {
  useMailUnreadSync();
  return useAllInboxesUnread();
}

const mailboxPush = (state: string) =>
  ({ '@type': 'StateChange', changed: { acct: { Mailbox: state } } }) as never;

describe('useMailUnreadSync', () => {
  let client: IJMAPClient;
  let fetchMailboxes: ReturnType<typeof vi.fn>;
  let applyMailboxDelta: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    client = clientFor();
    fetchMailboxes = vi.fn(async () => {});
    applyMailboxDelta = vi.fn(async () => true);
    useSettingsStore.setState({ unreadBadgeAllAccounts: true });
    useAccountStore.setState({ accounts: [] });
    useAuthStore.setState({ isAuthenticated: true, client, activeAccountId: 'login-a' });
    useEmailStore.setState({
      mailboxes: [], accountMailboxes: {}, mailboxSyncStates: {}, isLoading: false,
      fetchMailboxes, applyMailboxDelta,
    } as never);
  });

  afterEach(() => {
    useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null });
  });

  it('refreshes the snapshot count on a page without a mail view, after a reload', async () => {
    useEmailStore.setState({ mailboxes: [inbox(2)] });
    fetchMailboxes.mockImplementation(() => {
      useEmailStore.setState({ mailboxes: [inbox(5)] });
    });
    const { result } = renderHook(() => useBadge());
    await waitFor(() => expect(result.current).toBe(5));
    expect(fetchMailboxes).toHaveBeenCalledTimes(1);
    expect(fetchMailboxes).toHaveBeenCalledWith(client);
  });

  it('loads the unread count when there is no snapshot yet', async () => {
    fetchMailboxes.mockImplementation(() => {
      useEmailStore.setState({ mailboxes: [inbox(3)] });
    });
    const { result } = renderHook(() => useBadge());
    await waitFor(() => expect(result.current).toBe(3));
    expect(fetchMailboxes).toHaveBeenCalledTimes(1);
    expect(useEmailStore.getState().isLoading).toBe(false);
  });

  it('follows a Mailbox push on another page', async () => {
    useEmailStore.setState({ mailboxes: [inbox(2)] });
    const { result } = renderHook(() => useBadge());
    await waitFor(() => expect(fetchMailboxes).toHaveBeenCalledTimes(1));

    applyMailboxDelta.mockImplementation(() => {
      useEmailStore.setState({ mailboxes: [inbox(4)] });
      return true;
    });
    act(() => emitPushStateChange(mailboxPush('m2'), client, 'active'));
    await waitFor(() => expect(result.current).toBe(4));
    expect(applyMailboxDelta).toHaveBeenCalledWith(client, { acct: { Mailbox: 'm2' } });
    // The delta was enough: no full folder fetch.
    expect(fetchMailboxes).toHaveBeenCalledTimes(1);
  });

  it('asks for the folders again when the Mailbox delta cannot be applied', async () => {
    useEmailStore.setState({ mailboxes: [inbox(2)] });
    const { result } = renderHook(() => useBadge());
    await waitFor(() => expect(fetchMailboxes).toHaveBeenCalledTimes(1));
    fetchMailboxes.mockImplementation(() => {
      useEmailStore.setState({ mailboxes: [inbox(6)] });
    });
    applyMailboxDelta.mockResolvedValue(false);

    act(() => emitPushStateChange(mailboxPush('m3'), client, 'active'));
    await waitFor(() => expect(result.current).toBe(6));
    expect(fetchMailboxes).toHaveBeenCalledTimes(2);
  });

  it('ignores other logins and changes that do not move the folders', async () => {
    useEmailStore.setState({ mailboxes: [inbox(2)] });
    renderHook(() => useBadge());
    await waitFor(() => expect(fetchMailboxes).toHaveBeenCalledTimes(1));
    const other = clientFor('other');

    act(() => {
      emitPushStateChange({ '@type': 'StateChange', changed: { other: { Mailbox: 'm1' } } } as never, other, 'background');
      emitPushStateChange({ '@type': 'StateChange', changed: { acct: { Email: 'e1' } } } as never, client, 'active');
    });
    await act(async () => { await Promise.resolve(); });
    expect(applyMailboxDelta).not.toHaveBeenCalled();
    expect(fetchMailboxes).toHaveBeenCalledTimes(1);
  });

  it('waits for the login prefetch instead of asking for the folders twice', async () => {
    let finish!: () => void;
    const loading = runInitialDataLoad(client, () => new Promise<boolean>((resolve) => {
      finish = () => {
        useEmailStore.setState({ mailboxes: [inbox(7)] });
        resolve(true);
      };
    }));
    const { result } = renderHook(() => useBadge());
    expect(fetchMailboxes).not.toHaveBeenCalled();

    await act(async () => { finish(); await loading; });
    await waitFor(() => expect(result.current).toBe(7));
    expect(fetchMailboxes).not.toHaveBeenCalled();
  });

  it('stays idle when a mail view mounts beside it in the same commit', async () => {
    function Host() {
      useMailUnreadSync();
      return null;
    }
    render(<><Host /><DutyView /></>);
    await act(async () => { await Promise.resolve(); });
    expect(fetchMailboxes).not.toHaveBeenCalled();
  });

  it('stays idle while Mail is on duty, takes over when it leaves, and stops on unmount', async () => {
    useEmailStore.setState({ mailboxes: [inbox(3)] });
    const duty = render(<DutyView />);
    const { result, unmount } = renderHook(() => useBadge());
    expect(fetchMailboxes).not.toHaveBeenCalled();
    act(() => emitPushStateChange(mailboxPush('m2'), client, 'active'));
    await act(async () => { await Promise.resolve(); });
    expect(applyMailboxDelta).not.toHaveBeenCalled();

    // Leaving Mail: Mail looked after the folders, so no new fetch; pushes
    // are followed from here on.
    duty.unmount();
    await waitFor(() => expect(result.current).toBe(3));
    expect(fetchMailboxes).not.toHaveBeenCalled();
    applyMailboxDelta.mockImplementation(() => {
      useEmailStore.setState({ mailboxes: [inbox(4)] });
      return true;
    });
    act(() => emitPushStateChange(mailboxPush('m3'), client, 'active'));
    await waitFor(() => expect(result.current).toBe(4));
    expect(applyMailboxDelta).toHaveBeenCalledTimes(1);

    // No listener is left behind.
    unmount();
    act(() => emitPushStateChange(mailboxPush('m4'), client, 'active'));
    await act(async () => { await Promise.resolve(); });
    expect(applyMailboxDelta).toHaveBeenCalledTimes(1);
  });
});
