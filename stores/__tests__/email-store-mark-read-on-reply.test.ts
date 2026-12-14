import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { JMAPClient } from '@/lib/jmap/client';

// #1756: with "Mark as read: Never", a message replied to or forwarded kept
// $answered / $forwarded but stayed unread. "Mark as read after replying or
// forwarding" (on by default) sets $seen in the same Email/set, and the list row
// and the folder's unread count follow.

function mailbox(id: string, role: string, unread: number): Mailbox {
  return { id, originalId: id, name: id, role, accountId: 'acc', isShared: false, sortOrder: 0, totalEmails: 5, unreadEmails: unread, totalThreads: 5, unreadThreads: unread, isSubscribed: true } as Mailbox;
}

function makeClient() {
  return {
    getAccountId: () => 'acc',
    getThread: vi.fn().mockResolvedValue(null),
    setKeyword: vi.fn().mockResolvedValue(undefined),
    batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
  } as unknown as IJMAPClient & { setKeyword: ReturnType<typeof vi.fn>; batchUpdateKeywords: ReturnType<typeof vi.fn> };
}

const unreadRow = {
  id: 'm1', threadId: 't1', subject: 'Hi', receivedAt: '2026-11-17T10:00:00Z',
  keywords: {}, mailboxIds: { inbox: true },
} as unknown as Email;

describe('marking a replied or forwarded message read (#1756)', () => {
  const originalAuth = useAuthStore.getState();
  const originalSettings = useSettingsStore.getState();
  const originalEmail = useEmailStore.getState();
  let client: ReturnType<typeof makeClient>;

  beforeEach(() => {
    client = makeClient();
    useAuthStore.setState({ activeAccountId: 'login-a', client: client as never } as never);
    useSettingsStore.setState({ markReadOnReply: true, markAsReadDelay: -1 } as never);
    useEmailStore.setState({
      isUnifiedView: false, viewingAccountId: null, selectedMailbox: 'inbox',
      mailboxes: [mailbox('inbox', 'inbox', 3)],
      accountMailboxes: {},
      emails: [unreadRow], selectedEmail: null, selectedEmailKeys: new Set(),
      processingReadStatus: new Set(),
      threadEmailsCache: new Map(), expandedThreadIds: new Set(),
    } as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState(originalAuth, true);
    useSettingsStore.setState(originalSettings, true);
    useEmailStore.setState(originalEmail, true);
  });

  it.each(['$answered', '$forwarded'])('sets %s and $seen in one Email/set and counts the message read', async (keyword) => {
    await useEmailStore.getState().markEmailKeyword(client, 'm1', keyword);

    expect(client.setKeyword).not.toHaveBeenCalled();
    expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
    expect(client.batchUpdateKeywords).toHaveBeenCalledWith(['m1'], { [`keywords/${keyword}`]: true, 'keywords/$seen': true }, 'acc');

    const state = useEmailStore.getState();
    expect(state.emails[0].keywords).toEqual({ [keyword]: true, $seen: true });
    expect(state.mailboxes[0].unreadEmails).toBe(2);
  });

  it('still marks a message replied whose id another account listed shares, without touching the rows', async () => {
    const namesake = { ...unreadRow, sourceClientAccountId: 'login-b', sourceAccountId: 'other' } as Email;
    useEmailStore.setState({ emails: [unreadRow, namesake] });

    await useEmailStore.getState().markEmailKeyword(client, 'm1', '$answered');

    expect(client.batchUpdateKeywords).toHaveBeenCalledTimes(1);
    expect(client.batchUpdateKeywords.mock.calls[0].slice(0, 2)).toEqual([['m1'], { 'keywords/$answered': true, 'keywords/$seen': true }]);
    expect(client.getThread).not.toHaveBeenCalled();
    expect(useEmailStore.getState().emails.map((row) => row.keywords)).toEqual([{}, {}]);
  });

  it('leaves the message unread when the setting is off', async () => {
    useSettingsStore.setState({ markReadOnReply: false } as never);
    const earlier = { ...unreadRow, id: 'older', receivedAt: '2026-11-17T09:00:00Z' };
    useEmailStore.setState({ emails: [unreadRow, earlier] });

    await useEmailStore.getState().markEmailKeyword(client, 'm1', '$answered');

    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    expect(client.getThread).not.toHaveBeenCalled();
    expect(client.setKeyword).toHaveBeenCalledExactlyOnceWith('m1', '$answered', undefined);
    const state = useEmailStore.getState();
    expect(state.emails.map(row => row.keywords)).toEqual([{}, {}]);
    expect(state.mailboxes[0].unreadEmails).toBe(3);
  });

  it('does not read a message for a sent read receipt', async () => {
    await useEmailStore.getState().markEmailKeyword(client, 'm1', '$mdnsent');

    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    expect(client.setKeyword).toHaveBeenCalledWith('m1', '$mdnsent', undefined);
    expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(3);
  });

  it('does not count an already read message again', async () => {
    useEmailStore.setState({ emails: [{ ...unreadRow, keywords: { $seen: true } }] } as never);

    await useEmailStore.getState().markEmailKeyword(client, 'm1', '$answered');

    expect(useEmailStore.getState().mailboxes[0].unreadEmails).toBe(3);
    expect(useEmailStore.getState().emails[0].keywords).toEqual({ $seen: true, $answered: true });
  });

  it.each(['$answered', '$forwarded'])('sets %s and reads the earlier conversation messages in one Email/set on the owning account (#2005)', async (keyword) => {
    const owner = new JMAPClient('https://owner.example.test', 'owner@example.test', 'pass');
    Object.assign(owner, { apiUrl: 'https://owner.example.test/api', accountId: 'acc' });
    const source = { clientAccountId: 'login-b', accountId: 'shared' };
    const stamp = { sourceClientAccountId: 'login-b', sourceAccountId: 'shared' };
    const namesake = { ...unreadRow, sourceClientAccountId: 'login-a', sourceAccountId: 'acc' };
    const answered = { ...unreadRow, mailboxIds: { 'shared:inbox': true } };
    const older = { ...answered, id: 'older', receivedAt: '2026-11-17T09:00:00Z' };
    const sameTime = { ...answered, id: 'same-time' };
    const newer = { ...answered, id: 'newer', receivedAt: '2026-11-17T11:00:00Z' };
    const trash = { ...older, id: 'deleted', mailboxIds: { 'shared:inbox': true, 'shared:removed': true } };
    const spam = { ...older, id: 'spam', mailboxIds: { 'shared:held': true } };
    const alreadyRead = { ...older, id: 'read', keywords: { $seen: true } };
    const unrelated = { ...older, id: 'unrelated', threadId: 'elsewhere' };
    const thread = [answered, older, sameTime, newer, trash, spam, alreadyRead];
    const ownerFolders = [mailbox('inbox', 'inbox', 5), mailbox('removed', 'trash', 1), mailbox('held', 'junk', 1)]
      .map((folder) => ({ ...folder, id: `shared:${folder.id}`, accountId: 'shared', isShared: true }));
    useAuthStore.setState({ getClientForAccount: (login) => login === 'login-b' ? owner : undefined });
    useEmailStore.setState({
      isUnifiedView: true,
      emails: [namesake, { ...older, ...stamp }, { ...answered, ...stamp }, { ...newer, ...stamp }],
      accountMailboxes: { 'login-b': ownerFolders },
      threadEmailsCache: new Map([
        ['login-b/shared:t1', thread.map((row) => ({ ...row, ...stamp }))],
        ['login-a/acc:t1', [namesake]],
      ]),
    });
    const getThread = vi.spyOn(owner, 'getThread').mockResolvedValue({ id: 't1', emailIds: thread.map((row) => row.id) });
    const getSomeEmails = vi.spyOn(owner, 'getSomeEmails').mockResolvedValue([...thread.slice(1), unrelated]);
    const calls: unknown[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (_url, init) => {
      const { methodCalls } = JSON.parse(String(init?.body));
      calls.push(...methodCalls);
      return new Response(JSON.stringify({ methodResponses: [['Email/set', { updated: {} }, '0']] }));
    });

    await useEmailStore.getState().markEmailKeyword(client, 'm1', keyword, source);

    expect(calls).toEqual([['Email/set', { accountId: 'shared', update: {
      m1: { [`keywords/${keyword}`]: true, 'keywords/$seen': true },
      older: { 'keywords/$seen': true },
      'same-time': { 'keywords/$seen': true },
    } }, '0']]);
    expect(getThread).toHaveBeenCalledExactlyOnceWith('t1', 'shared');
    expect(getSomeEmails).toHaveBeenCalledExactlyOnceWith(thread.slice(1).map((row) => row.id), 'shared');
    expect(client.batchUpdateKeywords).not.toHaveBeenCalled();
    const state = useEmailStore.getState();
    expect(state.emails.map((row) => Boolean(row.keywords.$seen))).toEqual([false, true, true, false]);
    expect(state.mailboxes[0].unreadEmails).toBe(3);
    expect(state.accountMailboxes['login-b'].map((folder) => folder.unreadEmails)).toEqual([2, 1, 1]);
    expect(state.threadEmailsCache.get('login-a/acc:t1')?.[0].keywords).toEqual({});
    expect(state.threadEmailsCache.get('login-b/shared:t1')?.map((row) => row.keywords)).toEqual([
      { [keyword]: true, $seen: true }, { $seen: true }, { $seen: true }, {}, {}, {}, { $seen: true },
    ]);
  });
});
