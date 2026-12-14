"use client";

import {
} from "@/components/icons";
import { MailboxNode } from "@/lib/mailbox-tree";
import {
} from "@/lib/keyword-nesting";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useMailboxDrop } from "@/hooks/use-mailbox-drop";
import { useSettingsStore } from "@/stores/settings-store";
import {
} from "@/lib/notification-mutes";
import { SidebarRow, getIconClass, getIconForMailbox } from "@/components/layout/sidebar/sidebar-row";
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
  const Icon = getIconForMailbox(node.role, false, false, node.id);
  const isSelected = selectedMailbox === node.id;
  return (
    <div data-testid="favorite-folder" data-favorite-id={node.id}>
      <SidebarRow
        icon={<Icon className={getIconClass(isSelected, false, colorful, node.role)} />}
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
