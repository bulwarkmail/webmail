import { afterEach, describe, expect, it, vi } from 'vitest';
import { destroysOnDelete, folderToLeave, stillDestroysWhereAsked } from '@/stores/email/deletes';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Email, Mailbox } from '@/lib/jmap/types';

// What Delete destroys, from the message's folders, its account's Trash and
// Junk (by role) and the two settings alone. A message in Trash and in another
// folder was destroyed, also from the Inbox.

const A = { trash: ['a-trash'], junk: ['a-junk'] };
const GMAIL = { trash: ['l_TRASH'], junk: ['l_SPAM'], all: ['all'] };
const trashOff = { deleteAction: 'trash', permanentlyDeleteJunk: false };
const trashOn = { deleteAction: 'trash', permanentlyDeleteJunk: true };
const permanent = { deleteAction: 'permanent', permanentlyDeleteJunk: false };

const TABLE: Array<[string, string[], typeof A & { all?: readonly string[] }, typeof trashOff, boolean]> = [
  ['only in Trash', ['a-trash'], A, trashOff, true],
  ['in Trash and the Inbox', ['a-trash', 'a-inbox'], A, trashOff, false],
  ['in Trash, Sent and the Inbox', ['a-trash', 'a-sent', 'a-inbox'], A, trashOff, false],
  ['only in the Inbox', ['a-inbox'], A, trashOff, false],
  ['in no folder', [], A, trashOff, false],
  ['only in Junk, spam kept', ['a-junk'], A, trashOff, false],
  ['only in Junk, spam deleted for good', ['a-junk'], A, trashOn, true],
  ['in Junk and Trash, spam deleted for good', ['a-junk', 'a-trash'], A, trashOn, true],
  ['in Junk and Trash, spam kept', ['a-junk', 'a-trash'], A, trashOff, false],
  ['in Junk and the Inbox, spam deleted for good', ['a-junk', 'a-inbox'], A, trashOn, false],
  // Another account's Trash is not this message's.
  ['account B\'s message judged against account A\'s Trash', ['b-trash'], A, trashOff, false],
  // A name is not a role: without a Trash role nothing is destroyed.
  ['an account with no Trash role', ['a-deleted-items'], { trash: [], junk: [] }, trashOff, false],
  // "Delete permanently" is the user's choice for every message.
  ['anywhere, with "Delete permanently"', ['a-inbox'], A, permanent, true],
  ['in Trash and the Inbox, with "Delete permanently"', ['a-trash', 'a-inbox'], A, permanent, true],
  // Only when the message itself is in the All Mail folder (role `all`):
  // a Trash or Junk message carrying `all` behaves like a single-folder message,
  // while one in Trash + Work that is not in `all` is NOT destroyed.
  ['All Mail account: in Trash with all and category label', ['all', 'l_TRASH', 'l_CATEGORY_PROMOTIONS'], GMAIL, trashOff, true],
  ['All Mail account: in Trash and Work but not in all', ['l_TRASH', 'work'], GMAIL, trashOff, false],
  ['All Mail account: in Spam with all and user label, spam deleted for good', ['all', 'l_SPAM', 'l_Label_1'], GMAIL, trashOn, true],
  ['All Mail account: in Spam and Work but not in all, spam deleted for good', ['l_SPAM', 'work'], GMAIL, trashOn, false],
  ['All Mail account: in Spam with all and user label, spam kept', ['all', 'l_SPAM', 'l_Label_1'], GMAIL, trashOff, false],
  ['All Mail account: in Inbox with all and category label', ['all', 'l_INBOX', 'l_CATEGORY_PROMOTIONS'], GMAIL, trashOff, false],
];

describe('destroysOnDelete', () => {
  it.each(TABLE)('%s', (_name, folders, account, settings, expected) => {
    expect(destroysOnDelete(folders, account, settings)).toBe(expected);
  });
});

describe('All Mail accounts (role all) never leave Trash or Spam back to All Mail', () => {
  const initial = {
    auth: useAuthStore.getState(),
    email: useEmailStore.getState(),
    settings: useSettingsStore.getState(),
  };

  afterEach(() => {
    vi.restoreAllMocks();
    useAuthStore.setState(initial.auth, true);
    useEmailStore.setState(initial.email, true);
    useSettingsStore.setState(initial.settings, true);
  });

  const gmailBox = (id: string, name: string, role: string | null = null): Mailbox => ({
    id, name, role, accountId: 'g1', sortOrder: 0,
    totalEmails: 1, unreadEmails: 0, totalThreads: 1, unreadThreads: 0,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true },
    isSubscribed: true, isShared: false,
  } as Mailbox);

  const GMAIL_FOLDERS = [
    gmailBox('all', 'All Mail', 'all'),
    gmailBox('l_INBOX', 'Inbox', 'inbox'),
    gmailBox('l_TRASH', 'Trash', 'trash'),
    gmailBox('l_SPAM', 'Spam', 'junk'),
    gmailBox('l_CATEGORY_PROMOTIONS', 'Promotions'),
  ];

  const trashMail: Email = {
    id: 'm_1', threadId: 't_1', blobId: 'b_1',
    mailboxIds: { all: true, l_TRASH: true, l_CATEGORY_PROMOTIONS: true },
    keywords: { $seen: true }, subject: 'Promo in Trash',
    receivedAt: '2026-10-01T00:00:00Z', from: [{ email: 'a@example.org' }], size: 10, hasAttachment: false,
  } as Email;

  it('folderToLeave and stillDestroysWhereAsked check whether the message itself is in All Mail', () => {
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
    expect(folderToLeave(trashMail, GMAIL_FOLDERS, { selectedMailbox: 'l_TRASH', unifiedRole: null }, () => false)).toBeUndefined();
    expect(stillDestroysWhereAsked(trashMail, { all: 'all', l_TRASH: 'trash', l_CATEGORY_PROMOTIONS: null }, undefined)).toBe(true);

    // On an account that has an All Mail folder, a message in Trash + Work that
    // is NOT in All Mail still leaves Trash instead of being destroyed.
    const notInAll: Email = { ...trashMail, id: 'm_2', mailboxIds: { l_TRASH: true, work: true } };
    expect(folderToLeave(notInAll, [...GMAIL_FOLDERS, gmailBox('work', 'Work')], { selectedMailbox: 'l_TRASH', unifiedRole: null }, () => false)?.id).toBe('l_TRASH');
    expect(stillDestroysWhereAsked(notInAll, { l_TRASH: 'trash', work: null }, undefined)).toBe(false);
  });

  it('deleting a single message in Gmail Trash calls deleteEmail instead of removing l_TRASH', async () => {
    const client = {
      getAccountId: () => 'g1',
      getEmailPlace: vi.fn().mockResolvedValue({ all: 'all', l_TRASH: 'trash', l_CATEGORY_PROMOTIONS: null }),
      deleteEmail: vi.fn().mockResolvedValue(undefined),
      removeEmailsFromMailbox: vi.fn().mockResolvedValue(undefined),
      moveToTrash: vi.fn().mockResolvedValue(undefined),
    } as unknown as IJMAPClient;

    useAuthStore.setState({
      client,
      activeAccountId: 'login-g',
      getClientForAccount: (id: string) => (id === 'login-g' ? client : undefined),
    } as never);
    useSettingsStore.setState({ deleteAction: 'trash', permanentlyDeleteJunk: false } as never);
    useEmailStore.setState({
      mailboxes: GMAIL_FOLDERS,
      selectedMailbox: 'l_TRASH',
      viewingAccountId: null,
      emails: [trashMail],
      selectedEmail: trashMail,
    } as never);

    await useEmailStore.getState().deleteEmail(client, 'm_1', true);

    expect(client.deleteEmail).toHaveBeenCalledWith('m_1', undefined);
    expect(client.removeEmailsFromMailbox).not.toHaveBeenCalled();
    expect(client.moveToTrash).not.toHaveBeenCalled();
  });
});
