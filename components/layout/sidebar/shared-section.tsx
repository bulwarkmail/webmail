"use client";

import { type MailboxNode } from "@/lib/mailbox-tree";
import { SidebarSectionHeader, subtreeHas, subtreeUnread } from "@/components/layout/sidebar/section-header";
import { compactSharedMailbox } from "@/lib/compact-shared-mailbox";
import { renderScheduledRow, type ScheduledRowProps } from "./scheduled-row";
import { MailboxTreeRows } from "@/components/layout/sidebar/mailbox-tree";
import { newRootFolderField, type FolderNaming } from "@/components/layout/sidebar/folder-naming";
import { SharedAccountTags } from "@/components/layout/sidebar/tags";
import { SidebarRow } from "@/components/layout/sidebar/sidebar-row";
import { SharedAccountAvatar } from "@/components/layout/sidebar/shared-account-avatar";
import { type useTranslations } from "next-intl";

export interface SharedSectionProps {
  activeAccountId: string | null;
  colorfulSidebarIcons: boolean;
  compactSharedMailboxes: boolean;
  endSharedAccountDrag: () => void;
  expandedFolders: Set<string>;
  expandedSharedAccounts: Set<string>;
  expandedTags: Set<string>;
  folderNaming: FolderNaming | null;
  handleCompactSharedContextMenu: (e: React.MouseEvent<Element, MouseEvent>, node: MailboxNode, inboxId: string, accountId: string | undefined, inboxHasSubfolders: boolean) => void;
  handleSharedAccountContextMenu: (e: React.MouseEvent<Element, MouseEvent>, accountId: string) => void;
  isCollapsed: boolean;
  isServerScheduledNode: (n: MailboxNode) => boolean;
  onTagSelect: ((keywordId: string | null, accountId?: string | null | undefined) => void) | undefined;
  scheduledRows: ScheduledRowProps;
  scheduledTotalByAccount: Record<string, number> | undefined;
  selectedKeyword: string | null;
  selectedKeywordAccountId: string | null;
  setRailOpen: React.Dispatch<React.SetStateAction<boolean>>;
  sharedAccountDropTarget: (accountId: string, index: number, ids: (string | undefined)[]) => { className: string | undefined; handlers: { onDragOver: (e: React.DragEvent<Element>) => void; onDragLeave: (e: React.DragEvent<Element>) => void; onDrop: (e: React.DragEvent<Element>) => void; }; };
  sharedAccountMenuId: (accountId?: string | undefined) => string | undefined;
  startSharedAccountDrag: (e: React.DragEvent<Element>, accountId: string) => void;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  toggleSharedAccount: (id: string) => void;
  treeHandlers: { onToggleExpand: (id: string) => void; onToggleTagExpand: (id: string) => void; onMailboxContextMenu: (e: React.MouseEvent<Element, MouseEvent>, node: MailboxNode) => void; };
}

/**
 * The Shared section: the group and delegated mailboxes a login can reach.
 * With several logins in the Pro sidebar each one gets its own, inside its
 * group (#1486). Only the active login's has menus, its Scheduled rows and its
 * shared tags, as with the folders of the other logins.
 */
export function renderSharedSection(
  {
    activeAccountId, colorfulSidebarIcons, compactSharedMailboxes, endSharedAccountDrag, expandedFolders,
    expandedSharedAccounts, expandedTags, folderNaming, handleCompactSharedContextMenu, handleSharedAccountContextMenu,
    isCollapsed, isServerScheduledNode, onTagSelect, scheduledRows, scheduledTotalByAccount, selectedKeyword,
    selectedKeywordAccountId, setRailOpen, sharedAccountDropTarget, sharedAccountMenuId,
    startSharedAccountDrag, t, toggleSharedAccount, treeHandlers,
  }: SharedSectionProps,
  accounts: MailboxNode[], {
    sub = false,
    expanded,
    onToggle,
    selected,
    onSelect,
    active = true,
  }: {
    sub?: boolean;
    expanded: boolean;
    onToggle: () => void;
    selected: string;
    onSelect?: (mailboxId: string) => void;
    active?: boolean;
  },
) {
  if (accounts.length === 0) return null;
  // Only the active login's own section, unfolded, with something to swap.
  const reorderable = active && !isCollapsed && accounts.length > 1;
  const reorderIds = accounts.map((account) => sharedAccountMenuId(account.accountId));
  return (
    <div data-testid={sub ? "section-shared-in-account" : undefined}>
      <SidebarSectionHeader
        label={t("shared")}
        expanded={expanded}
        onToggle={onToggle}
        onDragHoverOpen={onToggle}
        isCollapsed={isCollapsed}
        sub={sub}
        testId="section-shared"
      />
      {((expanded && !isCollapsed) || isCollapsed) && (
        <>
          {accounts.map((sharedAccount, index) => {
            const menuAccountId = sharedAccountMenuId(sharedAccount.accountId);
            // Where the account gets the app's own Scheduled row, its server
            // Scheduled folder is left out, as in the user's own folders. A
            // compact row shows the app's one only while sends are pending. (#495)
            const goesCompact = compactSharedMailboxes && sharedAccount.children.some((child) => child.role === 'inbox');
            const showsOwnScheduled = active && !!menuAccountId
              && (!goesCompact || (scheduledTotalByAccount?.[menuAccountId] ?? 0) > 0);
            const account = showsOwnScheduled && sharedAccount.children.some(isServerScheduledNode)
              ? { ...sharedAccount, children: sharedAccount.children.filter((child) => !isServerScheduledNode(child)) }
              : sharedAccount;
            const accountExpanded = expandedSharedAccounts.has(account.id);
            const compact = compactSharedMailboxes ? compactSharedMailbox(account) : null;
            const reorderId = reorderable ? menuAccountId : undefined;
            const dropTarget = reorderId ? sharedAccountDropTarget(reorderId, index, reorderIds) : undefined;
            if (compact) {
              // A row without folders below it has no chevron, so what
              // else hangs below it (Scheduled, tags) stays shown.
              const compactExpanded = !isCollapsed
                && (expandedFolders.has(compact.id) || compact.children.length === 0);
              const scheduledCount = active && menuAccountId ? (scheduledTotalByAccount?.[menuAccountId] ?? 0) : 0;
              const scheduledRow = () => scheduledCount > 0
                && renderScheduledRow(scheduledRows, `${account.id}-scheduled`, { accountId: menuAccountId, depth: 1 });
              // Scheduled goes after Drafts, as under a header row; with
              // Drafts left out (empty), after the other folders.
              const hasDrafts = compact.children.some((child) => child.role === 'drafts');
              // "Mark subfolders read" covers the inbox's own subfolders
              // only, not the account's folders listed below the row.
              const inboxHasSubfolders = (account.children.find((child) => child.id === compact.id)?.children.length ?? 0) > 0;
              return (
                <div key={account.id} data-testid="compact-shared-mailbox" {...dropTarget?.handlers} className={dropTarget?.className}>
                  <MailboxTreeRows
                    nodes={[compact]}
                    sharedAccountName={account.name}
                    selectedMailbox={selected}
                    expandedFolders={expandedFolders}
                    onMailboxSelect={onSelect}
                    onToggleExpand={treeHandlers.onToggleExpand}
                    isCollapsed={isCollapsed}
                    colorful={colorfulSidebarIcons}
                    onContextMenu={active ? (e, node) => handleCompactSharedContextMenu(e, node, compact.id, menuAccountId, inboxHasSubfolders) : undefined}
                    pickOnly={!active}
                    renderAfterChild={(child) => child.role === 'drafts' && scheduledRow()}
                    onRowDragStart={reorderId ? (e) => startSharedAccountDrag(e, reorderId) : undefined}
                    onRowDragEnd={reorderId ? endSharedAccountDrag : undefined}
                  />
                  {active && menuAccountId && !isCollapsed && newRootFolderField(folderNaming, menuAccountId, 1)}
                  {compactExpanded && !hasDrafts && scheduledRow()}
                  {active && compactExpanded && menuAccountId && activeAccountId && (
                    <SharedAccountTags
                      loginId={activeAccountId}
                      accountId={menuAccountId}
                      selectedKeyword={selectedKeywordAccountId === menuAccountId ? selectedKeyword : null}
                      expandedTags={expandedTags}
                      onTagSelect={onTagSelect}
                      onToggleExpand={treeHandlers.onToggleTagExpand}
                      colorful={colorfulSidebarIcons}
                    />
                  )}
                </div>
              );
            }
            if (isCollapsed) {
              // Folded, a shared account is one item: its inbox opens, or
              // without one the drawer with the account unfolded. It was
              // left out, and only its heading's rule stayed behind.
              const inbox = account.children.find((child) => child.role === 'inbox');
              const selectedHere = !!selected && subtreeHas(account, selected);
              return (
                <SidebarRow
                  key={account.id}
                  icon={
<SharedAccountAvatar accountId={sharedAccount.accountId} name={account.name} title={null} />
                  }
                  label={account.name}
                  isSelected={selectedHere}
                  unread={subtreeUnread(account)}
                  onClick={() => {
                    if (inbox) { onSelect?.(inbox.id); return; }
                    if (!expanded) onToggle();
                    if (!accountExpanded) toggleSharedAccount(account.id);
                    setRailOpen(true);
                  }}
                  isCollapsed
                  testShared
                  railKey={account.id}
                />
              );
            }
            return (
              <div key={account.id} {...dropTarget?.handlers} className={dropTarget?.className}>
                <SidebarSectionHeader
                  label={account.name}
                  expanded={accountExpanded}
                  onToggle={() => toggleSharedAccount(account.id)}
                  onDragHoverOpen={() => toggleSharedAccount(account.id)}
                  rootDropAccountId={active && menuAccountId ? menuAccountId : undefined}
                  isCollapsed={isCollapsed}
                  sub
                  icon={
<SharedAccountAvatar accountId={sharedAccount.accountId} name={account.name} />
                  }
                  testId="section-shared-account"
                  railKey={account.id}
                  onContextMenu={active && menuAccountId
                    ? (e) => handleSharedAccountContextMenu(e, menuAccountId)
                    : undefined}
                  dragProps={reorderId ? {
                    draggable: true,
                    onDragStart: (e) => startSharedAccountDrag(e, reorderId),
                    onDragEnd: endSharedAccountDrag,
                  } : undefined}
                />
                {accountExpanded && !isCollapsed && (
                  <>
                    {active && menuAccountId && newRootFolderField(folderNaming, menuAccountId)}
                    <MailboxTreeRows
                      nodes={account.children}
                      selectedMailbox={selected}
                      expandedFolders={expandedFolders}
                      onMailboxSelect={onSelect}
                      onToggleExpand={treeHandlers.onToggleExpand}
                      isCollapsed={isCollapsed}
                      colorful={colorfulSidebarIcons}
                      onContextMenu={active ? treeHandlers.onMailboxContextMenu : undefined}
                      pickOnly={!active}
                      renderAfterNode={(child) => <>
                        {active && child.role === 'drafts' && menuAccountId
                          && renderScheduledRow(scheduledRows, `${account.id}-scheduled`, { accountId: menuAccountId })}
                      </>}
                    />
                    {active && menuAccountId && !account.children.some((child) => child.role === 'drafts')
                      && renderScheduledRow(scheduledRows, `${account.id}-scheduled`, { accountId: menuAccountId })}
                    {active && menuAccountId && activeAccountId && (
                      <SharedAccountTags
                        loginId={activeAccountId}
                        accountId={menuAccountId}
                        selectedKeyword={selectedKeywordAccountId === menuAccountId ? selectedKeyword : null}
                        expandedTags={expandedTags}
                        onTagSelect={onTagSelect}
                        onToggleExpand={treeHandlers.onToggleTagExpand}
                        colorful={colorfulSidebarIcons}
                      />
                    )}
                  </>
                )}
              </div>
            );
          })}
        </>
      )}
    </div>
  );
}
