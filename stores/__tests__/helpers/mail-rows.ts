import type { Email, Mailbox } from '@/lib/jmap/types';

/** An empty folder with every right on it. It has no role: an Inbox needs `role: 'inbox'`. */
export const makeMailbox = (over: Partial<Mailbox> = {}): Mailbox => ({
  id: 'inbox', name: 'Inbox', sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
  myRights: {
    mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true,
    mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true,
  },
  isSubscribed: true, isShared: false,
  ...over,
});

/** An unread message in no folder. */
export const makeEmail = (over: Partial<Email> = {}): Email =>
  ({ id: 'email-1', threadId: 'thread-1', subject: 'Hi', receivedAt: '2026-01-01T00:00:00Z', keywords: {}, mailboxIds: {}, ...over } as Email);
