import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, render, renderHook } from '@testing-library/react';
import { InboxCountsHost } from '../inbox-counts-host';
import { useMailDuty } from '@/hooks/use-mail-duty';
import { useAllInboxesUnread } from '@/hooks/use-all-inboxes-unread';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import { emitPushStateChange } from '@/lib/push-events';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Mailbox } from '@/lib/jmap/types';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { invalidateUnifiedMailboxes } from '@/stores/email/account-clients';
import { runInitialDataLoad } from '@/stores/email/folder-list';

// The badge stood still on Calendar, Contacts and Settings (#2567).

const inbox = (unreadEmails: number) => [{ id: 'inbox', name: 'Inbox', role: 'inbox', totalEmails: 9, unreadEmails, sortOrder: 0, myRights: {} }] as unknown as Mailbox[];

function login(accountId: string, unread: number) {
  const server = { unread };
  const client = makeClientDouble({
    getAccountId: () => accountId,
    getMailboxes: vi.fn(async () => inbox(server.unread)),
    getAllMailboxesWithState: vi.fn(async () => ({ mailboxes: inbox(server.unread), states: { [accountId]: `s${server.unread}` }, quota: null })),
    getMailboxChanges: vi.fn(async () => null),
    getEmails: vi.fn(),
    getQuota: vi.fn(async () => null),
    isPushStreamLive: () => true,
    getKnownState: () => `s${server.unread}`,
  } as never);
  return { client, server, changed: (role: 'active' | 'background') => emitPushStateChange({ '@type': 'StateChange', changed: { [accountId]: { Mailbox: `s${server.unread}` } } } as never, client, role) };
}

const account = (id: string) => ({ id, label: id, email: id, username: id, serverUrl: 'https://mail.example.org', isConnected: true });
let clients: Record<string, IJMAPClient>;

function signIn(...logins: Array<[string, ReturnType<typeof login>]>) {
  clients = Object.fromEntries(logins.map(([id, l]) => [id, l.client]));
  useAccountStore.setState({ activeAccountId: logins[0][0], accounts: logins.map(([id]) => account(id)) as never });
  useAuthStore.setState({ isAuthenticated: true, client: logins[0][1].client, activeAccountId: logins[0][0], getClientForAccount: (id: string) => clients[id] } as never);
}
const badge = () => renderHook(() => useAllInboxesUnread()).result.current;
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
  vi.useFakeTimers();
  useEmailStore.setState(useEmailStore.getInitialState(), true);
  invalidateUnifiedMailboxes();
});
afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState(useAuthStore.getInitialState(), true);
});

it('counts the inbox on a page that started without the mail view, and reads no messages', async () => {
  const own = login('own', 4);
  signIn(['a', own]);
  render(<InboxCountsHost />);
  await pass(1500);
  expect(badge()).toBe(4);
  expect(own.client.getEmails).not.toHaveBeenCalled();
});

it('brings counts kept from before a reload up to date', async () => {
  const own = login('own', 4);
  signIn(['a', own]);
  useEmailStore.setState({ mailboxes: inbox(1), mailboxSyncStates: { own: 's1' } });
  render(<InboxCountsHost />);
  await pass(1500);
  expect(badge()).toBe(4);
});

it('waits for the load that the sign-in started', async () => {
  const own = login('own', 4);
  signIn(['a', own]);
  let loaded = (_brought: boolean) => {};
  const signInLoad = runInitialDataLoad(own.client, () => new Promise((resolve) => { loaded = resolve; }));
  render(<InboxCountsHost />);
  await pass(5000);
  useEmailStore.setState({ mailboxes: inbox(4), mailboxSyncStates: { own: 's4' } });
  loaded(true);
  await signInLoad;
  await pass(1000);
  expect(badge()).toBe(4);
  expect(own.client.getAllMailboxesWithState).not.toHaveBeenCalled();
});

it('tries once more when the first read fails', async () => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
  const own = login('own', 4);
  signIn(['a', own]);
  vi.mocked(own.client.getAllMailboxesWithState).mockRejectedValueOnce(new TypeError('Failed to fetch'));
  render(<InboxCountsHost />);
  await pass(1500);
  expect(badge()).toBe(0);
  await pass(10_000);
  expect(badge()).toBe(4);
  await pass(60_000);
  expect(own.client.getAllMailboxesWithState).toHaveBeenCalledTimes(2);
});

it('follows a pushed change of the own inbox', async () => {
  const own = login('own', 4);
  signIn(['a', own]);
  render(<InboxCountsHost />);
  await pass(1500);
  own.server.unread = 5;
  own.changed('active');
  await pass(0);
  expect(badge()).toBe(5);
});

it('follows another signed-in account', async () => {
  const [own, other] = [login('own', 4), login('other', 2)];
  signIn(['a', own], ['b', other]);
  render(<InboxCountsHost />);
  await pass(1500);
  expect(badge()).toBe(6);
  other.server.unread = 3;
  other.changed('background');
  await pass(2000);
  expect(badge()).toBe(7);
});

it('leaves the folders to the mail view while there is one', async () => {
  const own = login('own', 4);
  signIn(['a', own]);
  render(<InboxCountsHost />);
  const mail = renderHook(() => useMailDuty(true));
  await pass(1500);
  own.changed('active');
  await pass(0);
  expect(own.client.getAllMailboxesWithState).not.toHaveBeenCalled();
  mail.unmount();
});

it('reads nothing again on the way from Mail to another page', async () => {
  const own = login('own', 4);
  signIn(['a', own]);
  const mail = renderHook(() => useMailDuty(true));
  render(<InboxCountsHost />);
  await act(() => useEmailStore.getState().fetchMailboxes(own.client));
  mail.unmount();
  await pass(1500);
  expect(own.client.getAllMailboxesWithState).toHaveBeenCalledTimes(1);
});
