import { afterEach, describe, expect, it } from 'vitest';
import type { Mailbox } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { forgetTrashOrigins, rememberTrashOrigins, restoreTarget, restoreTargetForAll } from '../trash-origin';

const mailboxes = [
  { id: 'inbox', role: 'inbox', myRights: { mayAddItems: true } },
  { id: 'work', role: null, myRights: { mayAddItems: true } },
  { id: 'trash', role: 'trash', myRights: { mayAddItems: true } },
  { id: 'team:inbox', role: 'inbox', isShared: true, accountId: 'team', myRights: { mayAddItems: true } },
] as unknown as Mailbox[];

afterEach(() => localStorage.clear());

describe('where Restore puts a message', () => {
  it('back in the folder it went to Trash from', () => {
    rememberTrashOrigins(null, [{ id: 'e1', mailboxIds: { work: true } }], mailboxes);
    expect(restoreTarget(null, { id: 'e1', mailboxIds: { trash: true } }, mailboxes, 'trash')).toBe('work');
  });

  it('falls back to Inbox if the original folder is now in Trash', () => {
    rememberTrashOrigins(null, [{ id: 'm', mailboxIds: { work: true } }], mailboxes);
    const moved = mailboxes.map(m => m.id === 'work' ? { ...m, parentId: 'trash' } : m);
    expect(restoreTarget(null, { id: 'm', mailboxIds: { trash: true } }, moved)).toBe('inbox');
  });

  it('the Inbox when nothing was noted, or the folder is gone', () => {
    expect(restoreTarget(null, { id: 'e2', mailboxIds: { trash: true } }, mailboxes, 'trash')).toBe('inbox');
    rememberTrashOrigins(null, [{ id: 'e3', mailboxIds: { gone: true } }], mailboxes);
    expect(restoreTarget(null, { id: 'e3', mailboxIds: { trash: true } }, mailboxes, 'trash')).toBe('inbox');
  });

  it('a shared account\'s message goes to that account\'s Inbox', () => {
    expect(restoreTarget(null, { id: 'e4', sourceAccountId: 'team', mailboxIds: {} }, mailboxes, 'trash')).toBe('team:inbox');
  });

  it('several: where they all came from, or the Inbox when that differs', () => {
    rememberTrashOrigins(null, [{ id: 'a', mailboxIds: { work: true } }, { id: 'b', mailboxIds: { work: true } }], mailboxes);
    expect(restoreTargetForAll(null, [{ id: 'a', mailboxIds: {} }, { id: 'b', mailboxIds: {} }], mailboxes, 'trash')).toBe('work');
    expect(restoreTargetForAll(null, [{ id: 'a', mailboxIds: {} }, { id: 'c', mailboxIds: {} }], mailboxes, 'trash')).toBe('inbox');
  });

  it('drafts to Drafts and sent messages to Sent when nothing was noted', () => {
    const withRoles = [...mailboxes, { id: 'drafts', role: 'drafts' }, { id: 'sent', role: 'sent' }] as unknown as Mailbox[];
    useAuthStore.setState({ identities: [{ id: 'i1', email: 'me@example.org' }] as never });
    const draft = { id: 'd', mailboxIds: { trash: true }, keywords: { $draft: true } };
    expect(restoreTarget(null, draft, withRoles, 'trash')).toBe('drafts');
    expect(restoreTarget(null, { id: 's', mailboxIds: { trash: true }, from: [{ email: 'me@example.org' }] }, withRoles, 'trash')).toBe('sent');
    // Never into another account: the team has no Drafts of its own.
    expect(restoreTarget(null, { ...draft, sourceAccountId: 'team' }, withRoles, 'trash')).toBe('team:inbox');
    useAuthStore.setState({ identities: [] });
  });

  it('Trash itself is never noted as where a message came from', () => {
    rememberTrashOrigins(null, [{ id: 'e5', mailboxIds: { trash: true } }], mailboxes);
    expect(localStorage.getItem('bulwark.trashOrigin.v2')).toBeNull();
  });

  const folders = [
    { id: 'inbox', role: 'inbox', accountId: 'me' }, { id: 'f', role: null, accountId: 'me' }, { id: 'trash', role: 'trash', accountId: 'me' },
    { id: 'team:inbox', role: 'inbox', isShared: true, accountId: 'team' }, { id: 'team:f', role: null, isShared: true, accountId: 'team' },
    { id: 'team:trash', role: 'trash', isShared: true, accountId: 'team' },
  ] as unknown as Mailbox[];
  const inTrash = { id: 'same', mailboxIds: { trash: true } };

  it('a team message doesn\'t decide for an own one with the same id', () => {
    rememberTrashOrigins(null, [{ id: 'same', mailboxIds: { 'team:f': true } }], folders);
    expect(restoreTarget(null, inTrash, folders, 'trash')).toBe('inbox');
    expect(restoreTarget(null, { id: 'same', mailboxIds: { 'team:trash': true } }, folders, 'team:trash')).toBe('team:f');
  });

  it('nor does another login\'s message', () => {
    useAuthStore.setState({ activeAccountId: 'a@x' });
    rememberTrashOrigins(null, [{ id: 'same', mailboxIds: { f: true } }], folders);
    useAuthStore.setState({ activeAccountId: 'b@x' });
    expect(restoreTarget(null, inTrash, folders, 'trash')).toBe('inbox');
    expect(restoreTarget(null, { ...inTrash, sourceClientAccountId: 'a@x' }, folders, 'trash')).toBe('f');
    forgetTrashOrigins('a@x');
    expect(restoreTarget(null, { ...inTrash, sourceClientAccountId: 'a@x' }, folders, 'trash')).toBe('inbox');
    useAuthStore.setState({ activeAccountId: null });
  });

  it('entries of an older version, which name no account, are dropped', () => {
    localStorage.setItem('bulwark.trashOrigin.v1', JSON.stringify({ same: 'f' }));
    expect(restoreTarget(null, inTrash, folders, 'trash')).toBe('inbox');
    expect(localStorage.getItem('bulwark.trashOrigin.v1')).toBeNull();
  });
});
