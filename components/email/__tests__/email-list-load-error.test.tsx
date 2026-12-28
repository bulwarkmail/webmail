import React from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { JMAPClient } from '@/lib/jmap/client';
import { useEmailStore } from '@/stores/email-store';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { EmailList } from '../email-list';

vi.mock('next-intl', () => ({
  useTranslations: (ns?: string) => (key: string, values?: Record<string, unknown>) => {
    const full = ns ? `${ns}.${key}` : key;
    return values ? `${full} ${JSON.stringify(values)}` : full;
  },
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date | string) => String(d),
    relativeTime: (d: Date | string) => String(d),
    number: (n: number) => String(n),
  }),
}));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/hooks/use-email-drag', () => ({ useEmailDrag: () => ({ dragHandlers: {}, isDragging: false }) }));
vi.mock('@/components/ui/avatar', () => ({ Avatar: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ stalwartFeaturesEnabled: false, isLoading: false }) }));

const initialAccounts = useAccountStore.getState();
const initialEmail = useEmailStore.getState();
const initialAuth = useAuthStore.getState();

function mailbox(id: string, name: string, role: string): Mailbox {
  return {
    id, name, role, accountId: 'c', totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
  } as Mailbox;
}

const sampleEmail = {
  id: 'm1', threadId: 't1', blobId: 'b1', mailboxIds: { inbox: true }, keywords: {}, subject: 'Hello',
  receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'someone@example.org' }], size: 1, hasAttachment: false,
} as Email;

beforeEach(() => {
  const client = JMAPClient.withBearer('https://list.example.invalid', 'synthetic', 'someone@example.org');
  Object.assign(client, { apiUrl: 'https://list.example.invalid/jmap', accountId: 'c' });
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ methodResponses: [] }))));
  useAuthStore.setState({ activeAccountId: 'acc', client, getClientForAccount: () => client } as never);
  useEmailStore.setState(initialEmail, true);
});

afterEach(() => {
  useAuthStore.setState(initialAuth, true);
  useAccountStore.setState(initialAccounts, true);
  useEmailStore.setState(initialEmail, true);
  vi.unstubAllGlobals();
});

describe('EmailList load error state (#2104)', () => {
  it('shows an error state with Retry instead of an empty-folder message when a normal load fails', () => {
    const onRetry = vi.fn();
    useEmailStore.setState({
      emails: [],
      mailboxes: [mailbox('inbox', 'Inbox', 'inbox')],
      selectedMailbox: 'inbox',
      listError: 'Rate limited',
      error: 'Rate limited',
    });

    render(<EmailList emails={[]} onRetry={onRetry} />);

    expect(screen.getByTestId('email-list-error')).toBeTruthy();
    expect(screen.getByText('notifications.error_loading')).toBeTruthy();
    expect(screen.getByText('Rate limited')).toBeTruthy();
    expect(screen.queryByText('email_list.no_emails_description')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('keeps existing rows and shows a retry banner when a background load fails', () => {
    const onRetry = vi.fn();
    useEmailStore.setState({
      emails: [sampleEmail],
      mailboxes: [mailbox('inbox', 'Inbox', 'inbox')],
      selectedMailbox: 'inbox',
      totalEmails: 1,
      listError: 'Rate limited',
      error: 'Rate limited',
    });

    render(<EmailList emails={[sampleEmail]} onRetry={onRetry} />);

    expect(screen.getByTestId('email-list-error-banner')).toBeTruthy();
    expect(screen.getByText('notifications.error_loading')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('names the accounts the unified inbox could not load, with a way to try again', () => {
    const onRetry = vi.fn();
    useAccountStore.setState({ accounts: [{ id: 'login-b', label: 'Work', email: 'b@example.org' }] as never });
    useEmailStore.setState({
      emails: [sampleEmail],
      // Another server's account with the same id as the shared mailbox.
      mailboxes: [{ ...mailbox('inbox', 'Inbox', 'inbox'), accountId: 'team', accountName: 'Mine' }],
      accountSharedMailboxes: { 'login-b': [{ ...mailbox('team:inbox', 'Inbox', 'inbox'), isShared: true, accountId: 'team', accountName: 'Support' }] },
      isUnifiedView: true,
      unifiedRole: 'inbox',
      unifiedErrors: new Map([['login-b', 'Timeout'], ['login-b/team', 'Timeout']]),
    });

    const { rerender } = render(<EmailList emails={[sampleEmail]} onRetry={onRetry} />);
    expect(screen.getByTestId('email-list-missing-accounts').textContent).toContain('Work and Support');
    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));
    expect(onRetry).toHaveBeenCalledTimes(1);

    act(() => useEmailStore.setState({ unifiedErrors: new Map() }));
    rerender(<EmailList emails={[sampleEmail]} onRetry={onRetry} />);
    expect(screen.queryByTestId('email-list-missing-accounts')).toBeNull();
  });

  it('does not show the list load error when only a non-list mutation error is set', () => {
    useEmailStore.setState({
      emails: [],
      mailboxes: [mailbox('inbox', 'Inbox', 'inbox')],
      selectedMailbox: 'inbox',
      error: 'Failed to delete email',
      listError: null,
    });

    render(<EmailList emails={[]} />);

    expect(screen.queryByTestId('email-list-error')).toBeNull();
    expect(screen.getByText('email_list.no_emails_description')).toBeTruthy();
  });

  it('falls back to reloading via store when onRetry prop is not passed', () => {
    const fetchEmails = vi.fn().mockResolvedValue(undefined);
    useEmailStore.setState({
      emails: [],
      mailboxes: [mailbox('inbox', 'Inbox', 'inbox')],
      selectedMailbox: 'inbox',
      listError: 'Rate limited',
      fetchEmails,
    });

    render(<EmailList emails={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'errors.retry' }));

    expect(fetchEmails).toHaveBeenCalledWith(useAuthStore.getState().client, 'inbox', undefined);
  });

  it('sets listError for normal and background fetchEmails failures and clears it on success or navigation', async () => {
    const failingClient = {
      getAccountId: () => 'c',
      getEmails: vi.fn().mockRejectedValueOnce(new Error('Too many requests')),
      getMaxObjectsInGet: () => 500,
    } as never;

    useEmailStore.setState({
      emails: [sampleEmail],
      mailboxes: [mailbox('inbox', 'Inbox', 'inbox'), mailbox('sent', 'Sent', 'sent')],
      selectedMailbox: 'inbox',
    });

    await useEmailStore.getState().fetchEmails(failingClient, 'inbox', { background: true });
    expect(useEmailStore.getState().emails).toEqual([sampleEmail]);
    expect(useEmailStore.getState().listError).toBe('Too many requests');

    await useEmailStore.getState().fetchEmails(
      {
        getAccountId: () => 'c',
        getEmails: vi.fn().mockRejectedValueOnce(new Error('Still paused')),
        getMaxObjectsInGet: () => 500,
        keepsServerTextOrder: () => false,
      } as never,
      'inbox',
    );
    expect(useEmailStore.getState().emails).toEqual([]);
    expect(useEmailStore.getState().listError).toBe('Still paused');

    useEmailStore.getState().selectMailbox('sent');
    expect(useEmailStore.getState().listError).toBeNull();

    await useEmailStore.getState().fetchEmails(
      {
        getAccountId: () => 'c',
        getEmails: vi.fn().mockRejectedValueOnce(new Error('Sent paused')),
        getMaxObjectsInGet: () => 500,
        keepsServerTextOrder: () => false,
      } as never,
      'sent',
    );
    expect(useEmailStore.getState().listError).toBe('Sent paused');

    await useEmailStore.getState().fetchEmails(
      {
        getAccountId: () => 'c',
        getEmails: vi.fn().mockResolvedValueOnce({ emails: [sampleEmail], hasMore: false, total: 1 }),
        getMaxObjectsInGet: () => 500,
        keepsServerTextOrder: () => false,
      } as never,
      'sent',
    );
    expect(useEmailStore.getState().listError).toBeNull();
    expect(useEmailStore.getState().emails).toEqual([sampleEmail]);
  });

  it('tracks listError on initial fetchMailboxes failure only, and on search/scheduled failures', async () => {
    await useEmailStore.getState().fetchMailboxes({
      getAllMailboxesWithState: vi.fn().mockRejectedValueOnce(new Error('Mailbox 429')),
    } as never);
    expect(useEmailStore.getState().listError).toBe('Mailbox 429');

    useEmailStore.setState({
      mailboxes: [mailbox('inbox', 'Inbox', 'inbox')],
      listError: null,
    });
    await useEmailStore.getState().fetchMailboxes({
      getAllMailboxesWithState: vi.fn().mockRejectedValueOnce(new Error('Background 429')),
    } as never);
    expect(useEmailStore.getState().listError).toBeNull();

    await useEmailStore.getState().fetchScheduledEmails({
      getAccountId: () => 'c',
      getScheduledEmails: vi.fn().mockRejectedValueOnce(new Error('Scheduled 429')),
    } as never);
    expect(useEmailStore.getState().listError).toBe('Scheduled 429');

    useEmailStore.getState().setScheduledView(false);
    expect(useEmailStore.getState().listError).toBeNull();

    useEmailStore.setState({ searchMailboxId: 'inbox' });
    await useEmailStore.getState().searchEmails(
      {
        getAccountId: () => 'c',
        searchEmails: vi.fn().mockRejectedValueOnce(new Error('Search 429')),
      } as never,
      'invoice',
    );
    expect(useEmailStore.getState().listError).toBe('Search 429');
  });
});
