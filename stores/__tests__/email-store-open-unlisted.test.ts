import { beforeEach, describe, expect, it } from 'vitest';
import { makeClientDouble, type ClientDouble } from '@/lib/__tests__/helpers/client-double';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';

// The open message can be further down than the pages of the list loaded: a
// link opened it. What is done to it goes to its account all the same.

const mailbox = (id: string, role: string, account = 'own') => ({
  id: account === 'team' ? `team:${id}` : id, originalId: id, name: role, role, accountId: account, isShared: account === 'team',
  sortOrder: 0, totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9, isSubscribed: true,
}) as Mailbox;
const message = (id: string, extra: Partial<Email> = {}) => ({
  id, threadId: `t-${id}`, subject: id, receivedAt: '2026-11-11T10:00:00Z', keywords: {}, mailboxIds: { a: true },
  from: [{ email: 'sam@example.org' }], to: [{ email: 'me@example.org' }], size: 10, ...extra,
}) as unknown as Email;

let client: ClientDouble;
const state = () => useEmailStore.getState();
beforeEach(() => {
  client = makeClientDouble({ getAccountId: () => 'own' });
  useAuthStore.setState({
    isAuthenticated: true, client, activeAccountId: 'me',
    getClientForAccount: ((id: string) => (id === 'me' ? client : undefined)) as never,
    getAllConnectedClients: (() => new Map([['me', client]])) as never,
  });
  useEmailStore.setState({
    ...useEmailStore.getInitialState(), selectedMailbox: 'team:a', emails: [message('m2')], selectedEmail: message('m1'),
    mailboxes: [mailbox('a', 'inbox'), mailbox('c', 'archive'), mailbox('a', 'inbox', 'team'), mailbox('c', 'archive', 'team')],
  }, true);
});

describe('the open message while the list does not hold it', () => {
  it('is marked read', async () => {
    expect(await state().markAsRead(client, 'm1', true, 'm1')).toBe(true);
    expect(client.markAsRead).toHaveBeenCalledWith('m1', true, 'team');
    expect(state().selectedEmail?.keywords.$seen).toBe(true);
  });

  it('is starred', async () => {
    expect(await state().toggleStar(client, 'm1', 'm1')).toBe(true);
    expect(client.toggleStar).toHaveBeenCalledWith('m1', true, 'team');
    expect(state().selectedEmail?.keywords.$flagged).toBe(true);
  });

  it('is moved', async () => {
    expect(await state().moveToMailboxCrossAware(client, 'm1', 'team:c', 'm1')).toBe(true);
    expect(client.moveEmail).toHaveBeenCalledWith('m1', 'c', 'team');
    expect(state().selectedEmail).toBeNull();
    expect(state().emails.map((email) => email.id)).toEqual(['m2']);
  });

  it('is moved from where it is, whatever folder is open', async () => {
    const open = message('m1', { sourceClientAccountId: 'me', sourceAccountId: 'team' });
    useEmailStore.setState({ selectedMailbox: 'a', selectedEmail: open });
    expect(await state().moveToMailboxCrossAware(client, 'm1', 'team:c', 'me/team:m1')).toBe(true);
    expect(client.batchMoveEmails).toHaveBeenCalledWith(['m1'], 'c', 'team');
    expect(state().selectedEmail).toBeNull();
  });
});
