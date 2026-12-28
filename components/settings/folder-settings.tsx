"use client";

import { useState, useRef, useEffect, type RefObject } from 'react';
import { useTranslations } from 'next-intl';
import { useEmailStore } from '@/stores/email-store';
import { useEscapeKey, useOutsidePress } from '@/hooks/use-dismiss';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { usePolicyStore } from '@/stores/policy-store';
import { toast } from '@/stores/toast-store';
import { SettingsSection, SettingItem, Select, ToggleSwitch } from './settings-section';
import {
  Plus, Trash2, Check, X, FolderPlus, Folder,
  Inbox, Send, FileText, ShieldAlert, Archive,
  Star, Heart, Bookmark, Tag, Flag, Briefcase, Users,
  Bell, Zap, Globe, Lock, Eye, MessageSquare, Mail,
  NotebookPen, CalendarClock, CheckSquare, Square,
  MoreVertical, ListOrdered, EyeOff,
  type AppIcon, AlarmSnooze, FilePen, LabelImportant, CursorText, Icons,
} from '@/components/icons';
import { SIDEBAR_COUNT_UNREAD, SIDEBAR_INDENT_STEP } from '@/components/layout/sidebar/sidebar-look';
import { Button } from '@/components/ui/button';
import { IconButton } from '@/components/ui/icon-button';
import { useAskForAccount } from '@/components/ui/use-ask-for-account';
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuSubMenu } from '@/components/ui/context-menu';
import { useContextMenu } from '@/hooks/use-context-menu';
import { cn } from '@/lib/cn';
import { isComposingKey } from '@/lib/composing-key';
import { buildMailboxTree, flattenMailboxTree, getMailboxPath, type MailboxNode } from '@/lib/mailbox-tree';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import {
  flattenVisibleTree, removeSubtree, getProjection, getDropPlan,
  validateFolderMove, isTrashOrBelow,
  type FlatFolder,
} from '@/lib/folder-tree-dnd';
import { ChevronRight, ChevronDown, GripVertical } from '@/components/icons';
import {
  DndContext, closestCenter, PointerSensor, KeyboardSensor,
  useSensor, useSensors, MeasuringStrategy,
  type DragEndEvent, type DragMoveEvent, type DragOverEvent, type DragStartEvent,
} from '@dnd-kit/core';
import {
  SortableContext, verticalListSortingStrategy, useSortable,
  sortableKeyboardCoordinates,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { isFolderCountMode } from '@/lib/folder-counts';
import { localizeMailboxName } from '@/lib/mailbox-label';
import { canHideFolder } from '@/lib/folder-subscriptions';

// Must match the per-level indentation used in the row styles below: dragging
// a folder this many pixels right/left targets one nesting level deeper/higher.
const INDENTATION_WIDTH = SIDEBAR_INDENT_STEP;

const STANDARD_ROLES = ['inbox', 'drafts', 'sent', 'trash', 'junk', 'archive'] as const;

// "Move to" value for the root of the folder tree.
const TOP_LEVEL = '__top__';

const ROLE_ICONS: Record<string, AppIcon> = {
  inbox: Inbox,
  drafts: FilePen,
  sent: Send,
  trash: Trash2,
  junk: ShieldAlert,
  archive: Archive,
  shared: Users,
  important: LabelImportant,
  memos: NotebookPen,
  scheduled: CalendarClock,
  snoozed: AlarmSnooze,
};

const ICON_CHOICES: { name: string; icon: AppIcon }[] = [
  { name: 'Folder', icon: Folder },
  { name: 'Star', icon: Star },
  { name: 'Heart', icon: Heart },
  { name: 'Bookmark', icon: Bookmark },
  { name: 'Tag', icon: Tag },
  { name: 'Flag', icon: Flag },
  { name: 'Briefcase', icon: Briefcase },
  { name: 'Users', icon: Users },
  { name: 'Bell', icon: Bell },
  { name: 'Zap', icon: Zap },
  { name: 'Globe', icon: Globe },
  { name: 'Lock', icon: Lock },
  { name: 'Eye', icon: Eye },
  { name: 'MessageSquare', icon: MessageSquare },
  { name: 'Mail', icon: Mail },
  { name: 'Inbox', icon: Inbox },
  { name: 'Archive', icon: Archive },
  { name: 'FileText', icon: FileText },
];

/**
 * The small menu of folder icons a folder row opens. Not the searchable
 * IconPicker of the sidebar apps: folders keep their own short set of names.
 */
function FolderIconMenu({ buttonRef, currentIcon, onSelect, onClose }: {
  /** The button that opened the menu: a press on it is not outside. */
  buttonRef: RefObject<HTMLButtonElement | null>;
  currentIcon: string;
  onSelect: (iconName: string) => void;
  onClose: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);

  useOutsidePress(true, [ref, buttonRef], onClose);
  useEscapeKey(true, onClose);

  return (
    <div
      ref={ref}
      className="absolute start-0 top-full mt-1 z-50 bg-background border border-border rounded-lg shadow-lg p-2 grid grid-cols-6 gap-1 w-52"
    >
      {ICON_CHOICES.map(({ name, icon: Icon }) => (
        <button
          key={name}
          onClick={() => onSelect(name)}
          className={cn(
            "p-1.5 rounded-md transition-colors flex items-center justify-center",
            currentIcon === name
              ? "bg-primary text-primary-foreground"
              : "hover:bg-accent text-muted-foreground hover:text-foreground"
          )}
          title={name}
        >
          <Icon className="w-4 h-4" />
        </button>
      ))}
    </div>
  );
}

/**
 * Wraps a folder row with a drag handle so it can be reordered within its
 * sibling group. The handle carries the dnd-kit listeners; the rest of the row
 * (buttons, inline editors) stays fully interactive.
 */
function SortableFolderRow({ id, title, children }: { id: string; title: string; children: React.ReactNode }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id });
  const style: React.CSSProperties = {
    transform: CSS.Transform.toString(transform),
    transition,
    opacity: isDragging ? 0.5 : 1,
    zIndex: isDragging ? 10 : undefined,
    position: isDragging ? 'relative' : undefined,
  };
  return (
    <div ref={setNodeRef} style={style} className="flex items-stretch">
      <button
        type="button"
        {...attributes}
        {...listeners}
        className="flex items-center px-1 text-muted-foreground/40 hover:text-foreground cursor-grab active:cursor-grabbing touch-none rounded-md focus:outline-hidden flex-shrink-0"
        title={title}
        aria-label={title}
      >
        <GripVertical className="w-3.5 h-3.5" />
      </button>
      <div className="flex-1 min-w-0">{children}</div>
    </div>
  );
}

/** What is typed, ticked or unfolded here belongs to one account: the next one has other folders, with the same ids. */
export function FolderSettings() {
  const activeAccountId = useAuthStore((s) => s.activeAccountId);
  return <FoldersOfAccount key={activeAccountId ?? ''} />;
}

function FoldersOfAccount() {
  const t = useTranslations('settings.folders');
  const tSidebar = useTranslations('sidebar');
  const tDelete = useTranslations('mailbox_context_menu');
  // Folders with a role read as in the sidebar (Sent, Spam, Trash), never
  // by the server's name ("Sent Items", "Junk Mail").
  const folderName = (mb: { role?: string | null; name: string }): string =>
    localizeMailboxName(mb.role, mb.name, (k) => tSidebar(`mailboxes.${k}`));
  const { client } = useAuthStore();
  const { mailboxes, fetchMailboxes, createMailbox, renameMailbox, deleteMailbox, setMailboxRole, setMailboxSubscribed, reorderMailboxes, moveMailbox, moveMailboxes } = useEmailStore();

  const sensors = useSensors(
    // Small activation distance so clicking the row's buttons still works.
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const { folderIcons, setFolderIcon, folderCountModes, hideUnsubscribedFolders, updateSetting } = useSettingsStore();
  const { isFeatureEnabled, isSettingHidden, isSettingLocked } = usePolicyStore();
  const folderIconsAllowed = isFeatureEnabled('folderIconsEnabled');

  useEffect(() => {
    if (client && mailboxes.length === 0) {
      fetchMailboxes(client);
    }
  }, [client, mailboxes.length, fetchMailboxes]);

  const [isCreating, setIsCreating] = useState(false);
  const [creatingParentId, setCreatingParentId] = useState<string | null>(null);
  const [newFolderName, setNewFolderName] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [iconPickerId, setIconPickerId] = useState<string | null>(null);
  const iconButtonRef = useRef<HTMLButtonElement>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());

  // Drag state: the tree renders as one flat sortable list; vertical movement
  // picks the insertion point, horizontal movement the nesting depth. A drag
  // can therefore both reorder folders and move them under a different parent
  // (GitHub #855).
  const [activeDragId, setActiveDragId] = useState<string | null>(null);
  const [overId, setOverId] = useState<string | null>(null);
  const [offsetLeft, setOffsetLeft] = useState(0);

  // Folders ticked for a bulk move (#1173). Shift-click ticks or unticks the
  // visible rows between the last clicked checkbox and this one.
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [selectionAnchor, setSelectionAnchor] = useState<string | null>(null);
  const [moveTarget, setMoveTarget] = useState('');
  const [isMoving, setIsMoving] = useState(false);

  // The row's actions: the ⋮ on the phone and right-click everywhere.
  const { contextMenu, openContextMenu, openContextMenuFrom, closeContextMenu, menuRef } = useContextMenu<MailboxNode>();

  const ownMailboxes = mailboxes.filter(mb => !mb.isShared);
  const folderTree = buildMailboxTree(ownMailboxes);

  const visibleItems = flattenVisibleTree(folderTree, expandedFolders);
  // Which action buttons any row has: a row without one keeps its slot
  // empty, so the counter and the buttons line up from row to row.
  const actionColumns = {
    shown: hideUnsubscribedFolders && visibleItems.some((i) => canHideFolder(i.node)),
    subfolder: visibleItems.some((i) => i.node.myRights?.mayCreateChild),
    rename: visibleItems.some((i) => i.node.myRights?.mayRename),
    remove: visibleItems.some((i) => i.node.myRights?.mayDelete && !i.node.role),
  };
  // While dragging, the folder's subtree travels with it: hide it from the
  // list so it can't become its own drop target.
  const dragItems = activeDragId ? removeSubtree(visibleItems, activeDragId) : visibleItems;
  const projected = activeDragId && overId
    ? getProjection(dragItems, activeDragId, overId, offsetLeft, INDENTATION_WIDTH)
    : null;

  const findNode = (nodes: MailboxNode[], id: string): MailboxNode | undefined => {
    for (const n of nodes) {
      if (n.id === id) return n;
      const found = findNode(n.children, id);
      if (found) return found;
    }
    return undefined;
  };

  const resetDragState = () => {
    setActiveDragId(null);
    setOverId(null);
    setOffsetLeft(0);
  };

  const handleFolderDragStart = ({ active }: DragStartEvent) => {
    setActiveDragId(String(active.id));
    setOverId(String(active.id));
  };

  const handleFolderDragMove = ({ delta }: DragMoveEvent) => setOffsetLeft(delta.x);

  const handleFolderDragOver = ({ over }: DragOverEvent) => setOverId(over ? String(over.id) : null);

  const handleFolderDragEnd = (event: DragEndEvent) => {
    const { active, over, delta } = event;
    resetDragState();
    if (!over || !client) return;

    const activeId = String(active.id);
    const items = removeSubtree(flattenVisibleTree(folderTree, expandedFolders), activeId);
    const projection = getProjection(items, activeId, String(over.id), delta.x, INDENTATION_WIDTH);
    if (!projection) return;
    const plan = getDropPlan(items, activeId, String(over.id), projection);
    if (!plan) return;

    if (!plan.parentChanged) {
      if (active.id === over.id) return; // dropped back where it started
      reorderMailboxes(client, plan.orderedSiblingIds).catch(() => {
        toast.error(t('reorder_error'));
      });
      return;
    }

    const sourceFolder = ownMailboxes.find((mb) => mb.id === activeId);
    const check = validateFolderMove(sourceFolder, plan.parentId, ownMailboxes);
    if (!check.ok) {
      if (check.reason === 'name-taken') toast.error(tDelete('name_taken'));
      else if (check.reason !== 'same-parent') toast.error(t('move_error'));
      return;
    }

    const newParent = plan.parentId ? findNode(folderTree, plan.parentId) : null;
    if (plan.parentId && !newParent) return;
    // If the new parent is collapsed we can't see its children's positions, so
    // only reparent (no sibling reorder) and expand it to show the result.
    const siblingsVisible = !newParent
      || newParent.children.length === 0
      || expandedFolders.has(newParent.id);
    if (newParent) {
      setExpandedFolders(prev => new Set(prev).add(newParent.id));
    }
    moveMailbox(client, activeId, plan.parentId, siblingsVisible ? plan.orderedSiblingIds : undefined).catch((err) => {
      toast.error(jmapErrorType(err) === 'alreadyExists' ? tDelete('name_taken') : t('move_error'));
    });
  };

  const selectedCount = ownMailboxes.filter(mb => selectedIds.has(mb.id)).length;

  // A ticked folder inside another ticked folder travels with it, so only the
  // topmost ticked folders get a new parent; the rest keep their place.
  const moveRoots: MailboxNode[] = [];
  const collectMoveRoots = (nodes: MailboxNode[]) => {
    for (const n of nodes) {
      if (selectedIds.has(n.id)) moveRoots.push(n);
      else collectMoveRoots(n.children);
    }
  };
  collectMoveRoots(folderTree);

  // A folder can't move into itself or below itself.
  const blockedTargets = new Set<string>();
  const blockSubtree = (n: MailboxNode) => {
    blockedTargets.add(n.id);
    n.children.forEach(blockSubtree);
  };
  moveRoots.forEach(blockSubtree);

  const moveTargetOptions = flattenMailboxTree(folderTree)
    .filter(mb => !blockedTargets.has(mb.id) && !isTrashOrBelow(mb.id, ownMailboxes) && !(mb.myRights && !mb.myRights.mayCreateChild))
    .map(mb => ({ value: mb.id, label: getMailboxPath(mb, ownMailboxes, ' / ', folderName) }));

  const handleSelectClick = (id: string, e: React.MouseEvent) => {
    const tick = !selectedIds.has(id);
    let ids = [id];
    if (e.shiftKey && selectionAnchor) {
      const order = visibleItems.filter(i => i.node.myRights?.mayRename).map(i => i.id);
      const from = order.indexOf(selectionAnchor);
      const to = order.indexOf(id);
      if (from >= 0 && to >= 0) ids = order.slice(Math.min(from, to), Math.max(from, to) + 1);
    }
    setSelectedIds(prev => {
      const next = new Set(prev);
      for (const x of ids) {
        if (tick) next.add(x);
        else next.delete(x);
      }
      return next;
    });
    setSelectionAnchor(id);
  };

  const clearSelection = () => {
    setSelectedIds(new Set());
    setSelectionAnchor(null);
    setMoveTarget('');
  };

  const handleMoveSelected = async () => {
    if (!client || !moveTarget) return;
    const parentId = moveTarget === TOP_LEVEL ? null : moveTarget;
    const ids = moveRoots.filter(n => (n.parentId ?? null) !== parentId).map(n => n.id);
    if (ids.length === 0) {
      clearSelection();
      return;
    }
    setIsMoving(true);
    try {
      const failed = await moveMailboxes(client, ids, parentId);
      if (parentId) setExpandedFolders(prev => new Set(prev).add(parentId));
      if (failed.length === 0) {
        toast.success(t('folders_moved', { count: ids.length }));
        clearSelection();
      } else {
        toast.error(t('move_partial_error', { count: failed.length }));
        // Leave the refused folders ticked so they are easy to find.
        setSelectedIds(new Set(failed));
      }
    } catch {
      toast.error(t('move_error'));
    } finally {
      setIsMoving(false);
    }
  };

  const getRoleMailboxId = (role: string): string => {
    const mb = ownMailboxes.find(m => m.role === role);
    return mb?.id ?? '';
  };

  const getIconForMailbox = (mb: { id: string; role?: string }): AppIcon => {
    // Custom icon takes priority for non-role folders
    const customIconName = folderIcons[mb.id];
    if (customIconName) {
      const found = ICON_CHOICES.find(c => c.name === customIconName);
      if (found) return found.icon;
    }
    // Role folders get their role icon
    if (mb.role && ROLE_ICONS[mb.role]) return ROLE_ICONS[mb.role];
    return Folder;
  };

  const getIconName = (mb: { id: string; role?: string }): string => {
    if (folderIcons[mb.id]) return folderIcons[mb.id];
    const roleIcon = mb.role && ROLE_ICONS[mb.role];
    if (roleIcon) {
      const found = ICON_CHOICES.find(c => c.icon === roleIcon);
      if (found) return found.name;
    }
    return 'Folder';
  };

  const toggleExpanded = (id: string) => {
    setExpandedFolders(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const startCreateSubfolder = (parentId: string) => {
    setCreatingParentId(parentId);
    setIsCreating(true);
    setNewFolderName('');
    setExpandedFolders(prev => new Set(prev).add(parentId));
  };

  const closeCreate = () => {
    setIsCreating(false);
    setNewFolderName('');
    setCreatingParentId(null);
  };

  const handleCreate = async () => {
    if (!client || !newFolderName.trim()) return;
    setIsLoading(true);
    try {
      if (!(await createMailbox(client, newFolderName.trim(), creatingParentId ?? undefined))) return;
      closeCreate();
      toast.success(t('folder_created'));
    } catch {
      toast.error(t('error_create'));
    } finally {
      setIsLoading(false);
    }
  };

  const handleRename = async (mailboxId: string) => {
    if (!client || !editingName.trim()) return;
    setIsLoading(true);
    try {
      if (!(await renameMailbox(client, mailboxId, editingName.trim()))) return;
      setEditingId(null);
      setEditingName('');
      toast.success(t('folder_renamed'));
    } catch {
      toast.error(t('error_rename'));
    } finally {
      setIsLoading(false);
    }
  };

  const ask = useAskForAccount();

  // Not reversible, so it asks first (R3). The server keeps a folder that still has mail
  // unless it is told to take the messages along, so the question says how many go.
  const handleDelete = async (mailbox: MailboxNode) => {
    if (!client) return;
    // The server keeps a folder that has subfolders: say so before asking anything.
    if (ownMailboxes.some((mb) => mb.parentId === mailbox.id)) {
      toast.error(t('error_delete_has_children'));
      return;
    }
    const name = folderName(mailbox);
    const count = mailbox.totalEmails;
    const ok = await ask.confirm({
      at: mailbox.id,
      title: tDelete('delete_confirm_title'),
      message: count > 0 ? tDelete('delete_with_contents_message', { name, count }) : tDelete('delete_confirm_message', { name }),
      messageOnly: true,
      confirmText: count > 0 ? tDelete('delete_with_contents_confirm') : tDelete('delete_folder'),
      variant: 'destructive',
    });
    if (!ok) return;
    setIsLoading(true);
    try {
      if (!(await deleteMailbox(client, mailbox.id, count > 0 ? { removeEmails: true } : undefined))) return;
      toast.success(t('folder_deleted'));
    } catch (err: unknown) {
      switch (jmapErrorType(err)) {
        case 'mailboxHasChild':
          toast.error(t('error_delete_has_children'));
          break;
        case 'mailboxHasEmail':
          toast.error(t('error_delete_has_email'));
          // Mail came in since the list was read: the next question counts it.
          void fetchMailboxes(client);
          break;
        default:
          toast.error(t('error_delete'));
      }
    } finally {
      setIsLoading(false);
    }
  };

  const handleRoleChange = async (role: string, mailboxId: string) => {
    if (!client) return;
    setIsLoading(true);
    try {
      if (mailboxId === '') {
        const current = ownMailboxes.find(m => m.role === role);
        if (current) {
          await setMailboxRole(client, current.id, null);
        }
      } else {
        await setMailboxRole(client, mailboxId, role);
      }
      toast.success(t('role_updated'));
    } catch {
      toast.error(t('error_role'));
    } finally {
      setIsLoading(false);
    }
  };

  const startEdit = (mb: { id: string; name: string }) => {
    setEditingId(mb.id);
    setEditingName(mb.name);
  };

  const cancelEdit = () => {
    setEditingId(null);
    setEditingName('');
  };

  const renderCreateInline = (parentId: string | null, depth: number) => {
    if (!isCreating || creatingParentId !== parentId) return null;
    const parent = parentId ? ownMailboxes.find(m => m.id === parentId) : undefined;
    const parentName = parent ? folderName(parent) : null;
    return (
      <div
        className="flex flex-wrap items-center gap-2 mt-1 p-2.5 bg-muted/30 rounded-md border border-border"
        style={{ marginInlineStart: depth * 16 }}
      >
        <FolderPlus className="w-4 h-4 text-primary flex-shrink-0" />
        <div className="flex-1 basis-40 min-w-0 flex flex-col gap-1">
          {parentName && (
            <span className="text-xs text-muted-foreground">
              {t('subfolder_of', { name: parentName })}
            </span>
          )}
          <input
            aria-label={parentId ? t('subfolder_name') : t('new_folder_name')}
            type="text"
            value={newFolderName}
            onChange={(e) => setNewFolderName(e.target.value)}
            onKeyDown={(e) => {
              if (isComposingKey(e)) return;
              if (e.key === 'Enter') handleCreate();
              if (e.key === 'Escape') closeCreate();
            }}
            placeholder={parentId ? t('subfolder_name') : t('new_folder_name')}
            className="flex-1 min-w-0 px-2 py-1 text-sm rounded border border-border bg-background text-foreground placeholder:text-muted-foreground focus:outline-hidden"
            autoFocus
            disabled={isLoading}
          />
        </div>
        <button
          onClick={handleCreate}
          disabled={isLoading || !newFolderName.trim()}
          className="px-3 py-1 text-xs font-medium bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
        >
          {t('create')}
        </button>
        <button
          onClick={closeCreate}
          className="px-3 py-1 text-xs bg-muted text-foreground rounded-md hover:bg-accent"
        >
          {t('cancel')}
        </button>
      </div>
    );
  };

  const renderFolderNode = (item: FlatFolder): React.ReactNode => {
    const mb = item.node;
    const hasChildren = mb.children.length > 0;
    const isExpanded = expandedFolders.has(item.id);
    const isSelected = selectedIds.has(item.id);
    // The dragged row previews its projected nesting depth, so a horizontal
    // drag shows which parent the folder will land under.
    const depth = activeDragId === item.id && projected ? projected.depth : item.depth;
    const Icon = getIconForMailbox(mb);

    if (editingId === mb.id) {
      return (
        <div key={mb.id}>
        <div className="flex items-center gap-2 py-2 px-3" style={{ paddingInlineStart: 12 + depth * INDENTATION_WIDTH }}>
          <Icon className="w-4 h-4 text-muted-foreground flex-shrink-0" />
          <input
            aria-label={t('new_folder_name')}
            type="text"
            value={editingName}
            onChange={(e) => setEditingName(e.target.value)}
            onKeyDown={(e) => {
              if (isComposingKey(e)) return;
              if (e.key === 'Enter') handleRename(mb.id);
              if (e.key === 'Escape') cancelEdit();
            }}
            className="flex-1 min-w-0 px-2 py-1 text-sm rounded border border-border bg-background text-foreground focus:outline-hidden"
            autoFocus
            disabled={isLoading}
          />
          <button
            onClick={() => handleRename(mb.id)}
            disabled={isLoading || !editingName.trim()}
            className="p-1.5 text-primary hover:bg-accent rounded-md disabled:opacity-50"
            title={t('rename')}
          >
            <Check className="w-4 h-4" />
          </button>
          <button
            onClick={cancelEdit}
            className="p-1.5 text-muted-foreground hover:bg-accent rounded-md"
            title={t('cancel')}
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        </div>
      );
    }


    return (
      <div key={mb.id}>
        {ask.place(mb.id, (
        <SortableFolderRow id={mb.id} title={t('reorder')}>
        <div
          className={cn(
            "flex items-center justify-between gap-1 py-2 px-3 rounded-md hover:bg-muted/50",
            isSelected && "bg-selection",
          )}
          style={{ paddingInlineStart: 12 + depth * INDENTATION_WIDTH }}
          onContextMenu={(e) => {
            if ((e.target as HTMLElement).closest('input, select')) return;
            openContextMenu(e, mb);
          }}
        >
          <div className="flex flex-1 items-center gap-1 min-w-0">
            {/* Expand/collapse toggle for folders with children; its room only where one has some. */}
            {hasChildren ? (
              <IconButton
                label={isExpanded ? t('collapse', { name: folderName(mb) }) : t('expand', { name: folderName(mb) })}
                aria-expanded={isExpanded}
                onClick={() => toggleExpanded(mb.id)}
                className="h-5 w-5 text-muted-foreground flex-shrink-0"
              >
                {isExpanded
                  ? <ChevronDown className="w-3.5 h-3.5" />
                  : <ChevronRight className="w-3.5 h-3.5" />
                }
              </IconButton>
            ) : folderTree.some((root) => root.children.length > 0) && <span className="w-5 flex-shrink-0" />}
            {mb.myRights?.mayRename ? (
              <button
                type="button"
                role="checkbox"
                aria-checked={isSelected}
                aria-label={t('select_folder', { name: folderName(mb) })}
                title={t('select_hint')}
                // Keep Shift+click from selecting the page text in between.
                onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }}
                onClick={(e) => handleSelectClick(mb.id, e)}
                className={cn(
                  "p-0.5 rounded flex-shrink-0 transition-colors hover:bg-accent focus:outline-hidden",
                  isSelected ? "text-primary" : "text-muted-foreground",
                )}
              >
                {isSelected
                  ? <CheckSquare className="w-4 h-4" />
                  : <Square className="w-4 h-4 opacity-60" />
                }
              </button>
            ) : (
              <span className="w-5 flex-shrink-0" />
            )}
            <div className="relative flex flex-shrink-0">
              {folderIconsAllowed ? (
                <button
                  ref={iconPickerId === mb.id ? iconButtonRef : undefined}
                  onClick={() => setIconPickerId(iconPickerId === mb.id ? null : mb.id)}
                  className={cn(
                    "p-1 rounded-md transition-colors",
                    iconPickerId === mb.id
                      ? "bg-accent"
                      : "hover:bg-accent"
                  )}
                  title={t('change_icon')}
                >
                  <Icon className={cn(
                    "w-4 h-4",
                    mb.role ? "text-primary" : "text-muted-foreground"
                  )} />
                </button>
              ) : (
                <span className="p-1">
                  <Icon className={cn(
                    "w-4 h-4",
                    mb.role ? "text-primary" : "text-muted-foreground"
                  )} />
                </span>
              )}
              {folderIconsAllowed && iconPickerId === mb.id && (
                <FolderIconMenu
                  buttonRef={iconButtonRef}
                  currentIcon={getIconName(mb)}
                  onSelect={(iconName) => {
                    setFolderIcon(mb.id, iconName);
                    setIconPickerId(null);
                  }}
                  onClose={() => setIconPickerId(null)}
                />
              )}
            </div>
            <span
              className={cn("text-sm truncate", canToggleShown(mb) && mb.isSubscribed === false ? "text-muted-foreground" : "text-foreground")}
              title={folderName(mb)}
              dir="auto"
            >
              {folderName(mb)}
            </span>
          </div>
          {mb.unreadEmails > 0 && <span className={cn("mx-1 flex-shrink-0", SIDEBAR_COUNT_UNREAD)}>{mb.unreadEmails}</span>}
          {/* Phone: the counter and the row actions don't fit next to the
              name, so they sit behind a ⋮ (right-click opens it too). */}
          <IconButton
            label={t('actions', { name: folderName(mb) })}
            className="@lg:hidden flex-shrink-0 text-muted-foreground"
            aria-haspopup="menu"
            aria-expanded={contextMenu.isOpen && contextMenu.data?.id === mb.id}
            onClick={(e) => openContextMenuFrom(e.currentTarget, mb, 'end')}
          >
            <MoreVertical />
          </IconButton>
          <div className="hidden @lg:flex items-center gap-0.5 flex-shrink-0">
            <Select
              value={folderCountModes?.[mb.id] ?? ''}
              onChange={(value) => setCountMode(mb.id, value)}
              ariaLabel={t('count_mode', { name: folderName(mb) })}
              className="px-1.5 py-0.5 text-xs max-w-[9rem] pointer-coarse:max-w-[12rem]"
              options={countModeOptions}
            />
            {canToggleShown(mb) && (
              <IconButton
                label={mb.isSubscribed === false
                  ? t('show_folder_named', { name: folderName(mb) })
                  : t('hide_folder_named', { name: folderName(mb) })}
                onClick={() => toggleShown(mb)}
                className="text-muted-foreground"
              >
                {mb.isSubscribed === false ? <EyeOff /> : <Eye />}
              </IconButton>
            )}
            {!canToggleShown(mb) && actionColumns.shown && <span aria-hidden className="w-8 flex-shrink-0" />}
            {mb.myRights?.mayCreateChild && (
              <IconButton
                label={t('create_subfolder')}
                onClick={() => startCreateSubfolder(mb.id)}
                className="text-muted-foreground"
              >
                <FolderPlus />
              </IconButton>
            )}
            {!mb.myRights?.mayCreateChild && actionColumns.subfolder && <span aria-hidden className="w-8 flex-shrink-0" />}
            {mb.myRights?.mayRename && (
              <IconButton
                label={t('rename')}
                onClick={() => startEdit(mb)}
                className="text-muted-foreground"
              >
                <CursorText />
              </IconButton>
            )}
            {!mb.myRights?.mayRename && actionColumns.rename && <span aria-hidden className="w-8 flex-shrink-0" />}
            {mb.myRights?.mayDelete && !mb.role && (
              <IconButton
                label={t('delete')}
                onClick={() => void handleDelete(mb)}
                className="text-muted-foreground hover:text-destructive hover:bg-destructive/10"
              >
                <Trash2 />
              </IconButton>
            )}
            {!(mb.myRights?.mayDelete && !mb.role) && actionColumns.remove && <span aria-hidden className="w-8 flex-shrink-0" />}
          </div>
        </div>
        </SortableFolderRow>
        ))}
        {/* Inline subfolder creation (children follow as flattened rows) */}
        {renderCreateInline(mb.id, depth + 1)}
      </div>
    );
  };

  const countModeOptions = [
    { value: '', label: t('count_mode_default') },
    { value: 'unread', label: t('count_mode_unread') },
    { value: 'all', label: t('count_mode_all') },
    { value: 'none', label: t('count_mode_none') },
  ];

  const setCountMode = (id: string, value: string) => {
    const { [id]: _, ...rest } = folderCountModes ?? {};
    updateSetting('folderCountModes', isFolderCountMode(value) ? { ...rest, [id]: value } : rest);
  };

  // Show or hide a folder in the sidebar: its subscription on the server, so
  // other apps that list only subscribed folders follow (#1398).
  const canToggleShown = (mb: MailboxNode) => hideUnsubscribedFolders && canHideFolder(mb);
  const toggleShown = (mb: MailboxNode) => {
    if (!client) return;
    setMailboxSubscribed(client, mb.id, mb.isSubscribed === false).catch(() => {
      toast.error(t('error_subscription'));
    });
  };

  const renderRowMenu = () => {
    const mb = contextMenu.data;
    if (!mb) return null;
    const current = folderCountModes?.[mb.id] ?? '';
    const run = (fn: () => void) => () => { closeContextMenu(); fn(); };
    const canDelete = mb.myRights?.mayDelete && !mb.role;
    return (
      <ContextMenu ref={menuRef} isOpen={contextMenu.isOpen} position={contextMenu.position} onClose={closeContextMenu}>
        {mb.myRights?.mayCreateChild && (
          <ContextMenuItem icon={FolderPlus} label={t('create_subfolder')} onClick={run(() => startCreateSubfolder(mb.id))} />
        )}
        {mb.myRights?.mayRename && (
          <ContextMenuItem icon={CursorText} label={t('rename')} onClick={run(() => startEdit(mb))} />
        )}
        {folderIconsAllowed && (
          <ContextMenuItem icon={Icons} label={t('change_icon')} onClick={run(() => setIconPickerId(mb.id))} />
        )}
        <ContextMenuSubMenu icon={ListOrdered} label={t('counter')}>
          {countModeOptions.map((option) => (
            <ContextMenuItem
              key={option.value}
              icon={current === option.value ? Check : undefined}
              label={option.label}
              onClick={run(() => setCountMode(mb.id, option.value))}
            />
          ))}
        </ContextMenuSubMenu>
        {canToggleShown(mb) && (
          <ContextMenuItem
            icon={mb.isSubscribed === false ? Eye : EyeOff}
            label={mb.isSubscribed === false ? t('show_folder') : t('hide_folder')}
            onClick={run(() => toggleShown(mb))}
          />
        )}
        {canDelete && (
          <>
            <ContextMenuSeparator />
            <ContextMenuItem icon={Trash2} label={t('delete')} destructive onClick={run(() => void handleDelete(mb))} />
          </>
        )}
      </ContextMenu>
    );
  };

  return (
    <div className="space-y-8">
      {renderRowMenu()}
      {ask.fallback}
      {/* Folder List - primary section */}
      <SettingsSection id="folders" title={t('folder_list')}>
        {!isSettingHidden('hideUnsubscribedFolders') && (
          <SettingItem
            label={t('hide_unsubscribed.label')}
            description={t('hide_unsubscribed.description')}
            locked={isSettingLocked('hideUnsubscribedFolders')}
          >
            <ToggleSwitch
              checked={hideUnsubscribedFolders}
              onChange={(v) => updateSetting('hideUnsubscribedFolders', v)}
            />
          </SettingItem>
        )}
        {selectedCount > 0 && (
          <div className="sticky top-0 z-20 flex flex-wrap items-center gap-2 p-2.5 rounded-md border border-border bg-background">
            <span className="text-sm text-foreground me-auto">
              {t('selected_count', { count: selectedCount })}
            </span>
            <Select
              value={moveTarget}
              onChange={setMoveTarget}
              ariaLabel={t('move_to')}
              disabled={isMoving}
              className="min-w-0 max-w-full"
              options={[
                { value: '', label: t('move_to') },
                { value: TOP_LEVEL, label: t('move_to_top_level') },
                ...moveTargetOptions,
              ]}
            />
            <button
              onClick={handleMoveSelected}
              disabled={isMoving || !moveTarget}
              className="px-3 py-1.5 text-xs font-medium bg-primary text-primary-foreground rounded-md hover:bg-primary/90 disabled:opacity-50"
            >
              {t('move')}
            </button>
            <button
              onClick={clearSelection}
              disabled={isMoving}
              className="px-3 py-1.5 text-xs bg-muted text-foreground rounded-md hover:bg-accent disabled:opacity-50"
            >
              {t('clear_selection')}
            </button>
          </div>
        )}
        <div className="space-y-0.5">
          {folderTree.length === 0 ? (
            <div className="flex flex-col items-center justify-center py-8 text-center">
              <Folder className="w-10 h-10 text-muted-foreground/40 mb-3" />
              <p className="text-sm text-muted-foreground">{t('no_folders')}</p>
            </div>
          ) : (
            <DndContext
              sensors={sensors}
              collisionDetection={closestCenter}
              measuring={{ droppable: { strategy: MeasuringStrategy.Always } }}
              onDragStart={handleFolderDragStart}
              onDragMove={handleFolderDragMove}
              onDragOver={handleFolderDragOver}
              onDragEnd={handleFolderDragEnd}
              onDragCancel={resetDragState}
            >
              <SortableContext items={dragItems.map(i => i.id)} strategy={verticalListSortingStrategy}>
                {dragItems.map(item => renderFolderNode(item))}
              </SortableContext>
            </DndContext>
          )}
        </div>

        {/* Create top-level folder */}
        {renderCreateInline(null, 0)}
        {!isCreating && (
          <Button
            variant="outline"
            size="sm"
            onClick={() => { setIsCreating(true); setCreatingParentId(null); setNewFolderName(''); }}
            className="mt-3"
          >
            <Plus className="w-4 h-4 me-1.5" />
            {t('create_folder')}
          </Button>
        )}
      </SettingsSection>

      {/* Standard Folder Roles - advanced section */}
      <SettingsSection id="roles" advanced title={t('standard_roles')} description={t('standard_roles_description')}>
        {STANDARD_ROLES.map((role) => {
          // Offer the folders in sidebar order (the built tree: role priority,
          // then name, children under their parent) rather than raw server
          // order, so the dropdown reads like the folder list. (#984)
          const orderedMailboxes = flattenMailboxTree(folderTree);
          // Disambiguate duplicate folder names by appending parent path
          const nameCounts = new Map<string, number>();
          orderedMailboxes.forEach(mb => nameCounts.set(folderName(mb), (nameCounts.get(folderName(mb)) || 0) + 1));
          const getParentPath = (mb: { parentId?: string; name: string }) => {
            if (!mb.parentId) return '';
            const parent = ownMailboxes.find(p => p.id === mb.parentId);
            return parent ? `${folderName(parent)}/` : '';
          };

          return (
            <SettingItem key={role} label={t(`role_${role}`)}>
              <Select
                value={getRoleMailboxId(role)}
                onChange={(value) => handleRoleChange(role, value)}
                options={[
                  { value: '', label: t('role_none') },
                  ...orderedMailboxes.map(mb => ({
                    value: mb.id,
                    label: (nameCounts.get(folderName(mb)) || 0) > 1
                      ? `${getParentPath(mb)}${folderName(mb)} (${mb.id.slice(-6)})`
                      : folderName(mb),
                  })),
                ]}
              />
            </SettingItem>
          );
        })}
      </SettingsSection>
    </div>
  );
}
