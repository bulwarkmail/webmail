import { describe, it, expect } from 'vitest';
import type { Email, Mailbox } from '@/lib/jmap/types';
import { resolveMoveOwnerAccountId } from '../move-targets';

const writable = { mayAddItems: true } as Mailbox['myRights'];

function own(id: string, name: string, role?: string): Mailbox {
  return {
    id, originalId: id, name, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: writable, isSubscribed: true, accountId: 'A', accountName: 'me@example.org', isShared: false,
  } as Mailbox;
}

function shared(id: string, name: string, role?: string): Mailbox {
  return {
    id: `S:${id}`, originalId: id, name, role, sortOrder: 0, totalEmails: 0, unreadEmails: 0, totalThreads: 0, unreadThreads: 0,
    myRights: writable, isSubscribed: true, accountId: 'S', accountName: 'info@example.org', isShared: true,
  } as Mailbox;
}

// Same bare ids in both accounts, like a real Stalwart pair.
const mailboxes = [
  own('a', 'Inbox', 'inbox'),
  own('b', 'Junk', 'junk'),
  own('c', 'BELEDİYE'),
  shared('a', 'Inbox', 'inbox'),
  shared('b', 'Junk', 'junk'),
  shared('d', 'Trash', 'trash'),
];

describe('resolveMoveOwnerAccountId', () => {
  it('reads the account from the namespaced folder the message is in', () => {
    const email = { mailboxIds: { 'S:a': true } } as unknown as Email;
    expect(resolveMoveOwnerAccountId(email, mailboxes, 'a')).toBe('S');
  });

  it('prefers the source stamp of unified and search views', () => {
    const email = { sourceAccountId: 'S', mailboxIds: { a: true } } as unknown as Email;
    expect(resolveMoveOwnerAccountId(email, mailboxes, 'a')).toBe('S');
  });

  it('falls back to the open folder', () => {
    const email = { mailboxIds: { unknown: true } } as unknown as Email;
    expect(resolveMoveOwnerAccountId(email, mailboxes, 'S:d')).toBe('S');
    expect(resolveMoveOwnerAccountId(null, mailboxes, 'b')).toBe('A');
  });
});
