import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useAuthStore } from '../auth-store';
import { useSettingsStore } from '../settings-store';
import { IncompleteDeleteError } from '@/lib/jmap/delete-error';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { folderToEmpty } from '@/lib/__tests__/helpers/folder-to-empty';

function box(id: string, name: string, totalEmails: number, unreadEmails: number, role: string | null = null): Mailbox {
  return {
    id,
    name,
    role,
    accountId: 'acc',
    sortOrder: 0,
    totalEmails,
    unreadEmails,
    totalThreads: totalEmails,
    unreadThreads: unreadEmails,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
    isSubscribed: true,
    isShared: false,
  } as Mailbox;
}

function mail(id: string, mailboxIds: Record<string, boolean>): Email {
  return {
    id,
    threadId: `t-${id}`,
    blobId: `b-${id}`,
    mailboxIds,
    keywords: {},
    subject: id,
    receivedAt: '2026-10-01T00:00:00Z',
    from: [{ email: 'someone@example.org' }],
    size: 10,
    hasAttachment: false,
  } as Email;
}

const initial = {
  auth: useAuthStore.getState(),
  email: useEmailStore.getState(),
  settings: useSettingsStore.getState(),
};

beforeEach(() => {
  useSettingsStore.setState({ deleteAction: 'trash' } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
  useAuthStore.setState(initial.auth, true);
  useEmailStore.setState(initial.email, true);
  useSettingsStore.setState(initial.settings, true);
});

describe('emptyMailbox store list and folder counts', () => {
  it('clears the folder list and reconciles all folder counts from the server', async () => {
    const client = {
      getAccountId: () => 'acc',
      moveMailboxContents: vi.fn().mockResolvedValue(10),
      getMailboxes: vi.fn().mockResolvedValue([
        box('inbox', 'Inbox', 5, 2, 'inbox'),
        box('work', 'Work', 0, 0),
        box('trash', 'Trash', 9, 4, 'trash'),
      ]),
    } as unknown as IJMAPClient;

    useAuthStore.setState({
      client,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    } as never);
    useEmailStore.setState({
      mailboxes: [
        box('inbox', 'Inbox', 5, 2, 'inbox'),
        box('work', 'Work', 10, 4),
        box('trash', 'Trash', 2, 1, 'trash'),
      ],
      selectedMailbox: 'work',
      viewingAccountId: null,
      emails: [
        mail('only-here', { work: true }),
        mail('also-inbox', { work: true, inbox: true }),
      ],
    } as never);

    await useEmailStore.getState().emptyMailbox(client, 'work', folderToEmpty(useEmailStore.getState(), 'work'));

    const state = useEmailStore.getState();
    expect(state.emails).toEqual([]);
    const byId = Object.fromEntries(state.mailboxes.map((m) => [m.id, m]));
    expect(byId.work).toMatchObject({ totalEmails: 0, unreadEmails: 0 });
    expect(byId.trash).toMatchObject({ totalEmails: 9, unreadEmails: 4 });
    expect(byId.inbox).toMatchObject({ totalEmails: 5, unreadEmails: 2 });
  });

  it('removes messages that only left the folder alongside moved ones on a partial empty', async () => {
    const partial = new IncompleteDeleteError({
      destroyedIds: ['only-here', 'also-inbox'],
      notDestroyed: { kept: { type: 'forbidden' } },
      unknownIds: [],
      unattemptedIds: [],
    }, new Error('Refused'));
    const client = {
      getAccountId: () => 'acc',
      moveMailboxContents: vi.fn().mockRejectedValue(partial),
      getMailboxes: vi.fn().mockResolvedValue([
        box('inbox', 'Inbox', 5, 2, 'inbox'),
        box('work', 'Work', 1, 1),
        box('trash', 'Trash', 3, 2, 'trash'),
      ]),
    } as unknown as IJMAPClient;

    useAuthStore.setState({
      client,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    } as never);
    const kept = mail('kept', { work: true });
    useEmailStore.setState({
      mailboxes: [
        box('inbox', 'Inbox', 5, 2, 'inbox'),
        box('work', 'Work', 3, 3),
        box('trash', 'Trash', 2, 1, 'trash'),
      ],
      selectedMailbox: 'work',
      viewingAccountId: null,
      emails: [
        mail('only-here', { work: true }),
        mail('also-inbox', { work: true, inbox: true }),
        kept,
      ],
      selectedEmail: kept,
    } as never);

    await expect(useEmailStore.getState().emptyMailbox(client, 'work', folderToEmpty(useEmailStore.getState(), 'work'))).rejects.toBe(partial);

    const state = useEmailStore.getState();
    expect(state.emails.map((e) => e.id)).toEqual(['kept']);
    expect(state.selectedEmail?.id).toBe('kept');
    const byId = Object.fromEntries(state.mailboxes.map((m) => [m.id, m]));
    expect(byId.work).toMatchObject({ totalEmails: 1, unreadEmails: 1 });
    expect(byId.trash).toMatchObject({ totalEmails: 3, unreadEmails: 2 });
    expect(byId.inbox).toMatchObject({ totalEmails: 5, unreadEmails: 2 });
  });

  it('passes keepOtherFolders: false when the owning account has role all', async () => {
    const client = {
      getAccountId: () => 'acc',
      emptyMailbox: vi.fn().mockResolvedValue(2),
      moveMailboxContents: vi.fn().mockResolvedValue(2),
      getMailboxes: vi.fn().mockResolvedValue([
        box('all', 'All Mail', 10, 0, 'all'),
        box('l_Label_1', 'Newsletters', 0, 0),
        box('l_TRASH', 'Trash', 0, 0, 'trash'),
      ]),
    } as unknown as IJMAPClient;

    useAuthStore.setState({
      client,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    } as never);
    useEmailStore.setState({
      mailboxes: [
        box('all', 'All Mail', 10, 0, 'all'),
        box('l_Label_1', 'Newsletters', 2, 0),
        box('l_TRASH', 'Trash', 2, 0, 'trash'),
      ],
      selectedMailbox: 'l_Label_1',
      viewingAccountId: null,
      emails: [],
    } as never);

    await useEmailStore.getState().emptyMailbox(client, 'l_Label_1', folderToEmpty(useEmailStore.getState(), 'l_Label_1'));
    expect(client.moveMailboxContents).toHaveBeenCalledWith('l_Label_1', 'l_TRASH', undefined, false, { keepOtherFolders: false });

    await useEmailStore.getState().emptyMailbox(client, 'l_TRASH', folderToEmpty(useEmailStore.getState(), 'l_TRASH'));
    expect(client.emptyMailbox).toHaveBeenCalledWith('l_TRASH', undefined, { keepOtherFolders: false });
  });

  it('passes keepOtherFolders: false from emptyUnifiedMailbox for All Trash and All Spam', async () => {
    const client = {
      getAccountId: () => 'acc',
      emptyMailbox: vi.fn().mockResolvedValue(1),
    } as unknown as IJMAPClient;

    useAuthStore.setState({
      client,
      activeAccountId: 'login-a',
      getClientForAccount: (id: string) => (id === 'login-a' ? client : undefined),
    } as never);
    const mailboxes = [
      box('all', 'All Mail', 10, 0, 'all'),
      box('l_TRASH', 'Trash', 1, 0, 'trash'),
      box('l_SPAM', 'Spam', 1, 0, 'junk'),
    ];
    useEmailStore.setState({ mailboxes, emails: [] } as never);
    const accounts = [{
      accountId: 'login-a',
      accountLabel: 'Gmail',
      client,
      mailboxes,
      clientAccountId: 'login-a',
      jmapAccountId: 'acc',
    }];

    await useEmailStore.getState().emptyUnifiedMailbox(accounts as never, 'trash');
    expect(client.emptyMailbox).toHaveBeenCalledWith('l_TRASH', undefined, { keepOtherFolders: false });

    await useEmailStore.getState().emptyUnifiedMailbox(accounts as never, 'junk');
    expect(client.emptyMailbox).toHaveBeenCalledWith('l_SPAM', undefined, { keepOtherFolders: false });
  });
});
