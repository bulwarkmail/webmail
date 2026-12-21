"use client";

import { useState, useEffect, ReactNode } from "react";
import {
  ChevronRight,
  ChevronDown,
  Settings,
  Plus,
} from "@/components/icons";
import { cn } from "@/lib/cn";
import { MailboxNode } from "@/lib/mailbox-tree";
import {
} from "@/lib/keyword-nesting";
import { IconButton } from "@/components/ui/icon-button";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useDragHoverOpen } from "@/hooks/use-drag-hover-open";
import {
} from "@/lib/notification-mutes";

/** Whether the folder `id` is this node or below it. */
export const subtreeHas = (node: MailboxNode, id: string): boolean =>
  node.id === id || node.children.some((child) => subtreeHas(child, id));
/** Unread mail in the folders below a node (a shared account counts nothing itself). */
export const subtreeUnread = (node: MailboxNode): number =>
  node.children.reduce((sum, child) => sum + (child.unreadEmails ?? 0) + subtreeUnread(child), 0);

/**
 * The look of a section header's buttons: 24px with a muted hover so they fit
 * the header line and don't run into the folder row below, whose selection
 * uses the accent colour. Large targets still get the 44px hit area from the
 * Button.
 */
export const SECTION_HEADER_BUTTON_CLASS =
  "-my-0.5 h-6 w-6 rounded-md text-muted-foreground/70 hover:bg-muted hover:text-foreground opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100 transition-opacity";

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

  const spacingClass = sub
    ? "mx-2 px-2 pt-2 pb-1"
    : first
      ? "mx-2 px-2 pt-2.5 pb-1"
      // The rule is a straight line of its own: a border-t on this rounded
      // row curved up at both ends.
      : "relative mx-2 mt-2 px-2 pt-2.5 pb-1 before:absolute before:inset-x-0 before:top-0 before:h-px before:bg-border/60";
  const textClass = sub
    ? "text-xs font-medium text-muted-foreground truncate"
    : "text-[0.6875rem] font-semibold uppercase tracking-wider text-muted-foreground truncate";

  // The toggle is one button; Add and Settings are buttons beside it, not
  // inside it (a button in a button is one control to the keyboard), drawn
  // with SECTION_HEADER_BUTTON_CLASS.
  const headerButtonClass = SECTION_HEADER_BUTTON_CLASS;
  return (
    <div
      {...dragProps}
      {...hoverOpenHandlers}
      onContextMenu={onContextMenu}
      data-rail-key={railKey}
      className={cn(
        "group flex items-center select-none rounded-md hover:bg-muted/40 transition-colors",
        spacingClass,
        className
      )}
    >
      <button
        type="button"
        onClick={onToggle}
        data-testid={testId}
        data-section-name={label}
        data-expanded={expanded ? 'true' : 'false'}
        aria-expanded={expanded}
        className="flex flex-1 min-w-0 items-center text-start rounded-sm focus-visible:outline-hidden"
      >
        {expanded ? (
          <ChevronDown className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
        ) : (
          <ChevronRight className="w-3.5 h-3.5 text-muted-foreground flex-shrink-0" />
        )}
        {icon && <span className="ms-1.5 flex-shrink-0">{icon}</span>}
        <span className={cn(textClass, "ms-1.5")} title={label}>
          {label}
        </span>
        {status}
      </button>
      {onAdd && addTitle && (
        <IconButton
          label={addTitle}
          onClick={onAdd}
          className={headerButtonClass}
        >
          <Plus className="w-3.5 h-3.5" />
        </IconButton>
      )}
      {onSettings && settingsTitle && (
        <IconButton
          label={settingsTitle}
          onClick={onSettings}
          className={headerButtonClass}
        >
          <Settings className="w-3.5 h-3.5" />
        </IconButton>
      )}
      {actions}
    </div>
  );
}
