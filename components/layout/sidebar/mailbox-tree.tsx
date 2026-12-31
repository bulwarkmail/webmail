"use client";

import { memo, useContext, useEffect, useState, useMemo, Fragment } from "react";
import { useTranslations } from "next-intl";
import {
  ChevronDown,
} from "@/components/icons";
import { SharedAccountAvatar } from "@/components/layout/sidebar/shared-account-avatar";
import { MailboxNode } from "@/lib/mailbox-tree";
import { useMailboxLabels } from "@/hooks/use-mailbox-labels";
import { samePropsExcept, selectionWithin } from "@/lib/props-equal";
import { siblingLabels } from "@/lib/plugin-mailbox-labels";
import { localizeMailboxName } from "@/lib/mailbox-label";
import { useDragDropContext } from "@/contexts/drag-drop-context";
import { useMailboxDrop } from "@/hooks/use-mailbox-drop";
import { useDragHoverOpen } from "@/hooks/use-drag-hover-open";
import { MAILBOX_DRAG_MIME } from "@/components/pro/pro-shell-drop";
import { canDropFolderOnTarget, canMoveMailbox, isMailboxDescendantOrSelf, isTrashOrBelow } from "@/lib/folder-tree-dnd";
import { carriesFolderMove, useFolderDrag } from "./folder-drag";
import { useAuthStore } from "@/stores/auth-store";
import { useSettingsStore } from "@/stores/settings-store";
import { type EmailRestoreBatch, type CrossAccountMoveReceipt } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";
import { toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { useIsEmbedded } from "@/hooks/use-is-embedded";
import { usePaneId } from "@/hooks/use-pane-context";
import { FolderTabMenuContext, openFolderInTab } from "./folder-tabs";
import { FolderNameField, useFolderNaming } from "./folder-naming";
import { folderPlace, useMailAsk } from "@/components/email/mail-ask";
import {
  isMailboxMuted,
} from "@/lib/notification-mutes";
import { batchToastTitle } from "@/lib/selection-toast";
import { FolderInitial, SidebarRow, getIconClass, getIconForMailbox, useChosenFolderIcon } from "@/components/layout/sidebar/sidebar-row";
import { subtreeUnread } from "@/components/layout/sidebar/section-header";
import { useEmailStore } from "@/stores/email-store";

/** Whether new mail in this folder of the active login stays silent (#1169). */
function useMutedMailbox(node: MailboxNode | null): boolean {
  const client = useAuthStore((s) => s.client);
  return useSettingsStore((s) => {
    if (!node || !client) return false;
    return isMailboxMuted(s.notificationMutes, node.accountId || client.getAccountId(), node.originalId || node.id);
  });
}

/**
 * A folder row draws again only when something it shows changed. The
 * selected folder matters to a row only when it is the row or one of the
 * folders under it: every folder click drew the whole folder list again.
 */
export function sameTreeItemProps(a: MailboxTreeItemProps, b: MailboxTreeItemProps): boolean {
  return samePropsExcept(a, b, { selectedMailbox: sameSelection });
}

const sameSelection = (a: MailboxTreeItemProps, b: MailboxTreeItemProps) =>
  selectionWithin(a.node, a.selectedMailbox) === selectionWithin(b.node, b.selectedMailbox);

interface MailboxTreeItemProps {
  displayAlias?: string;
  node: MailboxNode;
  selectedMailbox: string;
  expandedFolders: Set<string>;
  onMailboxSelect?: (id: string) => void;
  onToggleExpand: (id: string) => void;
  isCollapsed: boolean;
  colorful: boolean;
  onContextMenu?: (e: React.MouseEvent, node: MailboxNode) => void;
  /** Connected-account id this folder is listed under; null = active account.
   *  Travels in the folder-drag payload so a folder tab fetches through the
   *  right client, and tells a message drop which login the folder is in. */
  dragAccountId?: string | null;
  /** Login id stamped on Unread/Recent rows so F2 acts on that login's folder. */
  rowLoginId?: string;
  /** Listed for opening only: no drag, no message drop, no mute state. For
   *  another login's shared mailboxes, which the active login can't reach. */
  pickOnly?: boolean;
  /** Set when this node is a shared account's inbox standing for the whole
   *  account (compact shared mailboxes, #1342): the row is named after the
   *  account and carries its icon. */
  sharedAccountName?: string;
  /** Rendered after each direct child's subtree, e.g. the Scheduled row after
   *  Drafts. Not passed further down. */
  renderAfterChild?: (child: MailboxNode) => React.ReactNode;
  /** Folded: several folders of one's own are listed, so each carries its
   *  first letter. One alone is a plain folder. */
  initials?: boolean;
  /** Makes this row (not its subfolders) a drag source for reordering the
   *  shared account it stands for, next to the folder-to-tab drag. */
  onRowDragStart?: (e: React.DragEvent) => void;
  onRowDragEnd?: () => void;
  /** The rows hang under a row of their own (their account's): so much deeper. */
  baseDepth?: number;
}

const MAILBOX_ROW_BATCH = 250;
export const MAX_AUTO_EXPANDED_MAILBOXES = 1000;

/** Render a bounded number of visible folders, keeping each subtree together
 * in traversal order. Paging siblings alone still mounts thousands of rows
 * when several expanded folders each have many children. */
export function MailboxTreeRows({
  nodes,
  renderAfterNode,
  renderAfterChild,
  ...props
}: Omit<MailboxTreeItemProps, 'node'> & {
  nodes: MailboxNode[];
  renderAfterNode?: (node: MailboxNode) => React.ReactNode;
}) {
  const t = useTranslations('sidebar');
  const labels = useMailboxLabels();
  const [limit, setLimit] = useState(MAILBOX_ROW_BATCH);
  const rows = useMemo(() => {
    const result: { node: MailboxNode; alias?: string; root: boolean; after: React.ReactNode[] }[] = [];
    const walk = (items: MailboxNode[], depth: number) => {
      const aliases = siblingLabels(items, labels, n =>
        localizeMailboxName(n.role, n.name, k => t(`mailboxes.${k}`)));
      for (const node of items) {
        result.push({ node, alias: aliases?.get(node), root: depth === 0, after: [] });
        if (!props.isCollapsed && props.expandedFolders.has(node.id)) walk(node.children, depth + 1);
        // Scheduled belongs after Drafts and its descendants, even when a
        // batch ends inside that subtree. Compact shared accounts attach it
        // to a direct child; ordinary sections attach it to a root folder.
        const after = depth === 0 ? renderAfterNode?.(node) : depth === 1 ? renderAfterChild?.(node) : null;
        if (after) result[result.length - 1].after.push(after);
      }
    };
    walk(nodes, 0);
    return result;
  }, [nodes, labels, t, props.isCollapsed, props.expandedFolders, renderAfterNode, renderAfterChild]);
  // Keep a folder opened from search or a keyboard shortcut visible, along
  // with its preceding parents, without resetting paging on unread updates.
  const selectedIndex = rows.findIndex(({ node }) => node.id === props.selectedMailbox);
  // The folder being named, among the active login's: only those have a menu.
  // Renames triggered from Unread/Recent place their field in FolderListSections, and
  // another login's open folder is renamed in a dialog (FolderNameFallback).
  const naming = useFolderNaming();
  const namedElsewhere = naming?.request.kind === 'rename' && (!!naming.request.section || !!naming.request.targetLoginId);
  const named = !naming || namedElsewhere || props.isCollapsed || !props.onContextMenu ? null
    : naming.request.kind === 'rename' ? naming.request.mailboxId : naming.request.parentId;
  const namedIndex = named ? rows.findIndex(({ node }) => node.id === named) : -1;
  const visibleCount = Math.max(limit, selectedIndex + 1, namedIndex + 1);
  const { baseDepth = 0 } = props;
  // Its questions too: they take the folder's row (useRowAsk in the sidebar).
  const ask = useMailAsk();
  const place = (id: string) => folderPlace(id, props.dragAccountId);
  const asks = (id: string) => ask?.askingAt === place(id) && (!!props.onContextMenu || !!props.dragAccountId) && !props.isCollapsed;
  return <>
    {rows.slice(0, visibleCount).map(({ node, alias, root, after }, index) => {
      const row = (
        <MailboxTreeItem
          {...props}
          node={node}
          displayAlias={alias}
          sharedAccountName={root ? props.sharedAccountName : undefined}
          initials={root ? props.initials : false}
          onRowDragStart={root ? props.onRowDragStart : undefined}
          onRowDragEnd={root ? props.onRowDragEnd : undefined}
        />
      );
      return (
      <Fragment key={node.id}>
        {naming?.request.kind === 'rename' && index === namedIndex
          ? <FolderNameField naming={naming} depth={node.depth + baseDepth} />
          : ask && asks(node.id) ? ask.place(place(node.id), row) : row}
        {naming?.request.kind === 'create' && index === namedIndex && <FolderNameField naming={naming} depth={node.depth + baseDepth + 1} />}
        {after.map((item, index) => <Fragment key={index}>{item}</Fragment>)}
      </Fragment>
      );
    })}
    {visibleCount < rows.length && (
      <SidebarRow
        icon={<ChevronDown className="w-4 h-4 text-muted-foreground" />}
        label={t('show_more')}
        depth={props.baseDepth ?? 0}
        isSelected={false}
        isCollapsed={props.isCollapsed}
        onClick={() => setLimit(visibleCount + MAILBOX_ROW_BATCH)}
      />
    )}
  </>;
}

export const MailboxTreeItem = memo(MailboxTreeItemRow, sameTreeItemProps);

/** What a folder row says when mail dropped on it moved, or didn't. */
export function useFolderMoveToasts() {
  const tNotifications = useTranslations('notifications');
  const tListExtra = useTranslations('mail_list_extra');
  const tRoot = useTranslations();
  return {
    onSuccess: (count: number, mailboxName: string, restore: EmailRestoreBatch[] | null, receipts: CrossAccountMoveReceipt[]) => {
      // One line: "Moved to Family", not "Email moved. Moved to Family." (mail-18)
      toastWithUndo(
        count === 1
          ? tListExtra('moved_to', { mailbox: mailboxName })
          : batchToastTitle(tRoot, 'move', count, useSettingsStore.getState().disableThreading, mailboxName),
        undoMoveAction(useEmailStore.getState, useAuthStore.getState().client, restore, undoLabels(tNotifications), receipts),
      );
    },
    onError: () => {
      toast.error(tNotifications('move_failed'), tNotifications('move_error'));
    },
  };
}

function MailboxTreeItemRow({
  displayAlias,
  node,
  selectedMailbox,
  expandedFolders,
  onMailboxSelect,
  onToggleExpand,
  isCollapsed,
  colorful,
  onContextMenu,
  dragAccountId = null,
  rowLoginId,
  pickOnly = false,
  sharedAccountName,
  initials = false,
  onRowDragStart,
  onRowDragEnd,
  baseDepth = 0,
}: MailboxTreeItemProps) {
  const tSidebar = useTranslations('sidebar');
  const moveToasts = useFolderMoveToasts();
  const hasChildren = node.children.length > 0;
  const isExpanded = expandedFolders.has(node.id);
  // Folded, no subfolders show, so no folder is drawn open.
  const isVirtualNode = node.id.startsWith('shared-');
  const chosenIcon = useChosenFolderIcon(isVirtualNode || dragAccountId ? null : node.id, node.role);
  const Icon = chosenIcon ?? getIconForMailbox(node.role, hasChildren, isExpanded && !isCollapsed, node.id);
  const isSelected = selectedMailbox === node.id;
  const label = sharedAccountName ?? displayAlias ?? localizeMailboxName(node.role, node.name, (k) => tSidebar(`mailboxes.${k}`));
  // Folded to icons, eight folders of one's own were eight identical folder
  // icons (p2-9): each carries its first letter inside the folder glyph.
  const letterIcon = isCollapsed && initials && !chosenIcon && !node.role && !sharedAccountName && !isVirtualNode;
  // Only for the active login's folders: its client tells a missing
  // accountId (own mailbox) apart.
  const muted = useMutedMailbox(isVirtualNode || dragAccountId || pickOnly ? null : node);

  const isEmbedded = useIsEmbedded();
  const folderDrag = useFolderDrag();
  const [folderDragOver, setFolderDragOver] = useState(false);
  const draggingFolder = folderDrag?.draggedFolder ?? null;
  useEffect(() => {
    if (!draggingFolder) setFolderDragOver(false);
  }, [draggingFolder]);
  // Pro shell only: folder rows are drag sources so a folder can be dropped
  // onto a tab strip / pane and open as its own tab. Native HTML5 DnD - the
  // Pro shell's drop targets live outside any dnd-kit context.
  const tabDrag = isEmbedded && !isVirtualNode && !pickOnly;
  // Active login's own non-system folders can also be dragged onto another
  // folder in the sidebar to reparent them (desktop fine-pointer only).
  const folderMoveDrag = !!folderDrag?.enabled && !pickOnly && !dragAccountId && canMoveMailbox(node);
  const paneId = usePaneId();
  const openTabMenu = useContext(FolderTabMenuContext);
  const folderRef = { mailboxId: node.id, name: label, accountId: dragAccountId ?? null };
  // A middle click opens the folder in a tab in front, with Shift behind this one, and
  // leaves the list on the folder it shows. Its press would start the browser's autoscroll.
  const middleClickHandlers = tabDrag ? {
    onMouseDown: (e: React.MouseEvent) => { if (e.button === 1) e.preventDefault(); },
    onAuxClick: (e: React.MouseEvent) => {
      if (e.button !== 1) return;
      e.preventDefault();
      openFolderInTab(folderRef, paneId, e.shiftKey ? "background" : "front");
    },
  } : undefined;
  const folderDragHandlers: Record<string, unknown> | undefined =
    tabDrag || folderMoveDrag || onRowDragStart
      ? {
          draggable: true,
          ...(folderMoveDrag ? {
            onMouseDown: (e: React.MouseEvent) => {
              if (tabDrag && e.button === 1) e.preventDefault();
              if (e.button === 0) folderDrag?.recordPointerDown(e);
            },
            onMouseUp: () => folderDrag?.clearPointerDown(true),
            onPointerDown: (e: React.PointerEvent) => {
              if (e.pointerType === 'touch' || e.button === 0) folderDrag?.recordPointerDown(e);
            },
            onPointerUp: () => folderDrag?.clearPointerDown(true),
            // Keep touch gesture marked across pointercancel when native drag takes over.
            onPointerCancel: () => folderDrag?.clearPointerDown(false),
          } : {}),
          onDragStart: (e: React.DragEvent) => {
            const touchDrag = folderMoveDrag && !!folderDrag?.isTouchGesture();
            if (touchDrag && !tabDrag && !onRowDragStart) {
              e.preventDefault();
              return;
            }
            if (tabDrag) {
              e.dataTransfer.setData(
                MAILBOX_DRAG_MIME,
                JSON.stringify({ mailboxId: node.id, name: label, accountId: dragAccountId }),
              );
              e.dataTransfer.effectAllowed = folderMoveDrag && !touchDrag ? 'copyMove' : 'copy';
            }
            if (folderMoveDrag && !touchDrag) {
              folderDrag?.startFolderDrag(node, e);
            }
            onRowDragStart?.(e);
          },
          onDragEnd: () => {
            if (folderMoveDrag) folderDrag?.endFolderDrag();
            onRowDragEnd?.();
          },
        }
      : undefined;

  const { isDragging: globalDragging } = useDragDropContext();
  const { dropHandlers, isValidDropTarget, isDropTarget } = useMailboxDrop({
    mailbox: node,
    accountId: dragAccountId ?? undefined,
    ...moveToasts,
  });

  const canReceiveFolderDrop = !!draggingFolder && !pickOnly && !dragAccountId && !isVirtualNode
    && canDropFolderOnTarget(draggingFolder, node.id, folderDrag?.mailboxes ?? []);
  const folderDropHandlers: Record<string, unknown> | undefined =
    draggingFolder && !pickOnly && !dragAccountId && !isVirtualNode
      ? {
          onDragEnter: (e: React.DragEvent<HTMLDivElement>) => {
            if (!carriesFolderMove(e)) return;
            e.preventDefault();
            e.stopPropagation();
            if (folderDrag?.movedPastThreshold(e)) setFolderDragOver(true);
          },
          onDragOver: (e: React.DragEvent<HTMLDivElement>) => {
            if (!carriesFolderMove(e)) return;
            e.preventDefault();
            e.stopPropagation();
            const past = folderDrag?.movedPastThreshold(e) ?? false;
            if (past && canReceiveFolderDrop) {
              e.dataTransfer.dropEffect = 'move';
              if (!folderDragOver) setFolderDragOver(true);
            } else {
              e.dataTransfer.dropEffect = 'none';
              if (past && !folderDragOver) setFolderDragOver(true);
              if (!past && folderDragOver) setFolderDragOver(false);
            }
          },
          onDragLeave: (e: React.DragEvent<HTMLDivElement>) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFolderDragOver(false);
          },
          onDrop: (e: React.DragEvent<HTMLDivElement>) => {
            if (!carriesFolderMove(e)) return;
            e.preventDefault();
            e.stopPropagation();
            setFolderDragOver(false);
            if (folderDrag?.movedPastThreshold(e) && canReceiveFolderDrop) {
              folderDrag.dropOnParent(node.id);
            } else {
              folderDrag?.endFolderDrag();
            }
          },
        }
      : undefined;

  // Dragged mail or a dragged folder resting on a closed folder opens it, so a
  // subfolder can take the drop (#1952, #2480). It stays open afterwards.
  const folderHoverOpens = folderDragOver
    && !!draggingFolder
    && !isMailboxDescendantOrSelf(node.id, draggingFolder.id, folderDrag?.mailboxes ?? [])
    && !isTrashOrBelow(node.id, folderDrag?.mailboxes ?? []);
  useDragHoverOpen(
    ((!!isDropTarget && globalDragging) || folderHoverOpens) && !pickOnly && hasChildren && !isExpanded && !isCollapsed,
    () => onToggleExpand(node.id),
  );

  return (
    <>
      <SidebarRow
        icon={sharedAccountName
          ? (
<SharedAccountAvatar accountId={node.accountId} name={sharedAccountName} title={null} />
          )
          : letterIcon
            ? <FolderInitial name={label} className={getIconClass(isSelected, false, false)} />
            : <Icon className={getIconClass(isSelected, isVirtualNode, colorful, node.role)} />}
        label={label}
        originalName={displayAlias && !sharedAccountName ? node.name : undefined}
        testRole={node.role}
        testName={node.name}
        testMailboxId={node.id}
        testLoginId={rowLoginId ?? dragAccountId ?? undefined}
        testShared={node.isShared}
        depth={node.depth + baseDepth}
        isSelected={isSelected}
        isVirtual={isVirtualNode}
        unread={node.unreadEmails}
        total={node.totalEmails}
        onClick={() => onMailboxSelect?.(node.id)}
        hasChildren={hasChildren}
        isExpanded={isExpanded}
        onExpandToggle={() => onToggleExpand(node.id)}
        isCollapsed={isCollapsed}
        dropHandlers={
          folderDragHandlers || folderDropHandlers || (globalDragging && !pickOnly)
            ? {
                ...(middleClickHandlers ?? {}),
                ...(folderDragHandlers ?? {}),
                ...(globalDragging && !pickOnly ? (dropHandlers as Record<string, unknown>) : {}),
                ...(folderDropHandlers && !globalDragging ? folderDropHandlers : {}),
              }
            : undefined
        }
        isValidDropTarget={(isValidDropTarget && !pickOnly) || (folderDragOver && canReceiveFolderDrop)}
        onContextMenu={isVirtualNode ? undefined
          : onContextMenu ? (e) => onContextMenu(e, node)
          : dragAccountId && !pickOnly && openTabMenu && (tabDrag || (!node.role && node.myRights?.mayDelete))
            ? (e) => openTabMenu(e, folderRef, !node.role && !!node.myRights?.mayDelete)
          : undefined}
        muted={muted}
        subfolderUnread={hasChildren && (isCollapsed || !isExpanded) ? subtreeUnread(node) : 0}
      />
    </>
  );
}
