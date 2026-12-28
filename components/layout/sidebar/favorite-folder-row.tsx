"use client";

import { MailboxNode } from "@/lib/mailbox-tree";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useMailboxDrop } from "@/hooks/use-mailbox-drop";
import { useSettingsStore } from "@/stores/settings-store";
import { FolderIcon, SidebarRow } from "@/components/layout/sidebar/sidebar-row";
import { useFolderMoveToasts } from "@/components/layout/sidebar/mailbox-tree";

/**
 * A favourite folder (#1965): a shortcut at the top of the folder list to a
 * folder that stays where it is in the tree. It opens the folder, shows its
 * counts and takes dropped mail like the folder's own row.
 */
export function FavoriteFolderRow({
  node,
  label,
  selectedMailbox,
  onSelect,
  isCollapsed,
  colorful,
  onContextMenu,
}: {
  node: MailboxNode;
  label: string;
  selectedMailbox: string;
  onSelect?: (id: string) => void;
  isCollapsed: boolean;
  colorful: boolean;
  onContextMenu?: (e: React.MouseEvent, node: MailboxNode) => void;
}) {
  const { isDragging } = useDragDropContext();
  const { dropHandlers, isValidDropTarget } = useMailboxDrop({ mailbox: node, ...useFolderMoveToasts() });
  const countMode = useSettingsStore((s) => s.folderCountModes?.[node.id]);
  const isSelected = selectedMailbox === node.id;
  return (
    <div data-testid="favorite-folder" data-favorite-id={node.id}>
      <SidebarRow
        icon={<FolderIcon id={node.id} role={node.role} isSelected={isSelected} colorful={colorful} />}
        label={label}
        testRole={node.role}
        testShared={node.isShared}
        isSelected={isSelected}
        unread={node.unreadEmails}
        total={node.totalEmails}
        countMode={countMode}
        onClick={() => onSelect?.(node.id)}
        isCollapsed={isCollapsed}
        dropHandlers={isDragging ? (dropHandlers as Record<string, unknown>) : undefined}
        isValidDropTarget={isValidDropTarget}
        onContextMenu={onContextMenu ? (e) => onContextMenu(e, node) : undefined}
        railKey={`favorite:${node.id}`}
      />
    </div>
  );
}
