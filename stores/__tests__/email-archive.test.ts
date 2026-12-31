import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useAuthStore } from '../auth-store';
import { useEmailStore } from '../email-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { makeEmail, makeMailbox } from './helpers/mail-rows';

const threadEmail = (id: string, threadId: string, mailboxId: string) => makeEmail({ id, threadId, mailboxIds: { [mailboxId]: true } });

describe('email-store archive thread behavior', () => {
  beforeEach(() => {
    const inbox = makeMailbox({ id: 'shared-inbox', role: 'inbox', isShared: true, accountId: 'shared-account', originalId: 'server-inbox' });
    const archive = makeMailbox({ id: 'archive-local', role: 'archive', accountId: 'shared-account', originalId: 'server-archive' });
    const threadEmailA = threadEmail('email-1', 'thread-1', 'shared-inbox');
    const threadEmailB = threadEmail('email-2', 'thread-1', 'shared-inbox');
    const otherEmail = threadEmail('email-3', 'thread-2', 'shared-inbox');

    useEmailStore.setState({
      emails: [threadEmailA, threadEmailB, otherEmail],
      mailboxes: [inbox, archive],
      selectedMailbox: 'shared-inbox',
      selectedEmail: threadEmailA,
      selectedEmailKeys: new Set(['email-1', 'email-2']),
      expandedThreadIds: new Set(['thread-1']),
      threadEmailsCache: new Map([['thread-1', [threadEmailA, threadEmailB]]]),
      error: null,
    });
  });

  it("archives the thread's messages in the folder and removes cached thread state", async () => {
    const client = {
      getThread: vi.fn().mockResolvedValue({ id: 'thread-1', emailIds: ['email-1', 'email-2'] }),
      getEmailFields: vi.fn().mockResolvedValue([
        { id: 'email-1', mailboxIds: { 'server-inbox': true } },
        { id: 'email-2', mailboxIds: { 'server-inbox': true } },
      ]),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;

    await useEmailStore.getState().moveThreadToMailbox(client, 'email-1', 'archive-local');

    expect(client.getThread).toHaveBeenCalledWith('thread-1', 'shared-account');
    expect(client.batchMoveEmails).toHaveBeenCalledWith(['email-1', 'email-2'], 'server-archive', 'shared-account');

    const state = useEmailStore.getState();
    expect(state.emails.map(email => email.id)).toEqual(['email-3']);
    expect(state.selectedEmail?.id).toBe('email-3');
    expect(Array.from(state.selectedEmailKeys)).toEqual([]);
    expect(state.expandedThreadIds.has('thread-1')).toBe(false);
    expect(state.threadEmailsCache.has('thread-1')).toBe(false);
  });

  // Your own reply in Sent belongs to the conversation, but archiving the
  // Inbox copy leaves it in Sent, as Delete, Move and Spam do.
  it("leaves the conversation's message in Sent where it is", async () => {
    const client = {
      getThread: vi.fn().mockResolvedValue({ id: 'thread-1', emailIds: ['email-1', 'email-2', 'sent-1'] }),
      getEmailFields: vi.fn().mockResolvedValue([
        { id: 'email-1', mailboxIds: { 'server-inbox': true } },
        { id: 'email-2', mailboxIds: { 'server-inbox': true } },
        { id: 'sent-1', mailboxIds: { 'server-sent': true } },
      ]),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;

    await useEmailStore.getState().moveThreadToMailbox(client, 'email-1', 'archive-local');

    expect(client.batchMoveEmails).toHaveBeenCalledWith(['email-1', 'email-2'], 'server-archive', 'shared-account');
  });

  it('tells Undo where the archived messages were, and Undo puts them back', async () => {
    const client = {
      getThread: vi.fn().mockResolvedValue({ id: 'thread-1', emailIds: ['email-1', 'email-2', 'sent-1'] }),
      getEmailFields: vi.fn().mockResolvedValue([
        { id: 'email-1', mailboxIds: { 'server-inbox': true }, keywords: { $seen: true } },
        { id: 'email-2', mailboxIds: { 'server-inbox': true, 'server-work': true }, keywords: {} },
        { id: 'sent-1', mailboxIds: { 'server-sent': true }, keywords: { $seen: true } },
      ]),
      batchMoveEmails: vi.fn().mockResolvedValue(undefined),
      restoreEmails: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;
    const onMoved = vi.fn();
    useAuthStore.setState({ client });
    useEmailStore.setState({ refreshCurrentMailbox: vi.fn().mockResolvedValue(undefined), fetchMailboxes: vi.fn().mockResolvedValue(undefined) });

    await useEmailStore.getState().moveThreadToMailbox(client, 'email-1', 'archive-local', undefined, onMoved);

    expect(onMoved).toHaveBeenCalledTimes(1);
    const [batches] = onMoved.mock.calls[0];
    expect(batches).toEqual([expect.objectContaining({ client, accountId: 'shared-account', points: [
      { id: 'email-1', mailboxIds: { 'server-inbox': true }, seen: true },
      { id: 'email-2', mailboxIds: { 'server-inbox': true, 'server-work': true }, seen: false },
    ] })]);
    expect(Object.keys(batches[0].messages)).toEqual(['email-1', 'email-2']);

    await useEmailStore.getState().restoreEmails(client, batches);
    expect(client.restoreEmails).toHaveBeenCalledWith(batches[0].points, 'shared-account');
    expect(useEmailStore.getState().refreshCurrentMailbox).toHaveBeenCalledWith(client);
  });
});