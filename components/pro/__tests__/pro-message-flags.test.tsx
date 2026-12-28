import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Email } from '@/lib/jmap/types';

// One message on screen twice: in Mail and in a tab of its own, or in two tabs. A star or
// read state changed in one showed the old state in the other until it was opened again.

vi.mock('@/components/email/email-viewer', () => ({
  EmailViewer: ({ email, onToggleStar }: { email: Email | null; onToggleStar?: () => void }) => (
    <button data-testid="reader" onClick={onToggleStar}>{Object.keys(email?.keywords ?? {}).filter((key) => email!.keywords![key]).sort().join(' ') || (email ? 'none' : 'loading')}</button>
  ),
}));

import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { announceMessageFlags } from '@/lib/pro-message-flags';
const { ProEmailTabBody } = await import('../pro-email-tab-body');

const ACCOUNT = 'own';
const mail = (keywords: Record<string, boolean> = {}): Email => ({
  id: 'm1', threadId: 't1', subject: 'Offer', receivedAt: '2026-12-01T10:00:00Z', keywords, mailboxIds: { in: true },
  from: [{ email: 'sam@example.org' }], to: [], preview: '', hasAttachment: false, size: 1,
}) as unknown as Email;
const client = {
  getAccountId: () => ACCOUNT,
  getUsername: () => 'a@example.org',
  getServerUrl: () => 'https://mail.example',
  getEmail: vi.fn(async () => mail()),
  getEmailFields: vi.fn(async () => []),
  toggleStar: vi.fn(async () => {}),
  getMailboxes: vi.fn(async () => []), getThread: vi.fn(async () => null),
  supportsFiles: () => false,
};
const original = { auth: useAuthStore.getState(), email: useEmailStore.getState() };

beforeEach(() => {
  vi.clearAllMocks();
  useAuthStore.setState({ activeAccountId: 'login-a', client: client as never, isAuthenticated: true, getClientForAccount: ((id: string) => (id === 'login-a' ? client : undefined)) as never });
  useEmailStore.setState({
    isUnifiedView: false, viewingAccountId: null, selectedKeyword: null, searchQuery: '', accountMailboxes: {}, selectedMailbox: 'in',
    mailboxes: [{ id: 'in', originalId: 'in', name: 'Inbox', role: 'inbox', accountId: ACCOUNT, isShared: false }] as never,
    emails: [mail()], selectedEmail: null, selectedEmailKeys: new Set(), threadEmailsCache: new Map(), processingReadStatus: new Set(),
  } as never);
});
afterEach(() => {
  cleanup();
  useAuthStore.setState(original.auth);
  useEmailStore.setState(original.email);
});

const open = async (count = 1) => {
  render(<>{Array.from({ length: count }, (_, i) => <ProEmailTabBody key={i} tabId={`t${i}`} data={{ accountId: '', clientAccountId: 'login-a', emailId: 'm1', mailboxId: 'in', title: 'Offer' }} />)}</>);
  await waitFor(() => expect(screen.getAllByTestId('reader').map((el) => el.textContent)).toEqual(Array(count).fill('none')));
};
const shown = () => screen.getAllByTestId('reader').map((el) => el.textContent);

describe('a message on screen twice', () => {
  it('follows a star set in Mail', async () => {
    await open();
    act(() => useEmailStore.setState((s) => ({ emails: s.emails.map((e) => ({ ...e, keywords: { $flagged: true, $seen: true } })) })));
    expect(shown()).toEqual(['$flagged $seen']);
  });

  it('tells the other tab that shows it, and Mail\'s row', async () => {
    await open(2);
    await act(async () => { fireEvent.click(screen.getAllByTestId('reader')[0]); });
    await waitFor(() => expect(shown()).toEqual(['$flagged', '$flagged']));
    expect(useEmailStore.getState().emails[0].keywords?.$flagged).toBe(true);
    expect(client.toggleStar).toHaveBeenCalledTimes(1);
  });

  it('leaves another account\'s message with the same id alone', async () => {
    await open();
    act(() => announceMessageFlags({ login: 'login-b', accountId: ACCOUNT, emailId: 'm1', keywords: { $flagged: true } }, {}));
    act(() => announceMessageFlags({ login: 'login-a', accountId: 'group', emailId: 'm1', keywords: { $flagged: true } }, {}));
    act(() => useEmailStore.setState({ emails: [{ ...mail({ $flagged: true }), sourceClientAccountId: 'login-b', sourceAccountId: ACCOUNT } as Email] }));
    expect(shown()).toEqual(['none']);
  });
});
