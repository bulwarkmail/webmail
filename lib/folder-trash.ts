import { splitScopedId } from '@/lib/jmap/scoped-ids';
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

export function assertSameTree(expected: Mailbox[], current: Mailbox[], compareCounts = true) {
  const snapshot = (tree: Mailbox[]) => tree.map(m => {
    const parent = m.parentId && splitScopedId(m.parentId);
    return JSON.stringify([m.originalId || m.id, parent ? parent.id : m.parentId ?? null, m.name, compareCounts && m.totalEmails]);
  }).sort();
  if (JSON.stringify(snapshot(expected)) !== JSON.stringify(snapshot(current))) throw new Error('Folder contents changed');
}

export async function destroyFolders(client: IJMAPClient, accountId: string | undefined, folders: Mailbox[]) {
  assertRemovable(folders, true);
  // A server can reject a parent with mailboxHasChild even in an ordered batch.
  for (const m of [...folders].reverse()) {
    await client.deleteMailbox(m.id, accountId, { removeEmails: true });
  }
}

/** Empty Trash only covers folders shown in the confirmation, still under the same Trash. */
export async function destroyTrashChildren(client: IJMAPClient, accountId: string | undefined, root: Mailbox, expected: Mailbox[]) {
  if (!expected.length) return;
  const all = await client.getMailboxes(accountId);
  const trash = all.find(m => m.id === (root.originalId || root.id) && m.role === 'trash');
  if (!trash) throw new Error('Trash changed');
  const current = trashChildren(trash, all);
  assertSameTree(expected, current);
  await destroyFolders(client, accountId, current);
}
