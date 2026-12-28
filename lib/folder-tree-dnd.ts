import type { Mailbox } from '@/lib/jmap/types';
import type { MailboxNode } from '@/lib/mailbox-tree';
import { compareMoveNodes, countTargets, type MoveMenuModel, type MoveMenuNode } from '@/lib/move-menu';
import { moveItem } from '@/lib/move-item';

/** MIME type carried when dragging a folder in the sidebar to reparent it. */
export const FOLDER_MOVE_DRAG_MIME = 'application/x-bulwark-folder-move';

/** Minimum pointer travel in pixels before a sidebar folder drag activates or drops. */
export const FOLDER_DRAG_THRESHOLD_PX = 8;

export type FolderMoveRefusal =
  | 'system'
  | 'no-right'
  | 'same-parent'
  | 'cycle'
  | 'cross-account'
  | 'trash'
  | 'target-no-right'
  | 'name-taken';

export type FolderMoveCheck = { ok: true } | { ok: false; reason: FolderMoveRefusal };

/** Whether two mailboxes belong to the same account (both personal, or the same shared owner). */
export function isSameMailboxAccount(a: Pick<Mailbox, 'isShared' | 'accountId'>, b: Pick<Mailbox, 'isShared' | 'accountId'>): boolean {
  if (Boolean(a.isShared) !== Boolean(b.isShared)) return false;
  return a.isShared ? a.accountId === b.accountId : true;
}

/** True when `targetId` is a Trash folder or nested anywhere below one. */
export function isTrashOrBelow(targetId: string | null | undefined, mailboxes: readonly Mailbox[]): boolean {
  if (!targetId) return false;
  const byId = new Map(mailboxes.map((mb) => [mb.id, mb]));
  const seen = new Set<string>();
  let current: string | null | undefined = targetId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const mb = byId.get(current);
    if (!mb) return false;
    if (mb.role === 'trash') return true;
    current = mb.parentId;
  }
  return false;
}

/** True when `candidateId` is `ancestorId` itself or nested anywhere below it. */
export function isMailboxDescendantOrSelf(candidateId: string, ancestorId: string, mailboxes: readonly Mailbox[]): boolean {
  if (candidateId === ancestorId) return true;
  const byId = new Map(mailboxes.map((mb) => [mb.id, mb]));
  const seen = new Set<string>();
  let current: string | null | undefined = candidateId;
  while (current && !seen.has(current)) {
    seen.add(current);
    const mb = byId.get(current);
    if (!mb) return false;
    if (mb.parentId === ancestorId) return true;
    current = mb.parentId;
  }
  return false;
}

/** Whether a mailbox may be dragged or moved to another parent. */
export function canMoveMailbox(mailbox: Mailbox | null | undefined): boolean {
  if (!mailbox) return false;
  if (mailbox.id.startsWith('shared-')) return false;
  if (mailbox.role) return false;
  return mailbox.myRights?.mayRename !== false;
}

/** Whether another folder of the same account already has `source.name` directly under `targetParentId`. */
export function hasSiblingNameConflict(source: Mailbox, targetParentId: string | null, mailboxes: readonly Mailbox[]): boolean {
  return mailboxes.some(
    (mb) =>
      mb.id !== source.id
      && !mb.id.startsWith('shared-')
      && isSameMailboxAccount(mb, source)
      && (mb.parentId ?? null) === targetParentId
      && mb.name === source.name,
  );
}

/**
 * Shared validation for moving `source` under `targetParentId` (null = top level).
 * Enforces: non-system folder with rename right, same account, no self/descendant cycle,
 * not onto Trash or below Trash, target allows creating children, and no sibling name conflict.
 */
export function validateFolderMove(
  source: Mailbox | undefined,
  targetParentId: string | null,
  mailboxes: readonly Mailbox[],
): FolderMoveCheck {
  if (!source || source.id.startsWith('shared-') || source.role) {
    return { ok: false, reason: 'system' };
  }
  if (source.myRights?.mayRename === false) {
    return { ok: false, reason: 'no-right' };
  }
  if ((source.parentId ?? null) === targetParentId) {
    return { ok: false, reason: 'same-parent' };
  }
  if (targetParentId !== null) {
    const target = mailboxes.find((mb) => mb.id === targetParentId);
    if (!target || target.id.startsWith('shared-')) {
      return { ok: false, reason: 'target-no-right' };
    }
    if (!isSameMailboxAccount(source, target)) {
      return { ok: false, reason: 'cross-account' };
    }
    if (isMailboxDescendantOrSelf(target.id, source.id, mailboxes)) {
      return { ok: false, reason: 'cycle' };
    }
    if (isTrashOrBelow(target.id, mailboxes)) {
      return { ok: false, reason: 'trash' };
    }
    if (target.myRights?.mayCreateChild === false) {
      return { ok: false, reason: 'target-no-right' };
    }
  }
  if (hasSiblingNameConflict(source, targetParentId, mailboxes)) {
    return { ok: false, reason: 'name-taken' };
  }
  return { ok: true };
}

/**
 * Whether a drop target accepts the drop gesture. A sibling name conflict is
 * accepted on drag-over so the drop runs and reports the duplicate-name reason.
 */
export function canDropFolderOnTarget(
  source: Mailbox | undefined,
  targetParentId: string | null,
  mailboxes: readonly Mailbox[],
): boolean {
  const check = validateFolderMove(source, targetParentId, mailboxes);
  if (check.ok || check.reason === 'name-taken') return true;
  // Dropping directly on Trash asks to delete. Never let a regular move
  // bypass that question, or turn a drag within Trash into a permanent delete.
  return check.reason === 'trash' && !!source && !!source.myRights?.mayDelete
    && !isTrashOrBelow(source.id, mailboxes)
    && mailboxes.some(m => m.id === targetParentId && m.role === 'trash' && m.myRights?.mayCreateChild);
}

/**
 * Builds the folder-picker model for "Move to…" in a folder's context menu,
 * reusing MoveFolderList's tree shape. Excludes other accounts, the folder's
 * own subtree, and Trash (plus anything below Trash).
 */
export function buildFolderMoveMenu(
  source: Mailbox,
  mailboxes: readonly Mailbox[],
  locale?: string,
): MoveMenuModel {
  const sameAccount = mailboxes.filter(
    (mb) => !mb.id.startsWith('shared-') && isSameMailboxAccount(mb, source),
  );
  const ids = new Set(sameAccount.map((mb) => mb.id));
  const childrenOf = new Map<string, Mailbox[]>();
  const roots: Mailbox[] = [];
  for (const mb of sameAccount) {
    if (mb.parentId && ids.has(mb.parentId) && mb.parentId !== mb.id) {
      const list = childrenOf.get(mb.parentId) ?? [];
      list.push(mb);
      childrenOf.set(mb.parentId, list);
    } else {
      roots.push(mb);
    }
  }

  const collator = new Intl.Collator(locale || undefined, { numeric: true, sensitivity: 'base' });
  const compare = compareMoveNodes(collator);
  const seen = new Set<string>();

  const build = (list: Mailbox[], path: string[]): MoveMenuNode[] => {
    const out: MoveMenuNode[] = [];
    for (const mb of list) {
      if (seen.has(mb.id)) continue;
      seen.add(mb.id);
      if (mb.id === source.id || mb.role === 'trash') continue;
      const children = build(childrenOf.get(mb.id) ?? [], [...path, mb.name]);
      const current = (source.parentId ?? null) === mb.id;
      const enabled = !current && mb.myRights?.mayCreateChild !== false;
      if (!enabled && children.length === 0 && !current) continue;
      out.push({
        id: mb.id,
        name: mb.name,
        role: mb.role ?? null,
        enabled,
        current,
        path,
        children,
        sortOrder: mb.sortOrder,
      });
    }
    return out.sort(compare);
  };

  const nodes = build(roots, []);
  return {
    accountId: source.accountId,
    nodes,
    others: [],
    recent: [],
    targetCount: countTargets(nodes),
  };
}

/**
 * Helpers for drag & drop of the folder tree in Settings → Folders.
 *
 * The tree is rendered as a single flattened sortable list; while dragging,
 * the pointer's vertical position picks the insertion point and its horizontal
 * offset picks the nesting depth (dnd-kit's sortable-tree projection model).
 * This is what lets a drag both reorder folders and move them under a
 * different parent (GitHub #855).
 */

export interface FlatFolder {
  id: string;
  /** Normalized: null for root-level folders. */
  parentId: string | null;
  depth: number;
  node: MailboxNode;
}

export interface Projection {
  depth: number;
  parentId: string | null;
}

/**
 * Flattens the visible part of the tree (collapsed folders contribute only
 * themselves, not their children) in rendering order.
 *
 * parentId is taken from the tree structure, not from the raw mailbox data:
 * a folder whose real parent is missing from the server response is rendered
 * at root level, and reordering must treat it as a root sibling.
 */
export function flattenVisibleTree(
  nodes: MailboxNode[],
  expandedIds: Set<string>,
): FlatFolder[] {
  const result: FlatFolder[] = [];
  const walk = (items: MailboxNode[], parentId: string | null, depth: number) => {
    for (const node of items) {
      result.push({ id: node.id, parentId, depth, node });
      if (node.children.length > 0 && expandedIds.has(node.id)) {
        walk(node.children, node.id, depth + 1);
      }
    }
  };
  walk(nodes, null, 0);
  return result;
}

/**
 * Removes the descendants of `rootId` (but not `rootId` itself). Used while
 * dragging so a folder's subtree travels with it and can never become its own
 * drop target (which would create a cycle).
 */
export function removeSubtree(items: FlatFolder[], rootId: string): FlatFolder[] {
  const excluded = new Set<string>([rootId]);
  return items.filter(item => {
    if (item.parentId !== null && excluded.has(item.parentId)) {
      excluded.add(item.id);
      return false;
    }
    return true;
  });
}

/**
 * Computes where the dragged folder would land: its new depth (clamped to the
 * depths that are structurally valid at that position) and the parent that
 * depth implies. `dragOffset` is the horizontal pointer delta since drag
 * start; each `indentationWidth` of it shifts the target depth by one level.
 */
export function getProjection(
  items: FlatFolder[],
  activeId: string,
  overId: string,
  dragOffset: number,
  indentationWidth: number,
): Projection | null {
  const overItemIndex = items.findIndex(i => i.id === overId);
  const activeItemIndex = items.findIndex(i => i.id === activeId);
  if (overItemIndex < 0 || activeItemIndex < 0) return null;

  const activeItem = items[activeItemIndex];
  const newItems = moveItem(items, activeItemIndex, overItemIndex);
  const previousItem = newItems[overItemIndex - 1];
  const nextItem = newItems[overItemIndex + 1];

  const dragDepth = Math.round(dragOffset / indentationWidth);
  const projectedDepth = activeItem.depth + dragDepth;
  // Can nest at most one level under the item above; can't out-dent past the
  // item below (that would split its sibling group).
  const maxDepth = previousItem ? previousItem.depth + 1 : 0;
  const minDepth = nextItem ? nextItem.depth : 0;
  const depth = Math.min(Math.max(projectedDepth, minDepth), maxDepth);

  let parentId: string | null = null;
  if (depth > 0 && previousItem) {
    if (depth === previousItem.depth) {
      parentId = previousItem.parentId;
    } else if (depth > previousItem.depth) {
      parentId = previousItem.id;
    } else {
      // Out-dented below a deeper item: adopt the parent of the nearest
      // preceding item at the target depth.
      parentId = newItems
        .slice(0, overItemIndex)
        .reverse()
        .find(item => item.depth === depth)?.parentId ?? null;
    }
  }

  return { depth, parentId };
}

export interface DropPlan {
  parentId: string | null;
  parentChanged: boolean;
  /** The new parent's sibling group in its new order, including the dragged folder. */
  orderedSiblingIds: string[];
}

/**
 * Turns a projection into the concrete mutation to perform: the (possibly
 * unchanged) parent and the new ordering of that parent's visible children.
 */
export function getDropPlan(
  items: FlatFolder[],
  activeId: string,
  overId: string,
  projection: Projection,
): DropPlan | null {
  const activeIndex = items.findIndex(i => i.id === activeId);
  const overIndex = items.findIndex(i => i.id === overId);
  if (activeIndex < 0 || overIndex < 0) return null;

  const activeItem = items[activeIndex];
  const newItems = moveItem(items, activeIndex, overIndex);
  const orderedSiblingIds = newItems
    .filter(i => (i.id === activeId ? projection.parentId : i.parentId) === projection.parentId)
    .map(i => i.id);

  return {
    parentId: projection.parentId,
    parentChanged: activeItem.parentId !== projection.parentId,
    orderedSiblingIds,
  };
}
