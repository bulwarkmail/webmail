import type { Mailbox } from '@/lib/jmap/types';

/** A folder with one unread message and every right. A shared one has its account in the id, as the client writes it. */
export function folder(id: string, role: string | null, accountId: string, shared: boolean): Mailbox {
  return {
    id: shared ? `${accountId}:${id}` : id, originalId: id, name: role ?? id, role, accountId,
    accountName: shared ? 'Team' : undefined, isShared: shared, sortOrder: 0,
    totalEmails: 1, unreadEmails: 1, totalThreads: 1, unreadThreads: 1, isSubscribed: true,
    myRights: { mayReadItems: true, mayAddItems: true, mayRemoveItems: true, maySetSeen: true, maySetKeywords: true, mayCreateChild: true, mayRename: true, mayDelete: true, maySubmit: true },
  } as unknown as Mailbox;
}
