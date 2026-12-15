import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { DEFAULT_SEARCH_FILTERS } from '@/lib/jmap/search-utils';
import { emailKeyFor, threadKeyFor } from '@/lib/thread-utils';
import type { Email, Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// What the single and batch actions do to the store once the server took the
// write: the list, the open message, the folder counters and the loaded
// members of expanded threads. And that a refused write leaves all of it.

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

function row(id: string, keywords: Record<string, boolean> = {}): Email {
  return {
    id, threadId: `t-${id}`, subject: id, receivedAt: '2026-10-01T00:00:00Z',
    keywords, mailboxIds: { inbox: true }, from: [], to: [], preview: '', size: 1, hasAttachment: false,
  } as Email;
}

function makeClient() {
  return {
    getAccountId: () => 'me',
    getServerUrl: () => 'https://mail.example',
    markAsRead: vi.fn().mockResolvedValue(undefined),
    toggleStar: vi.fn().mockResolvedValue(undefined),
    moveEmail: vi.fn().mockResolvedValue(undefined),
    moveToTrash: vi.fn().mockResolvedValue(undefined),
    deleteEmail: vi.fn().mockResolvedValue(undefined),
    markAsSpam: vi.fn().mockResolvedValue(undefined),
    batchMarkAsRead: vi.fn().mockResolvedValue(undefined),
    batchMoveEmails: vi.fn().mockResolvedValue(undefined),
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
const e1 = row('e1');
const e2 = row('e2', { $seen: true });
const e3 = row('e3');

beforeEach(() => {
  client = makeClient();
  useAuthStore.setState({
    activeAccountId: 'login-a', client,
    getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    getAllConnectedClients: () => new Map([['login-a', client]]),
  } as never);
  useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false, emailKeywords: [], disableThreading: false } as never);
  useEmailStore.setState({
    isUnifiedView: false, unifiedRole: null, crossView: null, viewingAccountId: null,
    selectedKeyword: null, selectedKeywordAccountId: null, isScheduledView: false,
    selectedMailbox: 'inbox', searchQuery: '', searchFilters: { ...DEFAULT_SEARCH_FILTERS }, searchMailboxId: '',
    emails: [e1, e2, e3],
    selectedEmail: e2,
    selectedEmailKeys: new Set(),
    processingReadStatus: new Set(),
    retainedInViewIds: new Set(),
    listOrder: [],
    tagCounts: {},
    threadEmailsCache: new Map([[threadKeyFor(e1), [e1]]]),
    expandedThreadIds: new Set([threadKeyFor(e1)]),
    mailboxes: [
      folder('inbox', 'inbox', { totalEmails: 3, unreadEmails: 2, totalThreads: 3, unreadThreads: 2 }),
      folder('trash', 'trash', { totalEmails: 5, unreadEmails: 1, totalThreads: 5, unreadThreads: 1 }),
      folder('junk', 'junk', { totalEmails: 4, unreadEmails: 0, totalThreads: 4, unreadThreads: 0 }),
      folder('work', undefined, { totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1 }),
    ],
    accountMailboxes: {},
    error: null,
  });
});

describe('single message leaving the list', () => {
  it('delete to Trash drops the row, opens the next one and moves the counters', async () => {
    await useEmailStore.getState().deleteEmail(client, 'e2');
    const s = useEmailStore.getState();
    expect(s.emails.map((e) => e.id)).toEqual(['e1', 'e3']);
    expect(s.selectedEmail?.id).toBe('e3');
    expect(counters('inbox')).toEqual([2, 2, 2, 2]);
    expect(counters('trash')).toEqual([6, 1, 6, 1]);
  });

  it('delete to Trash and mark read: an unread message arrives in Trash read', async () => {
    useSettingsStore.setState({ deleteAction: 'trash-and-read' } as never);
    await useEmailStore.getState().deleteEmail(client, 'e1');
    expect(client.moveToTrash).toHaveBeenCalledWith('e1', 'trash', undefined, true);
    expect(counters('inbox')).toEqual([2, 1, 2, 1]);
    expect(counters('trash')).toEqual([6, 1, 6, 1]);
  });

  it('permanent delete takes the message out of its folders only', async () => {
    useSettingsStore.setState({ deleteAction: 'permanent' } as never);
    // Its question said "forever" (forceDelete): the store destroys only then.
    await useEmailStore.getState().deleteEmail(client, 'e1', true);
    expect(client.deleteEmail).toHaveBeenCalledWith('e1', undefined);
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e2', 'e3']);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('e2');
    expect(counters('inbox')).toEqual([2, 1, 2, 1]);
    expect(counters('trash')).toEqual([5, 1, 5, 1]);
  });

  it('the last row deleted opens the one before it', async () => {
    useEmailStore.setState({ selectedEmail: e3 });
    await useEmailStore.getState().deleteEmail(client, 'e3');
    expect(useEmailStore.getState().selectedEmail?.id).toBe('e2');
  });

  it('move counts the message out of its folder and into the destination', async () => {
    useEmailStore.setState({ selectedEmail: e1 });
    await useEmailStore.getState().moveToMailbox(client, 'e1', 'work');
    const s = useEmailStore.getState();
    expect(client.moveEmail).toHaveBeenCalledWith('e1', 'work', undefined);
    expect(s.emails.map((e) => e.id)).toEqual(['e2', 'e3']);
    expect(s.selectedEmail?.id).toBe('e2');
    expect(counters('inbox')).toEqual([2, 1, 2, 1]);
    expect(counters('work')).toEqual([2, 2, 2, 2]);
  });

  it('spam counts the message into Junk', async () => {
    await useEmailStore.getState().markAsSpam(client, 'e3');
    expect(useEmailStore.getState().emails.map((e) => e.id)).toEqual(['e1', 'e2']);
    expect(useEmailStore.getState().selectedEmail?.id).toBe('e2');
    expect(counters('inbox')).toEqual([2, 1, 2, 1]);
    expect(counters('junk')).toEqual([5, 1, 5, 1]);
  });

  it('a refused move leaves the list, the open message and the counters', async () => {
    const before = useEmailStore.getState();
    vi.mocked(client.moveEmail).mockRejectedValueOnce(new Error('forbidden'));
    await expect(useEmailStore.getState().moveToMailbox(client, 'e2', 'work')).rejects.toThrow('forbidden');
    const s = useEmailStore.getState();
    expect(s.emails).toBe(before.emails);
    expect(s.selectedEmail).toBe(before.selectedEmail);
    expect(s.mailboxes).toBe(before.mailboxes);
    expect(s.error).toBe('forbidden');
  });

  it('a refused delete leaves the list and the counters', async () => {
    const before = useEmailStore.getState();
    vi.mocked(client.moveToTrash).mockRejectedValueOnce(new Error('forbidden'));
    await expect(useEmailStore.getState().deleteEmail(client, 'e2')).rejects.toThrow('forbidden');
    expect(useEmailStore.getState().emails).toBe(before.emails);
    expect(useEmailStore.getState().mailboxes).toBe(before.mailboxes);
  });
});

describe('keywords on a single message', () => {
  it('mark read patches the row, the open message, a loaded thread member and the unread counters', async () => {
    useEmailStore.setState({ selectedEmail: e1 });
    await useEmailStore.getState().markAsRead(client, 'e1', true);
    const s = useEmailStore.getState();
    expect(s.emails[0].keywords.$seen).toBe(true);
    expect(s.selectedEmail?.keywords.$seen).toBe(true);
    expect(s.threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$seen).toBe(true);
    expect(counters('inbox')).toEqual([3, 1, 3, 1]);
    expect(s.processingReadStatus.size).toBe(0);
  });

  it('a refused mark read changes nothing but the error', async () => {
    const before = useEmailStore.getState();
    vi.mocked(client.markAsRead).mockRejectedValueOnce(new Error('read-only'));
    await expect(useEmailStore.getState().markAsRead(client, 'e1', true)).rejects.toThrow('read-only');
    const s = useEmailStore.getState();
    expect(s.emails).toBe(before.emails);
    expect(s.mailboxes).toBe(before.mailboxes);
    expect(s.threadEmailsCache).toBe(before.threadEmailsCache);
    expect(s.processingReadStatus.size).toBe(0);
    expect(s.error).toBe('read-only');
  });

  it('star patches the row, the open message and a loaded thread member', async () => {
    useEmailStore.setState({ selectedEmail: e1 });
    await useEmailStore.getState().toggleStar(client, 'e1');
    const s = useEmailStore.getState();
    expect(client.toggleStar).toHaveBeenCalledWith('e1', true, undefined);
    expect(s.emails[0].keywords.$flagged).toBe(true);
    expect(s.selectedEmail?.keywords.$flagged).toBe(true);
    expect(s.threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$flagged).toBe(true);
  });

  it('a local keyword write replaces the row keywords and moves the unread counters', () => {
    useEmailStore.getState().setEmailKeywordsLocal('e2', { $flagged: true });
    const s = useEmailStore.getState();
    expect(s.emails[1].keywords).toEqual({ $flagged: true });
    expect(s.selectedEmail?.keywords).toEqual({ $flagged: true });
    expect(counters('inbox')).toEqual([3, 3, 3, 3]);
  });

  it('rows other than the target keep their object', async () => {
    await useEmailStore.getState().toggleStar(client, 'e1');
    const s = useEmailStore.getState();
    expect(s.emails[1]).toBe(e2);
    expect(s.emails[2]).toBe(e3);
    expect(s.selectedEmail).toBe(e2);
  });
});

describe('batch actions', () => {
  const select = (...emails: Email[]) => useEmailStore.setState({ selectedEmailKeys: new Set(emails.map(emailKeyFor)) });

  it('batch mark read patches the selected rows, the open message and the unread counters', async () => {
    select(e1, e3);
    useEmailStore.setState({ selectedEmail: e3 });
    await useEmailStore.getState().batchMarkAsRead(client, true);
    const s = useEmailStore.getState();
    expect(client.batchMarkAsRead).toHaveBeenCalledWith(['e1', 'e3'], true, undefined);
    expect(s.emails.map((e) => !!e.keywords.$seen)).toEqual([true, true, true]);
    expect(s.selectedEmail?.keywords.$seen).toBe(true);
    expect(s.threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$seen).toBe(true);
    expect(counters('inbox')).toEqual([3, 0, 3, 0]);
    expect(s.selectedEmailKeys.size).toBe(0);
  });

  it('batch star patches the selected rows and the open message', async () => {
    select(e1, e2);
    await useEmailStore.getState().batchSetStarred(client, true);
    const s = useEmailStore.getState();
    expect(s.emails.map((e) => !!e.keywords.$flagged)).toEqual([true, true, false]);
    expect(s.selectedEmail?.keywords.$flagged).toBe(true);
    expect(s.emails[2]).toBe(e3);
  });

  it('batch star shows on a loaded member of an unfolded conversation', async () => {
    select(e1);
    await useEmailStore.getState().batchSetStarred(client, true);
    expect(useEmailStore.getState().threadEmailsCache.get(threadKeyFor(e1))?.[0].keywords.$flagged).toBe(true);
  });

  it('batch tag patches the selected rows and the open message', async () => {
    select(e2);
    await useEmailStore.getState().batchSetTag(client, 'work', true);
    const s = useEmailStore.getState();
    expect(s.emails[1].keywords['$label:work']).toBe(true);
    expect(s.selectedEmail?.keywords['$label:work']).toBe(true);
  });

  it('batch delete moves the selection to Trash and out of the list and its folder', async () => {
    select(e1, e3);
    await useEmailStore.getState().batchDelete(client);
    const s = useEmailStore.getState();
    expect(client.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e3'], 'trash', undefined, false);
    expect(s.emails.map((e) => e.id)).toEqual(['e2']);
    expect(s.selectedEmail).toBeNull();
    expect(s.selectedEmailKeys.size).toBe(0);
    const inbox = counters('inbox');
    expect(inbox.slice(0, 2)).toEqual([1, 0]);
  });

  it('a refused batch delete keeps the rows', async () => {
    select(e1, e3);
    vi.mocked(client.batchMoveEmails).mockRejectedValueOnce(new Error('forbidden'));
    await useEmailStore.getState().batchDelete(client);
    const s = useEmailStore.getState();
    expect(s.emails.map((e) => e.id)).toEqual(['e1', 'e2', 'e3']);
    expect(counters('inbox')).toEqual([3, 2, 3, 2]);
    expect(s.isLoading).toBe(false);
  });

  it('moving several rows counts them out of the folder and into the destination', async () => {
    await useEmailStore.getState().moveEmailsToMailbox(client, ['e1', 'e2'], 'work');
    const s = useEmailStore.getState();
    expect(client.batchMoveEmails).toHaveBeenCalledWith(['e1', 'e2'], 'work', undefined);
    expect(s.emails.map((e) => e.id)).toEqual(['e3']);
    expect(s.selectedEmail).toBeNull();
    expect(counters('inbox').slice(0, 2)).toEqual([1, 1]);
    expect(counters('work').slice(0, 2)).toEqual([3, 2]);
  });

  it('batch spam counts the rows into Junk', async () => {
    select(e1, e2);
    await useEmailStore.getState().batchMarkAsSpam(client, ['e1', 'e2']);
    const s = useEmailStore.getState();
    expect(s.emails.map((e) => e.id)).toEqual(['e3']);
    expect(s.selectedEmail).toBeNull();
    expect(counters('inbox').slice(0, 2)).toEqual([1, 1]);
    expect(counters('junk').slice(0, 2)).toEqual([6, 1]);
  });
});
