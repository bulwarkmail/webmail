"use client";

import { type MailboxNode } from "@/lib/mailbox-tree";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";
import { MailboxTreeRows } from "@/components/layout/sidebar/mailbox-tree";
import { type useTranslations } from "next-intl";

export interface CustomFoldersProps {
  collapsedCustomFolders: Set<string>;
  colorfulSidebarIcons: boolean;
  expandedFolders: Set<string>;
  handleFoldersHeaderContextMenu: (e: React.MouseEvent<Element, MouseEvent>) => void;
  isCollapsed: boolean;
  onCreateFolder: ((accountId?: string | undefined) => void) | undefined;
  t: ReturnType<typeof useTranslations<"sidebar">>;
  toggleCustomFolders: (key: string) => void;
  treeHandlers: { onToggleExpand: (id: string) => void; onToggleTagExpand: (id: string) => void; onMailboxContextMenu: (e: React.MouseEvent<Element, MouseEvent>, node: MailboxNode) => void; };
}

/**
 * The "Your folders" section: the user's own top-level folders, under a
 * heading of their own that collapses and offers to make a new one.
 */
export function renderCustomFolders(
  {
    collapsedCustomFolders, colorfulSidebarIcons, expandedFolders, handleFoldersHeaderContextMenu, isCollapsed,
    onCreateFolder, t, toggleCustomFolders, treeHandlers,
  }: CustomFoldersProps,
  key: string, tree: MailboxNode[], {
    sub = false,
    selected,
    onSelect,
    active = true,
    dragAccountId,
  }: {
    sub?: boolean;
    selected: string;
    onSelect?: (mailboxId: string) => void;
    active?: boolean;
    dragAccountId?: string | null;
  },
) {
  if (tree.length === 0) return null;
  const expanded = !collapsedCustomFolders.has(key);
  return (
    // A Pro account group already carries the folders menu for the whole group.
    <div data-testid="section-your-folders" onContextMenu={active && !sub ? handleFoldersHeaderContextMenu : undefined}>
      <SidebarSectionHeader
        label={t("your_folders")}
        expanded={expanded}
        onToggle={() => toggleCustomFolders(key)}
        onDragHoverOpen={() => toggleCustomFolders(key)}
        onAdd={active && onCreateFolder ? () => onCreateFolder() : undefined}
        addTitle={t("create_folder")}
        isCollapsed={isCollapsed}
        sub={sub}
        testId={`section-your-folders-header-${key}`}
      />
      {((expanded && !isCollapsed) || isCollapsed) && (
        <MailboxTreeRows
          nodes={tree}
          selectedMailbox={selected}
          expandedFolders={expandedFolders}
          onMailboxSelect={onSelect}
          onToggleExpand={treeHandlers.onToggleExpand}
          isCollapsed={isCollapsed}
          colorful={colorfulSidebarIcons}
          onContextMenu={active ? treeHandlers.onMailboxContextMenu : undefined}
          dragAccountId={dragAccountId}
          initials={tree.length > 1}
        />
      )}
    </div>
  );
}
