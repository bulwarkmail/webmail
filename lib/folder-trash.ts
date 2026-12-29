import { splitScopedId } from '@/lib/jmap/scoped-ids';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import type { Mailbox } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

/** Parents precede children, so reversing the list is a valid destroy order. */
export function folderTree(root: Mailbox, folders: readonly Mailbox[]): Mailbox[] {
  const children = new Map<string, Mailbox[]>();
  for (const m of folders) {
    if (!m.parentId) continue;
    const siblings = children.get(m.parentId) ?? [];
    siblings.push(m);
    children.set(m.parentId, siblings);
  }
  const tree = [root];
  const seen = new Set([root.id]);
  for (const parent of tree) {
    for (const child of children.get(parent.id) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      tree.push(child);
    }
  }
  return tree;
}

export function trashIds(folders: readonly Mailbox[]) {
  return new Set(folders.filter(m => m.role === 'trash').flatMap(root => folderTree(root, folders).map(m => m.id)));
}

export function trashChildren(root: Mailbox, folders: readonly Mailbox[]) {
  return root.role === 'trash' ? folderTree(root, folders).slice(1) : [];
}

export function assertRemovable(tree: Mailbox[], permanent: boolean) {
  if (tree.some(m => m.role || !m.myRights?.mayDelete || (permanent && m.totalEmails && !m.myRights.mayRemoveItems))) {
    throw new Error('Protected folder');
  }
}

export class FolderTreeChanged extends Error {}
export class FolderReceivedMail extends FolderTreeChanged {}

export function assertSameTree(expected: Mailbox[], current: Mailbox[], permanent = true) {
  const prior = new Map(expected.map(m => [m.originalId || m.id, m]));
  const parent = (m: Mailbox) => m.parentId && m.originalId ? splitScopedId(m.parentId)?.id ?? m.parentId : m.parentId ?? null;
  if (prior.size !== current.length || current.some(m => {
    const old = prior.get(m.originalId || m.id);
    return !old || parent(old) !== parent(m) || old.name !== m.name || (permanent && m.totalEmails > old.totalEmails);
  })) throw new FolderTreeChanged();
}

/** IMAP RENAME can assign new ids to descendants. Only accept unique relative paths
 * below the same root, and never an old id that now points somewhere else. */
export function restoredIds(expected: Mailbox[], root: Mailbox, all: Mailbox[]) {
  const current = folderTree(root, all);
  const changes = new Map<string, string>();
  const byParent = new Map<string, Mailbox>();
  const key = (parent: string, name: string) => JSON.stringify([parent, name]);
  if (expected.length !== current.length || expected[0].id !== root.id) throw new FolderTreeChanged();
  for (const m of current.slice(1)) {
    const path = key(m.parentId!, m.name);
    if (byParent.has(path)) throw new FolderTreeChanged();
    byParent.set(path, m);
  }
  const ids = new Set(all.map(m => m.id));
  for (const m of expected.slice(1)) {
    const path = key(changes.get(m.parentId!) ?? m.parentId!, m.name);
    const match = byParent.get(path);
    if (!match || match.role || (match.id !== m.id && ids.has(m.id))) throw new FolderTreeChanged();
    byParent.delete(path);
    if (match.id !== m.id) changes.set(m.id, match.id);
  }
  return changes;
}

export async function destroyFolders(client: IJMAPClient, accountId: string | undefined, folders: Mailbox[]) {
  assertRemovable(folders, true);
  // A server can reject a parent with mailboxHasChild even in an ordered batch.
  const confirmed = folders.map(({ id, totalEmails }) => ({ id, totalEmails }));
  for (const { id, totalEmails } of confirmed.reverse()) {
    try {
      await client.deleteMailbox(id, accountId, totalEmails > 0 ? { removeEmails: true } : undefined);
    } catch (error) {
      if (jmapErrorType(error) === 'mailboxHasEmail') throw new FolderReceivedMail();
      throw error;
    }
  }
}

/** Empty Trash only covers folders shown in the confirmation, still under the same Trash. */
export async function destroyTrashChildren(client: IJMAPClient, accountId: string | undefined, root: Mailbox, expected: Mailbox[]) {
  const all = await client.getMailboxes(accountId);
  const trash = all.find(m => m.id === (root.originalId || root.id) && m.role === 'trash');
  if (!trash || trash.totalEmails > root.totalEmails) throw new FolderTreeChanged();
  const current = trashChildren(trash, all);
  assertSameTree(expected, current);
  await destroyFolders(client, accountId, current);
}
