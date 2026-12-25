import type { Mailbox } from "./jmap/types";
import { debug } from "./debug";

export interface MailboxNode extends Mailbox {
  children: MailboxNode[];
  depth: number;
}

// Role priority for mailbox ordering (lower number = higher priority)
const ROLE_PRIORITY: Record<string, number> = {
  inbox: 0,
  drafts: 1,
  sent: 2,
  archive: 3,
  junk: 4,
  spam: 4, // Treat spam same as junk
  trash: 5,
};

// Deduplicate mailboxes (e.g., "Sent" vs "Sent Mail")
function deduplicateMailboxes(mailboxes: Mailbox[]): Mailbox[] {
  const result: Mailbox[] = [];
  const removed: { id: string; name: string; matchedRole: string; parentId?: string }[] = [];

  // The special folders a root-level folder can duplicate: those at the root
  // too, per account. One inside another folder leaves the name free there.
  const rolesByAccount = new Map<string, Mailbox[]>();
  mailboxes.forEach(mb => {
    if (mb.role && !mb.parentId) {
      const key = mb.accountId || '';
      if (!rolesByAccount.has(key)) rolesByAccount.set(key, []);
      rolesByAccount.get(key)!.push(mb);
    }
  });

  // Build a set of IDs that are referenced as parents
  const referencedParentIds = new Set<string>();
  mailboxes.forEach(mb => {
    if (mb.parentId) referencedParentIds.add(mb.parentId);
  });

  // Filter out duplicates scoped to the same account
  mailboxes.forEach(mb => {
    // If this mailbox has a role, always keep it
    if (mb.role) {
      result.push(mb);
      return;
    }

    // Never deduplicate nested mailboxes - only root-level folders can be
    // duplicates of role-based mailboxes. Removing a nested folder that happens
    // to share a name with a role folder (e.g. a subfolder named "Sent") would
    // orphan its children to root level. (GitHub #118)
    if (mb.parentId) {
      result.push(mb);
      return;
    }

    // Check if this root-level mailbox is a duplicate of a role-based mailbox in the SAME account
    const accountKey = mb.accountId || '';
    const accountRoles = rolesByAccount.get(accountKey) || [];
    // Only an exact name collision counts as a duplicate. Substring matching
    // silently hid legitimate user folders whose name merely contained a role
    // folder's name - "Old Inbox", "2025 Archive", "Sent to Accounting".
    // (GitHub #771)
    const lowerName = mb.name.trim().toLowerCase();
    const matchedRole = accountRoles.find(roleMb => roleMb.name.trim().toLowerCase() === lowerName);
    const isDuplicate = !!matchedRole;

    // Only keep if not a duplicate
    if (!isDuplicate) {
      result.push(mb);
    } else {
      removed.push({ id: mb.id, name: mb.name, matchedRole: matchedRole!.name, parentId: mb.parentId });
      // Warn if this removed mailbox is a parent of other mailboxes (orphan risk)
      if (referencedParentIds.has(mb.id)) {
        debug.warn('jmap', `[Mailbox Tree] Deduplication removed mailbox "${mb.name}" (id: ${mb.id}) which is a parent of other mailboxes. ` +
          `Matched role mailbox: "${matchedRole!.name}" (role: ${matchedRole!.role}). ` +
          `Children referencing parentId "${mb.id}" will be orphaned to root level.`
        );
      }
    }
  });

  if (removed.length > 0) {
    debug.log('jmap', `[Mailbox Tree] Deduplication removed ${removed.length} mailbox(es):`, removed);
  }

  return result;
}

/**
 * Links `mailboxes` into trees by parentId. A mailbox whose parent is not
 * among them becomes a root; those with a parentId are returned as orphans.
 */
function linkMailboxes(mailboxes: Mailbox[]): { roots: MailboxNode[]; orphans: { id: string; name: string; parentId: string }[] } {
  const nodes = new Map<string, MailboxNode>();
  for (const mailbox of mailboxes) {
    nodes.set(mailbox.id, { ...mailbox, children: [], depth: 0 });
  }
  const roots: MailboxNode[] = [];
  const orphans: { id: string; name: string; parentId: string }[] = [];
  for (const mailbox of mailboxes) {
    const node = nodes.get(mailbox.id)!;
    const parent = mailbox.parentId ? nodes.get(mailbox.parentId) : undefined;
    if (parent) {
      parent.children.push(node);
    } else {
      if (mailbox.parentId) orphans.push({ id: mailbox.id, name: mailbox.name, parentId: mailbox.parentId });
      roots.push(node);
    }
  }
  return { roots, orphans };
}

/** Sets every node's depth from its place in the tree, `baseDepth` at the top. */
function recalculateDepths(nodes: MailboxNode[], baseDepth: number): void {
  for (const node of nodes) {
    node.depth = baseDepth;
    if (node.children.length > 0) {
      recalculateDepths(node.children, baseDepth + 1);
    }
  }
}

function maxDepth(nodes: MailboxNode[]): number {
  let max = 0;
  for (const node of nodes) {
    max = Math.max(max, node.depth);
    if (node.children.length > 0) max = Math.max(max, maxDepth(node.children));
  }
  return max;
}

/**
 * A virtual top-level node for one shared account, holding that account's
 * mailboxes. This places shared accounts as peers of the primary account's
 * folders rather than nesting them under a "Shared Folders" wrapper.
 * (GitHub #151)
 */
function sharedAccountNode(accountId: string, accountMailboxes: Mailbox[]): MailboxNode {
  const accountRootNodes = linkMailboxes(accountMailboxes).roots;

  // Render the shared account's mailboxes flush with primary-account
  // mailboxes (depth 0) so the indents line up. The virtual account
  // node visually wraps them via its chevron/header rather than via
  // an extra indent level. (GitHub #151)
  recalculateDepths(accountRootNodes, 0);

  // Create virtual account folder node at top level (depth 0)
  const accountName = accountMailboxes[0]?.accountName || accountId;
  return {
    id: `shared-account-${accountId}`,
    name: accountName,
    sortOrder: 1000, // After all own folders
    totalEmails: accountMailboxes.reduce((sum, mb) => sum + mb.totalEmails, 0),
    unreadEmails: accountMailboxes.reduce((sum, mb) => sum + mb.unreadEmails, 0),
    totalThreads: 0,
    unreadThreads: 0,
    myRights: {
      mayReadItems: true,
      mayAddItems: false,
      mayRemoveItems: false,
      maySetSeen: false,
      maySetKeywords: false,
      mayCreateChild: false,
      mayRename: false,
      mayDelete: false,
      maySubmit: false,
    },
    isSubscribed: true,
    accountId: accountId,
    accountName: accountName,
    isShared: true,
    children: accountRootNodes,
    depth: 0,
  };
}

/** Smart multi-level sorting, children included. */
function sortMailboxNodes(nodes: MailboxNode[]): void {
  nodes.sort((a, b) => {
    // 1. Priority: Own folders before shared folders
    if (a.isShared !== b.isShared) {
      return a.isShared ? 1 : -1;
    }

    // 2. Priority: user-defined order. When a folder has been explicitly
    // reordered its sortOrder is non-zero and takes precedence over the
    // default role/name ordering below. Untouched folders keep sortOrder 0,
    // so the default arrangement is unchanged until the user drags something.
    if (a.sortOrder !== b.sortOrder) {
      return a.sortOrder - b.sortOrder;
    }

    // 3. Priority: Role-based ordering (inbox first, trash last, etc.)
    const aPriority = a.role ? (ROLE_PRIORITY[a.role] ?? 999) : 999;
    const bPriority = b.role ? (ROLE_PRIORITY[b.role] ?? 999) : 999;
    if (aPriority !== bPriority) {
      return aPriority - bPriority;
    }

    // 4. Priority: Year folders (e.g., "2025", "2024") sorted numerically descending
    const aIsYear = /^\d{4}$/.test(a.name);
    const bIsYear = /^\d{4}$/.test(b.name);
    if (aIsYear && bIsYear) {
      return parseInt(b.name) - parseInt(a.name); // Descending: 2025, 2024, 2023...
    }

    // 5. Fallback: Alphabetical by name
    return a.name.localeCompare(b.name);
  });

  // Recursively sort children
  nodes.forEach(node => {
    if (node.children.length > 0) {
      sortMailboxNodes(node.children);
    }
  });
}

// Build a hierarchical tree structure from flat mailbox array
export function buildMailboxTree(mailboxes: Mailbox[]): MailboxNode[] {
  debug.log('jmap', `[Mailbox Tree] Building tree from ${mailboxes.length} mailboxes`);

  // Deduplicate mailboxes first
  const deduplicated = deduplicateMailboxes(mailboxes);

  if (deduplicated.length !== mailboxes.length) {
    debug.log('jmap', `[Mailbox Tree] After deduplication: ${deduplicated.length} mailboxes (removed ${mailboxes.length - deduplicated.length})`);
  }

  // Separate own and shared mailboxes
  const ownMailboxes = deduplicated.filter(mb => !mb.isShared);
  const sharedMailboxes = deduplicated.filter(mb => mb.isShared);

  const { roots: rootMailboxes, orphans: orphanedMailboxes } = linkMailboxes(ownMailboxes);

  if (orphanedMailboxes.length > 0) {
    debug.warn('jmap', `[Mailbox Tree] ${orphanedMailboxes.length} orphaned mailbox(es) moved to root level (missing parent):`,
      orphanedMailboxes
    );
  }

  // Correctly calculate depths from the root down
  recalculateDepths(rootMailboxes, 0);

  debug.log('jmap', `[Mailbox Tree] Built tree: ${rootMailboxes.length} root nodes, ` +
    `max depth: ${maxDepth(rootMailboxes)}, ` +
    `total own: ${ownMailboxes.length}, shared: ${sharedMailboxes.length}`
  );

  // Group shared mailboxes by account, one top-level node per account.
  const accountGroups = new Map<string, Mailbox[]>();
  sharedMailboxes.forEach(mb => {
    const accountId = mb.accountId || 'unknown';
    if (!accountGroups.has(accountId)) {
      accountGroups.set(accountId, []);
    }
    accountGroups.get(accountId)!.push(mb);
  });
  accountGroups.forEach((accountMailboxes, accountId) => {
    rootMailboxes.push(sharedAccountNode(accountId, accountMailboxes));
  });

  sortMailboxNodes(rootMailboxes);

  return rootMailboxes;
}

// Flatten a mailbox tree for rendering with proper depth info
export function flattenMailboxTree(nodes: MailboxNode[]): MailboxNode[] {
  const result: MailboxNode[] = [];

  const traverse = (nodes: MailboxNode[], depth: number = 0) => {
    nodes.forEach(node => {
      result.push({ ...node, depth });
      if (node.children.length > 0) {
        traverse(node.children, depth + 1);
      }
    });
  };

  traverse(nodes);
  return result;
}

export function getMailboxPath(
  mailbox: Pick<Mailbox, 'id' | 'name' | 'parentId'>,
  allMailboxes: Array<Pick<Mailbox, 'id' | 'name' | 'parentId'>>,
  separator = ' › ',
): string {
  const byId = new Map(allMailboxes.map(m => [m.id, m]));
  const names: string[] = [mailbox.name];
  const visited = new Set<string>([mailbox.id]);
  let parentId = mailbox.parentId;
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId);
    const parent = byId.get(parentId);
    if (!parent) break;
    names.unshift(parent.name);
    parentId = parent.parentId;
  }
  return names.join(separator);
}