"use client";

import { useState, useEffect, ReactNode } from "react";
import { renderSidebarHeading } from "@/components/layout/sidebar/sidebar-parts";
import { MailboxNode } from "@/lib/mailbox-tree";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useDragHoverOpen } from "@/hooks/use-drag-hover-open";

/** Whether the folder `id` is this node or below it. */
export const subtreeHas = (node: MailboxNode, id: string): boolean =>
  node.id === id || node.children.some((child) => subtreeHas(child, id));
/** Unread mail in the folders below a node (a shared account counts nothing itself). */
export const subtreeUnread = (node: MailboxNode): number =>
  node.children.reduce((sum, child) => sum + (child.unreadEmails ?? 0) + subtreeUnread(child), 0);

/** A folder the server gave a role (inbox, sent, trash...), as opposed to one the user made. */
export const isSystemFolder = (node: MailboxNode) => !!node.role;
/** Key of the single-account "Your folders" section in the collapsed set. */
export const OWN_FOLDERS_KEY = '__own__';
/** Prefix of a Pro account group's "Shared" section in the same set. */
export const SHARED_KEY_PREFIX = '__shared__:';

export function SidebarSectionHeader({
  label,
  expanded,
  onToggle,
  onSettings,
  settingsTitle,
  isCollapsed,
  first,
  icon,
  sub,
  testId,
  onContextMenu,
  status,
  onAdd,
  addTitle,
  railKey,
  dragProps,
  className,
  onDragHoverOpen,
  actions,
}: {
  label: string;
  /** Buttons of the section's own after Add and Settings (a plugin's header actions), drawn with SECTION_HEADER_BUTTON_CLASS. */
  actions?: ReactNode;
  expanded: boolean;
  onToggle: () => void;
  onSettings?: () => void;
  settingsTitle?: string;
  onAdd?: () => void;
  addTitle?: string;
  isCollapsed: boolean;
  first?: boolean;
  icon?: ReactNode;
  sub?: boolean;
  testId?: string;
  onContextMenu?: (event: React.MouseEvent) => void;
  /** A short note after the label, e.g. how many accounts have loaded. */
  status?: ReactNode;
  /** The folded column's item for the same thing (see SidebarRow). */
  railKey?: string;
  /** Makes the header a drag source (a shared account being reordered). */
  dragProps?: React.HTMLAttributes<HTMLDivElement> & { draggable?: boolean };
  className?: string;
  /** Opens the closed section when dragged mail rests on its heading (#1952). */
  onDragHoverOpen?: () => void;
}) {
  const { isDragging: mailDragging } = useDragDropContext();
  const [dragOver, setDragOver] = useState(false);
  useEffect(() => {
    if (!mailDragging) setDragOver(false);
  }, [mailDragging]);
  useDragHoverOpen(dragOver && mailDragging && !expanded && !isCollapsed && !!onDragHoverOpen, () => onDragHoverOpen?.());
  // Only watches where the drag is; the heading takes no drop.
  const hoverOpenHandlers = onDragHoverOpen && mailDragging && !expanded
    ? {
        onDragEnter: () => setDragOver(true),
        onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
          if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false);
        },
        onDrop: () => setDragOver(false),
      }
    : undefined;
  if (isCollapsed) {
    // One thin rule between sections. A sub-section (a shared account, the
    // folders inside a Pro account group) draws none: under a section's own
    // rule they stacked into a ladder of lines.
    return first || sub ? null : <div className="h-px bg-border mx-2.5 my-1.5" data-rail-separator="" aria-hidden />;
  }

  return renderSidebarHeading({
    label, expanded, onToggle, first, sub, icon, status, testId, onAdd, addTitle, onSettings, settingsTitle, actions, className,
    rowProps: { ...dragProps, ...hoverOpenHandlers, onContextMenu, "data-rail-key": railKey },
  });
}
