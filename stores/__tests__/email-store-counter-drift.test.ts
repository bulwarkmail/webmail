import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { clearAllHooks, emailHooks } from '@/lib/plugin-hooks';
import { clearAllStores } from '@/lib/account-state-manager';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// The single-message and batch actions count messages out of and into
// folders the same way.

function folder(id: string, role: string | undefined, counts: Partial<Mailbox> = {}): Mailbox {
  return {
    id, name: id, role, sortOrder: 0,
    totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: {
      mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true,
      maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
    },
    isSubscribed: true, isShared: false,
    ...counts,
  } as Mailbox;
}

function row(id: string, mailboxIds: Record<string, boolean> = { inbox: true }, keywords: Record<string, boolean> = {}): Email {
  return {
    id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z',
    keywords, mailboxIds, from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email;
}

function makeClient() {
  return {
    getAccountId: () => 'me',
    getServerUrl: () => 'https://mail.example',
    moveEmail: vi.fn().mockResolvedValue(undefined),
    batchMoveEmails: vi.fn().mockResolvedValue(undefined),
    markAsSpam: vi.fn().mockResolvedValue(undefined),
    batchUpdateKeywords: vi.fn().mockResolvedValue(undefined),
    getMailboxes: vi.fn().mockResolvedValue([]),
    getEmails: vi.fn().mockResolvedValue({ emails: [], hasMore: false, total: 0 }),
  } as unknown as IJMAPClient;
}

const counters = (id: string) => {
  const mb = useEmailStore.getState().mailboxes.find((m) => m.id === id)!;
  return [mb.totalEmails, mb.unreadEmails, mb.totalThreads, mb.unreadThreads];
};

let client: ReturnType<typeof makeClient>;

function show(emails: Email[]) {
  useEmailStore.setState({
    emails,
    selectedEmail: null,
    selectedEmailKeys: new Set(),
    mailboxes: [
      folder('inbox', 'inbox', { totalEmails: 3, unreadEmails: 2, totalThreads: 3, unreadThreads: 2 }),
      folder('trash', 'trash', { totalEmails: 5, unreadEmails: 1, totalThreads: 5, unreadThreads: 1 }),
      folder('junk', 'junk', { totalEmails: 4, unreadEmails: 0, totalThreads: 4, unreadThreads: 0 }),
      folder('work', undefined, { totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1 }),
    ],
  });
}

beforeEach(() => {
  client = makeClient();
  useAuthStore.setState({
    activeAccountId: 'login-a', client,
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    getAllConnectedClients: () => new Map([['login-a', client]]),
  } as never);
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, emailKeywords: [] } as never);
  useEmailStore.setState({
    isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null,
    selectedKeyword: null, selectedKeywordAccountId: null, isScheduledView: false,
    selectedMailbox: 'inbox', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    processingReadStatus: new Set(), retainedInViewIds: new Set(), listOrder: [], tagCounts: {},
    threadEmailsCache: new Map(), expandedThreadIds: new Set(), accountMailboxes: {}, error: null,
  });
});

describe('a message already in the destination folder', () => {
  it('keeps that folder\'s count when moved there from another folder', async () => {
    show([row('e1', { inbox: true, work: true })]);
    await useEmailStore.getState().moveToMailbox(client, 'e1', 'work');
    expect(counters('inbox')).toEqual([2, 1, 2, 1]);
    expect(counters('work')).toEqual([1, 1, 1, 1]);
  });
});

describe('conversation counts', () => {
  it('a batch move counts the conversations out of the folder and into the destination', async () => {
    show([row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')]);
    await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
    expect(client.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'work', undefined);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e3']);
    expect(counters('inbox')).toEqual([1, 1, 1, 1]);
    expect(counters('work')).toEqual([3, 2, 3, 2]);
  });

  it('batch spam counts the conversations out of the folder and into Junk', async () => {
    const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')];
    show(rows);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0]), emailKeyFor(rows[1])]) });
    await useEmailStore.getState().batchMarkAsSpam(client, ['e1', 'e2']);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e3']);
    expect(counters('inbox')).toEqual([1, 1, 1, 1]);
    expect(counters('junk')).toEqual([6, 1, 6, 1]);
  });
});

describe('batch delete to Trash', () => {
  it('counts the messages into the Trash, as a single delete does', async () => {
    const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')];
    show(rows);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0]), emailKeyFor(rows[1])]) });
    await useEmailStore.getState().batchDelete(client);
    expect(client.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'trash', undefined, false);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e3']);
    expect(useEmailStore.getState().selectedEmailKeys.size).toBe(0);
    expect(counters('inbox')).toEqual([1, 1, 1, 1]);
    expect(counters('trash')).toEqual([7, 2, 7, 2]);
  });

  it('with "move to Trash and mark read" they arrive read', async () => {
    useSettingsStore.setState({ deleteAction: 'trash-and-read' } as never);
    const rows = [row('e1'), row('e3')];
    show(rows);
    useEmailStore.setState({ selectedEmailKeys: new Set(rows.map(emailKeyFor)) });
    await useEmailStore.getState().batchDelete(client);
    expect(counters('trash')).toEqual([7, 1, 7, 1]);
  });
});

describe('a conversation marked read', () => {
  function unfolded() {
    const listed = { ...row('e1', { inbox: true }, { '$label:work': true }), threadId: 't' };
    const sent = { ...row('s1', { sent: true }, { '$label:work': true }), threadId: 't' };
    show([listed]);
    useSettingsStore.setState({ emailKeywords: [{ id: 'work', label: 'Work', color: 'blue' }] } as never);
    useEmailStore.setState({
      mailboxes: [
        ...useEmailStore.getState().mailboxes,
        folder('sent', 'sent', { totalEmails: 2, unreadEmails: 1, totalThreads: 2, unreadThreads: 1 }),
      ],
      threadEmailsCache: new Map([[threadKeyFor(listed), [listed, sent]]]),
      tagCounts: { work: { total: 2, unread: 2 } },
    });
    (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn().mockResolvedValue(undefined);
    return threadKeyFor(listed);
  }

  it('counts every marked message out of the unread count of its folder and the tag badge', async () => {
    const key = unfolded();
    await useEmailStore.getState().markThreadAsRead(client, key);
    expect(counters('inbox')[1]).toBe(1);
    expect(counters('sent')[1]).toBe(0);
    expect(useEmailStore.getState().tagCounts.work).toEqual({ total: 2, unread: 0 });
  });

  it('stays in the Unread view until the view is opened again', async () => {
    const key = unfolded();
    useEmailStore.setState({ isUnifiedView: true, crossView: 'unread' });
    await useEmailStore.getState().markThreadAsRead(client, key);
    expect([...useEmailStore.getState().retainedInViewIds]).toEqual(['e1', 's1']);
  });

  it('tells plugins only about the messages the server marked', async () => {
    const key = unfolded();
    const refusal = Object.assign(new Error('read-only'), { jmapFailedIds: ['s1'] });
    (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn().mockRejectedValue(refusal);
    const after = vi.fn();
    emailHooks.onEmailReadStateChange.register('t', after);
    await useEmailStore.getState().markThreadAsRead(client, key);
    expect(after).toHaveBeenCalledWith({ emailIds: ['e1'], read: true });
  });
});

afterEach(() => clearAllHooks());

describe('marking a folder read while another login is browsed', () => {
  it('clears the unread count of that login’s folder, not the active login’s namesake', async () => {
    show([]);
    const other = { ...makeClient(), markMailboxAsRead: vi.fn().mockResolvedValue(3), getTagCounts: vi.fn().mockResolvedValue({}) } as unknown as IJMAPClient;
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' ? other : undefined),
    } as never);
    useEmailStore.setState({
      viewingAccountId: 'login-b',
      accountMailboxes: { 'login-b': [folder('inbox', 'inbox', { totalEmails: 9, unreadEmails: 3, totalThreads: 9, unreadThreads: 3 })] },
    });
    await useEmailStore.getState().markMailboxAsRead(client, 'inbox');
    const s = useEmailStore.getState();
    expect(s.accountMailboxes['login-b'][0].unreadEmails).toBe(0);
    expect(counters('inbox')).toEqual([3, 2, 3, 2]);
  });
});

describe('a conversation marked read while the login changes', () => {
  it('leaves the counts of the next login alone', async () => {
    let resolveWrite!: () => void;
    (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn(() => new Promise<void>((r) => { resolveWrite = r; }));
    const listed = { ...row('e1', { a: true }), threadId: 't' };
    const member = { ...row('e2', { a: true }), threadId: 't' };
    useEmailStore.setState({
      selectedMailbox: 'a', emails: [listed],
      threadEmailsCache: new Map([[threadKeyFor(listed), [listed, member]]]),
      mailboxes: [folder('a', 'inbox', { totalEmails: 5, unreadEmails: 5, totalThreads: 5, unreadThreads: 5 })],
    });
    const done = useEmailStore.getState().markThreadAsRead(client, threadKeyFor(listed));
    await vi.waitFor(() => expect(client.batchMarkAsRead).toHaveBeenCalled());
    // Login B, whose Inbox has the same id, takes over the stores.
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'login-b' } as never);
    useEmailStore.setState({ mailboxes: [folder('a', 'inbox', { totalEmails: 7, unreadEmails: 7, totalThreads: 7, unreadThreads: 7 })], emails: [] });
    resolveWrite();
    await done;
    expect(counters('a')).toEqual([7, 7, 7, 7]);
  });
});

describe('marking a folder read while the browsed login changes', () => {
  it('clears the folder of the login it was started in, not the namesake of the login browsed now', async () => {
    show([]);
    let finish!: (count: number) => void;
    const other = { ...makeClient(), markMailboxAsRead: vi.fn(() => new Promise<number>((r) => { finish = r; })), getTagCounts: vi.fn().mockResolvedValue({}) } as unknown as IJMAPClient;
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' || id === 'login-c' ? other : undefined),
    } as never);
    useEmailStore.setState({
      viewingAccountId: 'login-b',
      accountMailboxes: {
        'login-b': [folder('inbox', 'inbox', { totalEmails: 9, unreadEmails: 3, totalThreads: 9, unreadThreads: 3 })],
        'login-c': [folder('inbox', 'inbox', { totalEmails: 8, unreadEmails: 4, totalThreads: 8, unreadThreads: 4 })],
      },
    });
    const done = useEmailStore.getState().markMailboxAsRead(client, 'inbox');
    await vi.waitFor(() => expect(other.markMailboxAsRead).toHaveBeenCalled());
    useEmailStore.setState({ viewingAccountId: 'login-c' });
    finish(3);
    await done;
    const s = useEmailStore.getState();
    expect(s.accountMailboxes['login-b'][0].unreadEmails).toBe(0);
    expect(s.accountMailboxes['login-c'][0].unreadEmails).toBe(4);
  });
});

describe('conversations counted once', () => {
  it('a batch move of two messages of one conversation takes one conversation from the folder', async () => {
    show([{ ...row('e1'), threadId: 't' }, { ...row('e2'), threadId: 't' }, row('e3')]);
    await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
    expect(counters('inbox')).toEqual([1, 0, 2, 1]);
    expect(counters('work')).toEqual([3, 3, 2, 2]);
  });

  it('a conversation with two unread messages marked read is one unread conversation less', async () => {
    (client as unknown as Record<string, unknown>).batchMarkAsRead = vi.fn().mockResolvedValue(undefined);
    const listed = { ...row('e1', { inbox: true }), threadId: 't' };
    const member = { ...row('e2', { inbox: true }), threadId: 't' };
    show([listed]);
    useEmailStore.setState({ threadEmailsCache: new Map([[threadKeyFor(listed), [listed, member]]]) });
    await useEmailStore.getState().markThreadAsRead(client, threadKeyFor(listed));
    expect(counters('inbox')).toEqual([3, 0, 3, 1]);
  });
});

describe('an answer that arrives after an account switch', () => {
  // Login B shows a list and folders with the same ids as login A's.
  function switchToLoginB() {
    clearAllStores();
    useAuthStore.setState({ activeAccountId: 'login-b' } as never);
    const next = {
      emails: [row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')],
      mailboxes: [
        folder('inbox', 'inbox', { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
        folder('trash', 'trash', { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
        folder('junk', 'junk', { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
        folder('work', undefined, { totalEmails: 9, unreadEmails: 9, totalThreads: 9, unreadThreads: 9 }),
      ],
    };
    useEmailStore.setState(next);
    return next;
  }

  const cases: Array<[string, string, (c: IJMAPClient) => Promise<unknown>, unknown]> = [
    ['delete', 'moveToTrash', (c) => useEmailStore.getState().deleteEmail(c, 'e1'), undefined],
    ['mark as read', 'markAsRead', (c) => useEmailStore.getState().markAsRead(c, 'e1', true), undefined],
    ['star', 'toggleStar', (c) => useEmailStore.getState().toggleStar(c, 'e1'), undefined],
    ['move', 'moveEmail', (c) => useEmailStore.getState().moveToMailbox(c, 'e1', 'work'), undefined],
    ['spam', 'markAsSpam', (c) => useEmailStore.getState().markAsSpam(c, 'e1'), undefined],
    ['batch move', 'batchMoveEmails', (c) => useEmailStore.getState().moveEmailsToMailbox(c, ['e1', 'e3'], 'work'), undefined],
    ['batch delete', 'batchMoveEmails', (c) => {
      useEmailStore.setState({ selectedEmailKeys: new Set(['e1', 'e3']) });
      return useEmailStore.getState().batchDelete(c);
    }, undefined],
  ];

  it.each(cases)('%s leaves the list and folders of the next login alone', async (_name, method, start, answer) => {
    show([row('e1'), row('e2', { inbox: true }, { $seen: true }), row('e3')]);
    let finish!: (value: unknown) => void;
    (client as unknown as Record<string, unknown>)[method] = vi.fn(() => new Promise((r) => { finish = r; }));
    const done = start(client);
    await vi.waitFor(() => expect((client as unknown as Record<string, ReturnType<typeof vi.fn>>)[method]).toHaveBeenCalled());
    const next = switchToLoginB();
    finish(answer);
    await done.catch(() => {});
    const s = useEmailStore.getState();
    expect(s.emails).toBe(next.emails);
    expect(s.mailboxes).toBe(next.mailboxes);
  });

  it('a quota answer is not shown for the next login', async () => {
    let finish!: (value: unknown) => void;
    (client as unknown as Record<string, unknown>).getQuota = vi.fn(() => new Promise((r) => { finish = r; }));
    const done = useEmailStore.getState().fetchQuota(client);
    await vi.waitFor(() => expect(client.getQuota).toHaveBeenCalled());
    switchToLoginB();
    finish({ used: 1, total: 2 });
    await done;
    expect(useEmailStore.getState().quota).toBeNull();
  });
});

describe('emptying a folder while the browsed login changes', () => {
  it('clears the folder of the login it was started in, not the namesake of the login browsed now', async () => {
    show([]);
    let finish!: () => void;
    const other = { ...makeClient(), emptyMailbox: vi.fn(() => new Promise<void>((r) => { finish = r; })) } as unknown as IJMAPClient;
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' || id === 'login-c' ? other : undefined),
    } as never);
    useEmailStore.setState({
      viewingAccountId: 'login-b',
      accountMailboxes: {
        'login-b': [folder('junk', 'junk', { totalEmails: 3, unreadEmails: 3, totalThreads: 3, unreadThreads: 3 })],
        'login-c': [folder('junk', 'junk', { totalEmails: 4, unreadEmails: 4, totalThreads: 4, unreadThreads: 4 })],
      },
    });
    const done = useEmailStore.getState().emptyMailbox(client, 'junk');
    await vi.waitFor(() => expect(other.emptyMailbox).toHaveBeenCalled());
    const listOfC = [row('c1', { junk: true })];
    useEmailStore.setState({ viewingAccountId: 'login-c', selectedMailbox: 'junk', emails: listOfC });
    finish();
    await done;
    const s = useEmailStore.getState();
    expect(s.accountMailboxes['login-b'][0].totalEmails).toBe(0);
    expect(s.accountMailboxes['login-c'][0].totalEmails).toBe(4);
    expect(s.emails).toBe(listOfC);
  });
});

describe('a batch delete while the list refreshes', () => {
  it('keeps the rows a refresh brought while the move was out', async () => {
    const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true })];
    show(rows);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0])]) });
    let finish!: () => void;
    (client as unknown as Record<string, unknown>).batchMoveEmails = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    const done = useEmailStore.getState().batchDelete(client);
    await vi.waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalled());
    useEmailStore.setState({ emails: [row('new'), ...useEmailStore.getState().emails] });
    finish();
    await done;
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'e2']);
  });
});

describe('a batch move while the list changes', () => {
  function holdMove() {
    let finish!: () => void;
    (client as unknown as Record<string, unknown>).batchMoveEmails = vi.fn(() => new Promise<void>((r) => { finish = r; }));
    // The refresh after the move stays out, so the move's own write is what shows.
    (client as unknown as Record<string, unknown>).getEmails = vi.fn(() => new Promise(() => {}));
    return () => finish();
  }

  it('keeps the rows a refresh brought while the move was out', async () => {
    const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true })];
    show(rows);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0])]) });
    const finish = holdMove();
    const done = useEmailStore.getState().batchMoveToMailbox(client, 'work');
    await vi.waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalled());
    useEmailStore.setState({ emails: [row('new'), ...useEmailStore.getState().emails] });
    finish();
    await vi.waitFor(() => expect(useEmailStore.getState().isLoading).toBe(false));
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['new', 'e2']);
    void done;
  });

  it('leaves the list of a folder opened while the move was out', async () => {
    const rows = [row('e1'), row('e2', { inbox: true }, { $seen: true })];
    show(rows);
    useEmailStore.setState({ selectedEmailKeys: new Set([emailKeyFor(rows[0])]) });
    const finish = holdMove();
    const done = useEmailStore.getState().batchMoveToMailbox(client, 'work');
    await vi.waitFor(() => expect(client.batchMoveEmails).toHaveBeenCalled());
    const workList = [row('w1', { work: true })];
    useEmailStore.getState().selectMailbox('work');
    useEmailStore.setState({ emails: workList });
    finish();
    await vi.waitFor(() => expect(useEmailStore.getState().isLoading).toBe(false));
    expect(useEmailStore.getState().emails).toBe(workList);
    void done;
  });
});

describe('removing from a folder while the browsed login changes', () => {
  it('takes the count from the folder of the login it was started in', async () => {
    show([]);
    let finish!: () => void;
    const other = { ...makeClient(), removeEmailsFromMailbox: vi.fn(() => new Promise<void>((r) => { finish = r; })) } as unknown as IJMAPClient;
    useAuthStore.setState({
      getClientForAccount: (id: string) => (id === 'login-a' ? client : id === 'login-b' || id === 'login-c' ? other : undefined),
    } as never);
    const listed = row('e1', { work: true, inbox: true });
    useEmailStore.setState({
      viewingAccountId: 'login-b', selectedMailbox: 'work', emails: [listed],
      accountMailboxes: {
        'login-b': [folder('work', undefined, { totalEmails: 3, unreadEmails: 1, totalThreads: 3, unreadThreads: 1 }), folder('inbox', 'inbox')],
        'login-c': [folder('work', undefined, { totalEmails: 4, unreadEmails: 4, totalThreads: 4, unreadThreads: 4 })],
      },
    });
    const done = useEmailStore.getState().removeFromMailbox(client, [listed]);
    await vi.waitFor(() => expect(other.removeEmailsFromMailbox).toHaveBeenCalled());
    useEmailStore.setState({ viewingAccountId: 'login-c' });
    finish();
    await done;
    const s = useEmailStore.getState();
    expect(s.accountMailboxes['login-b'][0].totalEmails).toBe(2);
    expect(s.accountMailboxes['login-c'][0].totalEmails).toBe(4);
  });
});

describe('part of a conversation', () => {
  const member = (id: string, mailboxIds: Record<string, boolean> = { inbox: true }, keywords: Record<string, boolean> = {}) =>
    ({ ...row(id, mailboxIds, keywords), threadId: 'conv' });

  it('a message deleted while another of its conversation stays listed leaves the conversation in the folder', async () => {
    show([member('e1'), member('e2', { inbox: true }, { $seen: true })]);
    (client as unknown as Record<string, unknown>).moveToTrash = vi.fn().mockResolvedValue(undefined);
    await useEmailStore.getState().deleteEmail(client, 'e1');
    // One message and its unread state leave; the conversation stays, read.
    expect(counters('inbox')).toEqual([2, 1, 3, 1]);
  });

  it('two of three messages moved leave the conversation in the folder', async () => {
    show([member('e1'), member('e2'), member('e3', { inbox: true }, { $seen: true })]);
    await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
    expect(counters('inbox')).toEqual([1, 0, 3, 1]);
    expect(counters('work')).toEqual([3, 3, 2, 2]);
  });

  it('a message moved into a folder that already holds its conversation adds no conversation there', async () => {
    const already = member('w1', { work: true });
    show([member('e1')]);
    useEmailStore.setState({ threadEmailsCache: new Map([['conv-key', [member('e1'), already]]]) });
    await useEmailStore.getState().moveToMailbox(client, 'e1', 'work');
    expect(counters('work')).toEqual([2, 2, 1, 1]);
  });

  it('one of two unread messages read leaves the conversation unread', async () => {
    (client as unknown as Record<string, unknown>).markAsRead = vi.fn().mockResolvedValue(undefined);
    show([member('e1'), member('e2')]);
    await useEmailStore.getState().markAsRead(client, 'e1', true);
    expect(counters('inbox')).toEqual([3, 1, 3, 2]);
  });
});
