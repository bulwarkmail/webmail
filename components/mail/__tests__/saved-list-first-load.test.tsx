import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { makeClientDouble } from '@/lib/__tests__/helpers/client-double';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { originOf } from '@/lib/mail-origin';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { bootEmailSnapshot } from '@/stores/email/snapshot';

vi.mock('@/components/mail/mail-reader', () => ({ preloadEmailViewer: () => {} }));
const { useMailDataSync } = await import('../use-mail-data-sync');

// The list put back at the start says where its messages are from as soon as the
// login has a client, also when nothing changed since and it isn't read again.

const initial = { auth: useAuthStore.getState(), email: useEmailStore.getState() };
afterEach(() => {
  localStorage.clear();
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
});

it('a saved list that is not read again says where its messages are from', async () => {
  const inbox = { id: 'inbox', name: 'Inbox', role: 'inbox', isShared: false } as Mailbox;
  const saved = { id: 'm1', threadId: 't1', receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { inbox: true } } as unknown as Email;
  localStorage.setItem('auth-storage', JSON.stringify({ state: { isAuthenticated: true, activeAccountId: 'me' } }));
  localStorage.setItem('email-snapshot', JSON.stringify({
    v: 4, account: 'me', mailboxes: [inbox], selectedMailbox: 'inbox', emails: [saved], totalEmails: 1, hasMoreEmails: false,
    emailListSync: { state: 's1', accountId: 'own', mailboxId: 'inbox' },
  }));
  bootEmailSnapshot(useEmailStore);
  expect(useEmailStore.getState().emails.map((email) => originOf(email))).toEqual([undefined]);

  const client = makeClientDouble({ getAccountId: () => 'own', isPushStreamLive: () => true, getKnownState: () => 's1' });
  useAuthStore.setState({ client, activeAccountId: 'me', isAuthenticated: true, getClientForAccount: (() => client) as never, getAllConnectedClients: (() => new Map([['me', client]])) as never });
  const { unmount } = renderHook(() => useMailDataSync({
    activeAccountId: 'me', buildPopulatedUnifiedAccounts: async () => [], client, connectedAccountsSignature: 'me', emails: [], enableUnifiedMailbox: false,
    includeGroupInUnified: false, isAuthenticated: true, isEmbedded: false, mailboxes: [inbox], onDuty: true, showCrossAll: false, showCrossStarred: false,
    showCrossUnread: false, unifiedCrossAccount: false, unifiedExclusions: '[]',
  }));
  await act(async () => { await new Promise((resolve) => setTimeout(resolve, 20)); });
  unmount();

  expect(client.getEmails).not.toHaveBeenCalled();
  expect(useEmailStore.getState().emails.map((email) => originOf(email)?.account)).toEqual(['own']);
});
