"use client";

import { type MailboxNode } from "@/lib/mailbox-tree";
import { SidebarSectionHeader } from "@/components/layout/sidebar/section-header";
import { MailboxTreeRows } from "@/components/layout/sidebar/mailbox-tree";
import { newRootFolderField, type FolderNaming } from "@/components/layout/sidebar/folder-naming";
import { type useTranslations } from "next-intl";

export interface CustomFoldersProps {
  collapsedCustomFolders: Set<string>;
  colorfulSidebarIcons: boolean;
  expandedFolders: Set<string>;
  folderNaming: FolderNaming | null;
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
    collapsedCustomFolders, colorfulSidebarIcons, expandedFolders, folderNaming, handleFoldersHeaderContextMenu, isCollapsed,
    onCreateFolder, t, toggleCustomFolders, treeHandlers,
  }: CustomFoldersProps,
  key: string, tree: MailboxNode[], {
    sub = false,
    selected,
    onSelect,
    active = true,
    dragAccountId,
    baseDepth,
  }: {
    sub?: boolean;
    selected: string;
    onSelect?: (mailboxId: string) => void;
    active?: boolean;
    dragAccountId?: string | null;
    /** Set where the account is a row and its folders one tree under it: no heading of their own, this deep. */
    baseDepth?: number;
  },
) {
  // The first folder of one's own is named where the section will be.
  const newFolder = active && !isCollapsed ? newRootFolderField(folderNaming, undefined, baseDepth) : null;
  if (tree.length === 0) return newFolder;
  const headed = baseDepth === undefined;
  const expanded = !headed || !collapsedCustomFolders.has(key);
  return (
    // A Pro account group already carries the folders menu for the whole group.
    <div data-testid="section-your-folders" onContextMenu={active && !sub ? handleFoldersHeaderContextMenu : undefined}>
      {headed && <SidebarSectionHeader
        label={t("your_folders")}
        expanded={expanded}
        onToggle={() => toggleCustomFolders(key)}
        onDragHoverOpen={() => toggleCustomFolders(key)}
        rootDropAccountId={active ? null : undefined}
        onAdd={active && onCreateFolder ? () => onCreateFolder() : undefined}
        addTitle={t("create_folder")}
        isCollapsed={isCollapsed}
        sub={sub}
        testId={`section-your-folders-header-${key}`}
      />}
      {((expanded && !isCollapsed) || isCollapsed) && (<>
        {newFolder}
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
          baseDepth={baseDepth}
        />
      </>)}
    </div>
  );
}
