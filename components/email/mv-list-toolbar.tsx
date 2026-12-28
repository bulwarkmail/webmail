"use client";

import { useMemo, useRef, useState } from "react";
import {
  Archive,
  CheckSquare,
  FolderInput,
  FolderX,
  Loader2,
  Mail,
  MailOpen,
  MoreVertical,
  ShieldAlert,
  ShieldCheck,
  Square,
  Tag,
  Trash2,
  RefreshCw,
  Plus, CheckCheck, TrashX, FishHook,
} from "@/components/icons";
import { spamApplicableIn } from "@/lib/spam-applicable";
import { usePhishingReport } from "@/hooks/use-phishing-report";
import { useTranslations } from "next-intl";
import { useAuthStore } from "@/stores/auth-store";
import { useShallow } from "zustand/react/shallow";
import { useEmailStore } from "@/stores/email-store";
import { ArchiveMailboxNotFoundError } from "@/stores/email/archive";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { deleteMessages } from "@/lib/delete-messages";
import { useSettingsStore } from "@/stores/settings-store";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { removalFolder, canRemoveFromFolder } from "@/stores/email/moves";
import { askedAbout } from "@/stores/email/asked-view";
import { restoreBatchesFor, restoreBatchesForSelection } from "@/stores/email/restore-points";
import { listSelectionFor, ruleSelection } from "@/stores/email/row-where";
import { type CrossAccountMoveReceipt } from "@/stores/email/types";
import { useRemoveFromFolder } from "@/hooks/use-remove-from-folder";
import { confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { markSelectionReadWithUndo, runBatchEmailAction, setSelectionTagWithUndo, toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { toast } from "@/stores/toast-store";
import { confirmAt, selectionPlace, useMailAskHere } from "@/components/email/mail-ask";
import { useContextMenu } from "@/hooks/use-context-menu";
import { ContextMenu, ContextMenuItem, ContextMenuSeparator, ContextMenuHeader } from "@/components/ui/context-menu";
import { MailGroupByDateItem } from "@/components/email/mail-list-menus";
import { useArchiveActionEnabled } from "@/lib/archive-gate";
import { TagPicker } from "@/components/email/tag-picker";
import { resolveMoveOwnerAccountId } from "@/lib/move-targets";
import { MoveFolderList, moveMenuIsEmpty, useMoveMenu } from "@/components/email/move-target-list";
import { useChooseMoveFolder } from "@/components/email/move-to-dialog";
import { pointAnchorRect } from "@/components/ui/anchored-popover";
import { getEmailTagIds } from "@/lib/thread-utils";
import { cn } from "@/lib/cn";
import { PluginActions, PluginMenuSection } from "@/components/plugins/plugin-actions";
import { useUnreadFirstSection } from "@/hooks/use-unread-first-section";
import { useTimeoutWhileMounted } from "@/hooks/use-timeout-while-mounted";
import { commonTagScope } from "@/hooks/use-account-tags";
import { useMoveFolders, useMoveUnavailableHint } from "@/hooks/use-move-folders";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface MvListToolbarProps {
  /** Loaded conversation count, for the right-hand range readout. */
  loadedCount: number;
  /** Total in the folder, when the server has told us. */
  totalCount?: number;
  onRefresh: () => void;
  isRefreshing?: boolean;
  onMarkFolderRead?: () => void;
  onMarkAllFoldersRead?: () => void;
  /** Only offered where emptying is the usual thing to do: spam and the bin. */
  onEmptyFolder?: () => void;
  /** Opens the new-folder dialog from the bottom of the Move to menu. */
  onCreateFolder?: () => void;
  /** Scheduled view: only the per-message scheduling actions make sense. */
  disabled?: boolean;
}

function ToolbarButton({
  icon: Icon,
  label,
  onClick,
  disabled,
  busy,
  className,
}: {
  icon: typeof Archive;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  busy?: boolean;
  className?: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      title={label}
      aria-label={label}
      className={cn(
        "grid place-items-center w-10 h-10 rounded-full transition-colors shrink-0",
        "text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
        disabled && "opacity-50 cursor-not-allowed hover:bg-transparent",
        className
      )}
    >
      {busy ? <Loader2 className="w-[18px] h-[18px] animate-spin" /> : <Icon className="w-[18px] h-[18px]" />}
    </button>
  );
}

/**
 * Mountain View's single list toolbar: one row above the list that morphs.
 * With nothing selected it offers select-all, refresh and an overflow menu;
 * as soon as a conversation is ticked the batch verbs appear in the same row,
 * rather than in a second bar that pushes the list down.
 */
export function MvListToolbar({
  loadedCount,
  totalCount,
  onRefresh,
  isRefreshing = false,
  onMarkFolderRead,
  onMarkAllFoldersRead,
  onEmptyFolder,
  onCreateFolder,
  disabled = false,
}: MvListToolbarProps) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations("email_list");
  const tBatch = useTranslations("email_list.batch_actions");
  const archiveActionEnabled = useArchiveActionEnabled();
  const tFolder = useTranslations("mailbox_context_menu");
  const tP2 = useTranslations("mail_p2_folders");
  const tMenu = useTranslations("context_menu");
  const tSidebar = useTranslations("sidebar");
  const tCommon = useTranslations("common");
  const tViewer = useTranslations("email_viewer");
  const tNotifications = useTranslations("notifications");
  const tRoot = useTranslations();
  const disableThreading = useSettingsStore((state) => state.disableThreading);
  const tSpam = useTranslations("email_viewer.spam");
  const undo = undoLabels(tNotifications);
  const tRemove = useTranslations("remove_questions");

  const { client, activeAccountId } = useAuthStore(useShallow((s) => ({
    client: s.client,
    activeAccountId: s.activeAccountId,
  })));
  const {
    emails,
    mailboxes,
    accountMailboxes,
    viewingAccountId,
    selectedMailbox,
    selectedEmailKeys,
    selectAllEmails,
    clearSelection,
    batchArchive,
    batchMarkAsSpam,
    batchUndoSpam,
    batchMoveToMailbox,
    isUnifiedView,
    unifiedRole,
    queryTotal,
  } = useEmailStore(useShallow((state) => ({
    emails: state.emails,
    mailboxes: state.mailboxes,
    accountMailboxes: state.accountMailboxes,
    viewingAccountId: state.viewingAccountId,
    selectedMailbox: state.selectedMailbox,
    selectedEmailKeys: state.selectedEmailKeys,
    // Read at render by resolveSelectedEmails (Move menu owner account).
    threadEmailsCache: state.threadEmailsCache,
    selectAllEmails: state.selectAllEmails,
    clearSelection: state.clearSelection,
    batchArchive: state.batchArchive,
    batchMarkAsSpam: state.batchMarkAsSpam,
    batchUndoSpam: state.batchUndoSpam,
    batchMoveToMailbox: state.batchMoveToMailbox,
    isUnifiedView: state.isUnifiedView,
    unifiedRole: state.unifiedRole,
    queryTotal: state.totalEmails,
  })));
  const viewMailboxes = useMemo(
    () => (viewingAccountId
      ? (accountMailboxes[viewingAccountId] ?? (viewingAccountId === activeAccountId ? mailboxes : []))
      : mailboxes),
    [viewingAccountId, accountMailboxes, mailboxes, activeAccountId],
  );

  const [isProcessing, setIsProcessing] = useState(false);
  const later = useTimeoutWhileMounted();
  // The ⋮, Move to and Tag menus are the ContextMenu, as every menu (R6).
  const overflowMenu = useContextMenu<null>();
  const menuOpen = overflowMenu.contextMenu.isOpen;
  const closeMenu = overflowMenu.closeContextMenu;
  const moveMenu = useContextMenu<null>();
  const moveOpen = moveMenu.contextMenu.isOpen;
  const closeMove = moveMenu.closeContextMenu;
  // Gmail's "Move to" menu opens on a search field that narrows the folders.
  const tagMenu = useContextMenu<null>();
  const tagOpen = tagMenu.contextMenu.isOpen;
  const closeTag = tagMenu.closeContextMenu;
  const toggleFrom = (menu: typeof overflowMenu) => ({
    onClick: (e: React.MouseEvent<HTMLElement>) => menu.openContextMenuFrom(e.currentTarget, null, "start"),
  });

  const { ask, around } = useMailAskHere();
  const selectionAt = selectionPlace(selectedEmailKeys);

  const selectionCount = selectedEmailKeys.size;
  const hasSelection = selectionCount > 0;
  // The selection's plugin buttons; those that don't fit the bar are in its ⋮.
  const barRef = useRef<HTMLDivElement>(null);
  const allSelected = hasSelection && selectionCount === emails.length;
  // Optimistic updates and demo fixtures can briefly leave the server total
  // behind the rows already loaded. Never render an impossible "23 of 22".
  // A unified or cross-account view is no single folder, so it has no folder
  // count: its total is what the accounts' queries reported (#1471).
  const knownTotal = totalCount ?? (isUnifiedView ? queryTotal : undefined);
  const displayedTotal = Math.max(knownTotal ?? loadedCount, loadedCount);
  // The "Unread first" inbox gives each section its own readout instead.
  const sectioned = !!useUnreadFirstSection();

  const currentRole = viewMailboxes.find((mb) => mb.id === selectedMailbox)?.role
    ?? (isUnifiedView ? (unifiedRole ?? undefined) : undefined);
  const isInJunk = currentRole === "junk";
  const isInTrash = currentRole === "trash";
  // Marking your own drafts or sent mail as spam is meaningless.
  const spamApplicable = spamApplicableIn(currentRole);
  // Report phishing for the selection, one report per message (enterprise pack).
  const selectionForPhishing = useEmailStore(useShallow((state) => resolveSelectedEmails(state)));
  const phishing = usePhishingReport(selectionForPhishing, currentRole);
  const tPhishing = useTranslations("phishing_report");

  // Every action reports its outcome the way the default toolbar does: a
  // rejected promise or a store error turns into an error toast instead of
  // an unhandled rejection with nothing on screen.
  const run = async (
    action: () => Promise<boolean | void>,
    messages?: Parameters<typeof runBatchEmailAction>[3],
  ) => {
    if (!client || isProcessing) return;
    setIsProcessing(true);
    try {
      if (messages) {
        await runBatchEmailAction(emailStore.getState, emailStore.setState, action, messages);
      } else {
        try {
          await action();
        } catch (error) {
          console.error("Mountain View toolbar action failed:", error);
          toast.error(tNotifications("error_updating"));
        }
      }
    } finally {
      later(() => setIsProcessing(false), 400);
    }
  };

  // With a toast that offers Undo (and Ctrl+Z), as in the default toolbar.
  const markSelectionRead = (activeClient: NonNullable<typeof client>, read: boolean) =>
    markSelectionReadWithUndo(emailStore.getState, emailStore.setState, activeClient, read, {
      success: tNotifications(read ? "emails_marked_read" : "emails_marked_unread", { count: selectionCount }),
      error: tNotifications("error_updating"),
      labels: undo,
    });

  const handleSelectAllToggle = () => {
    if (disabled) return;
    if (hasSelection) {
      if (allSelected) clearSelection();
      else selectAllEmails();
      return;
    }
    if (emails.length > 0) selectAllEmails();
  };

  // Not `run`: the toolbar stays usable while it asks, and waits only once the user said yes.
  const handleDelete = async () => {
    if (!client || isProcessing) return;
    try {
      // Each message is destroyed or moved to the Trash by where it is, not by the folder on screen.
      await deleteMessages(emailStore.getState, emailStore.setState, {
        client, confirm: confirmAt(ask.confirm, selectionAt), t: tRoot, tRemove, undo, disableThreading,
        beforeDelete: () => setIsProcessing(true),
      });
    } catch (error) {
      console.error("Mountain View toolbar action failed:", error);
      toast.error(tNotifications("error_updating"));
    } finally {
      later(() => setIsProcessing(false), 400);
    }
  };

  const handleArchive = async () => {
    if (!client || isProcessing) return;
    // The messages ticked when it was asked.
    const ticks = emailStore.getState().selectedEmailKeys;
    const keys = listSelectionFor(emailStore.getState, client, "archive");
    const messages = resolveSelectedEmails({ ...emailStore.getState(), selectedEmailKeys: keys });
    const answered = askedAbout(emailStore.getState, messages);
    if (!(await confirmMailRemoval("archive", selectionCount, confirmAt(ask.confirm, selectionAt), tRemove))) return;
    const { get: asked, view, gone } = answered();
    if (gone) {
      toast.error(tRoot("deep_link.message_not_found"));
      return;
    }
    const sameTicks = !view && emailStore.getState().selectedEmailKeys === ticks;
    await run(() => (sameTicks ? batchArchive(client) : batchArchive(client, undefined, keys, view)), {
      success: batchToastTitle(tRoot, "archive", selectionRows, disableThreading),
      error: tNotifications("error_archiving"),
      describeError: (error) => error instanceof ArchiveMailboxNotFoundError
        ? tViewer("archive_mailbox_not_found")
        : undefined,
      undo: undoMoveAction(emailStore.getState, client, restoreBatchesFor(asked, messages, client), undo),
    });
  };

  const selectedEmails = resolveSelectedEmails(emailStore.getState());
  const selectedIdKey = selectedEmails.map((email) => email.id).join(" ");
  const bulkContext = useMemo(() => ({ emailIds: selectedIdKey ? selectedIdKey.split(" ") : [] }), [selectedIdKey]);
  // The selection as the list's bar counts it: conversations when it shows
  // them, for the toasts of every batch action here (mail-18).
  const selectionRows = selectionRowCount(selectedEmails, selectionCount, disableThreading);
  // "Remove from this folder" (#615), when every selected message is also in
  // another folder.
  const removeFromFolder = useRemoveFromFolder();
  const folderToLeave = useEmailStore(removalFolder);
  const selectionCanLeaveFolder = selectedEmails.length > 0
    && selectedEmails.every((email) => canRemoveFromFolder(email, folderToLeave));

  // The same targets the row's own context menu offers: the folders of the
  // login the selection is in (moveFoldersFor), with the selection's account
  // leading (#1149). A selection of several logins, or of a login whose
  // folders can't be had, is offered none, and Move says why.
  const moveFolders = useMoveFolders(selectedEmails);
  const moveUnavailable = useMoveUnavailableHint()(selectedEmails.length > 0 ? moveFolders.unavailable : undefined);
  const moveModel = useMoveMenu(moveFolders.mailboxes, {
    currentMailboxId: selectedMailbox,
    ownerAccountId: resolveMoveOwnerAccountId(selectedEmails[0], moveFolders.mailboxes, selectedMailbox),
    emails: selectedEmails,
    heading: moveFolders.owner,
  });
  const chooseMoveFolder = useChooseMoveFolder();

  // What the tag picker shows: a tag every selected message carries is
  // checked, one only some of them carry is drawn as partial.
  const tagCounts = new Map<string, number>();
  for (const email of selectedEmails) {
    for (const tagId of getEmailTagIds(email.keywords)) tagCounts.set(tagId, (tagCounts.get(tagId) ?? 0) + 1);
  }
  const appliedTags: string[] = [];
  const partialTags: string[] = [];
  for (const [tagId, count] of tagCounts) (count === selectedEmails.length ? appliedTags : partialTags).push(tagId);

  const handleMove = (mailboxId: string) => {
    closeMove();
    const restore = client ? restoreBatchesForSelection(emailStore.getState, client) : null;
    // What a mixed-account list moves to another account moves back that way.
    const receipts: CrossAccountMoveReceipt[] = [];
    // "3 conversations moved to Family", as the list's bar says it (mail-18).
    const destination = moveFolders.mailboxes.find((m) => m.id === mailboxId);
    void run(async () => (client ? batchMoveToMailbox(client, mailboxId, undefined, receipts) : false), {
      success: batchToastTitle(tRoot, "move", selectionRows, disableThreading, destination ? getMailboxPath(destination, moveFolders.mailboxes) : undefined),
      error: tNotifications("move_failed"),
      undo: undoMoveAction(emailStore.getState, client, restore, undo, receipts),
    });
  };

  // A tag the whole selection carries comes off; any other goes onto all of
  // it, as in the default toolbar.
  const handleToggleTag = (tagId: string) => {
    const add = !appliedTags.includes(tagId);
    void run(async () => {
      if (client) {
        await setSelectionTagWithUndo(emailStore.getState, client, tagId, add, {
          describe: (count) => tNotifications(add ? "emails_tagged" : "tag_removed_count", { count }),
          labels: undo,
        });
      }
    });
  };

  const handleSpam = () =>
    run(async () => {
      if (!client) return;
      // The ticks as the conversation rule lets Spam and Not spam take them.
      const messages = ruleSelection(emailStore.getState, client, isInJunk ? "notSpam" : "spam");
      if (messages.length === 0) {
        toast.info(tRoot("notifications.spam_own_copies", { count: emailStore.getState().selectedEmailKeys.size }));
        return;
      }
      const ids = messages.map((email) => email.id);
      const restore = restoreBatchesFor(emailStore.getState, messages, client, undefined, { spam: true });
      try {
        if (isInJunk) {
          if (await batchUndoSpam(client, ids)) toastWithUndo(tSpam("toast_not_spam_batch", { count: ids.length }), undoMoveAction(emailStore.getState, client, restore, undo));
        } else {
          if (await batchMarkAsSpam(client, ids)) toastWithUndo(tSpam("toast_batch", { count: ids.length }), undoMoveAction(emailStore.getState, client, restore, undo));
        }
      } catch {
        toast.error(isInJunk ? tSpam("error_not_spam") : tSpam("error"));
      }
    });

  return around(ask.place(
    selectionAt,
    // 5px in, so select-all's box sits over the rows' boxes: a row draws its
    // 18px box 16px in (12px row padding + 4px), centred at 25px (#1473).
    <div ref={barRef} className="flex items-center gap-1 h-12 ps-[5px] pe-2 shrink-0" data-mv-list-toolbar="">
      <button
        type="button"
        role="checkbox"
        aria-checked={allSelected ? true : hasSelection ? "mixed" : false}
        onClick={handleSelectAllToggle}
        disabled={disabled}
        title={
          hasSelection
            ? allSelected
              ? tBatch("clear_selection")
              : tBatch("select_all")
            : tBatch("select")
        }
        className={cn(
          "grid place-items-center w-10 h-10 rounded-full transition-colors shrink-0",
          "text-muted-foreground hover:bg-foreground/10 hover:text-foreground",
          hasSelection && "text-primary",
          disabled && "opacity-50 cursor-not-allowed hover:bg-transparent"
        )}
      >
        {hasSelection ? (
          <CheckSquare className="w-[18px] h-[18px]" />
        ) : (
          <Square className="w-[18px] h-[18px]" />
        )}
      </button>

      <ToolbarButton
        icon={RefreshCw}
        label={tCommon("refresh")}
        onClick={onRefresh}
        disabled={!client || isRefreshing}
        busy={isRefreshing}
      />

      <div className="relative shrink-0">
        <button
          type="button"
          {...toggleFrom(overflowMenu)}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          title={tViewer("more_actions")}
          aria-label={tViewer("more_actions")}
          className={cn(
            "grid place-items-center w-10 h-10 rounded-full transition-colors",
            menuOpen
              ? "bg-foreground/10 text-foreground"
              : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
          )}
        >
          <MoreVertical className="w-[18px] h-[18px]" />
        </button>
        <ContextMenu ref={overflowMenu.menuRef} isOpen={menuOpen} position={overflowMenu.contextMenu.position} onClose={closeMenu}>
          <div className="min-w-56" data-mv-overflow-menu="">
            <MailGroupByDateItem onPicked={closeMenu} />
            <ContextMenuSeparator />
            <ContextMenuItem
              icon={CheckCheck}
              label={tFolder("mark_folder_read")}
              disabled={!onMarkFolderRead}
              onClick={() => {
                closeMenu();
                onMarkFolderRead?.();
              }}
            />
            {onMarkAllFoldersRead && (
              <ContextMenuItem
                icon={CheckCheck}
                label={tFolder("mark_all_folders_read")}
                onClick={() => {
                  closeMenu();
                  onMarkAllFoldersRead();
                }}
              />
            )}
            {/* Offered only where emptying a folder is the usual thing to
                do: spam and the bin. */}
            {onEmptyFolder && (isInJunk || isInTrash) && (
              <>
                <ContextMenuSeparator />
                <ContextMenuItem
                  icon={TrashX}
                  label={isInTrash ? tP2("empty_trash") : tP2("empty_spam")}
                  destructive
                  onClick={() => {
                    closeMenu();
                    onEmptyFolder();
                  }}
                />
              </>
            )}
            {hasSelection && (
              <PluginMenuSection surface="message-bulk-actions" context={bulkContext} mailboxRole={currentRole ?? null} root={barRef} onRan={closeMenu} />
            )}
          </div>
        </ContextMenu>
      </div>

      {hasSelection && !disabled && (
        <>
          <div className="w-px h-6 bg-border mx-1 shrink-0" />
          {archiveActionEnabled && (
            <ToolbarButton
              icon={Archive}
              label={tMenu("archive")}
              onClick={() => void handleArchive()}
              disabled={isProcessing}
              busy={isProcessing}
            />
          )}
          {spamApplicable && (
            <ToolbarButton
              icon={isInJunk ? ShieldCheck : ShieldAlert}
              label={isInJunk ? tMenu("not_spam") : tMenu("mark_as_spam")}
              onClick={handleSpam}
              disabled={isProcessing}
            />
          )}
          {phishing.available && (
            <ToolbarButton
              icon={FishHook}
              label={tPhishing("action")}
              onClick={phishing.report}
              disabled={isProcessing}
            />
          )}
          {selectionCanLeaveFolder && (
            <ToolbarButton
              icon={FolderX}
              label={tMenu("remove_from_folder")}
              onClick={() => run(() => removeFromFolder(resolveSelectedEmails(emailStore.getState())))}
              disabled={isProcessing}
            />
          )}
          <ToolbarButton
            icon={Trash2}
            label={tBatch("delete")}
            onClick={() => void handleDelete()}
            disabled={isProcessing}
            className="hover:text-destructive"
          />
          {/* Gmail's order: what to do with it, how it reads, where it goes. */}
          <div className="w-px h-6 bg-border mx-1 shrink-0" />
          <ToolbarButton
            icon={MailOpen}
            label={tBatch("mark_read")}
            onClick={() => run(async () => { if (client) await markSelectionRead(client, true); })}
            disabled={isProcessing}
          />
          <ToolbarButton
            icon={Mail}
            label={tBatch("mark_unread")}
            onClick={() => run(async () => { if (client) await markSelectionRead(client, false); })}
            disabled={isProcessing}
          />
          <div className="w-px h-6 bg-border mx-1 shrink-0" />
          {moveUnavailable && (
            <button
              type="button"
              disabled
              title={moveUnavailable}
              aria-label={`${tMenu("move_to")}. ${moveUnavailable}`}
              data-mv-move-unavailable=""
              className="grid place-items-center w-10 h-10 rounded-full text-muted-foreground opacity-50 shrink-0"
            >
              <FolderInput className="w-[18px] h-[18px]" />
            </button>
          )}
          {!moveMenuIsEmpty(moveModel) && (
            <div className="relative shrink-0">
              <button
                type="button"
                {...toggleFrom(moveMenu)}
                aria-haspopup="menu"
                aria-expanded={moveOpen}
                title={tMenu("move_to")}
                aria-label={tMenu("move_to")}
                className={cn(
                  "grid place-items-center w-10 h-10 rounded-full transition-colors",
                  moveOpen
                    ? "bg-foreground/10 text-foreground"
                    : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
                )}
              >
                <FolderInput className="w-[18px] h-[18px]" />
              </button>
              <ContextMenu ref={moveMenu.menuRef} isOpen={moveOpen} position={moveMenu.contextMenu.position} onClose={closeMove}>
                <div className="min-w-64" data-mv-move-menu="">
                  <ContextMenuHeader>{tMenu("move_to")}</ContextMenuHeader>
                  <MoveFolderList
                    model={moveModel}
                    alwaysFilter
                    onPick={handleMove}
                    onChooseFolder={chooseMoveFolder
                      ? () => { const anchorRect = pointAnchorRect(moveMenu.contextMenu.position.x, moveMenu.contextMenu.position.y); closeMove(); chooseMoveFolder({ emails: selectedEmails, onMove: handleMove, anchorRect }); }
                      : undefined}
                  />
                  {onCreateFolder && (
                    <>
                      <ContextMenuSeparator />
                      <ContextMenuItem
                        icon={Plus}
                        label={tSidebar("create_label")}
                        onClick={() => { closeMove(); onCreateFolder(); }}
                      />
                    </>
                  )}
                </div>
              </ContextMenu>
            </div>
          )}
          <div className="relative shrink-0">
            <button
              type="button"
              {...toggleFrom(tagMenu)}
              aria-haspopup="menu"
              aria-expanded={tagOpen}
              title={tMenu("tag")}
              aria-label={tMenu("tag")}
              className={cn(
                "grid place-items-center w-10 h-10 rounded-full transition-colors",
                tagOpen
                  ? "bg-foreground/10 text-foreground"
                  : "text-muted-foreground hover:bg-foreground/10 hover:text-foreground"
              )}
            >
              <Tag className="w-[18px] h-[18px]" />
            </button>
            <ContextMenu ref={tagMenu.menuRef} isOpen={tagOpen} position={tagMenu.contextMenu.position} onClose={closeTag}>
              <div className="w-64">
                <TagPicker selectedIds={appliedTags} partialIds={partialTags} onToggle={handleToggleTag} scope={commonTagScope(emailStore.getState, selectedEmails)} />
              </div>
            </ContextMenu>
          </div>
          <PluginActions
            surface="message-bulk-actions"
            context={bulkContext}
            mailboxRole={currentRole ?? null}
            compact
            fold="shrink"
            buttonClassName="w-10 h-10 px-0 rounded-full"
            iconClassName="w-[18px] h-[18px]"
          />
          <span className="ms-2 text-sm text-muted-foreground truncate">
            {disableThreading
              ? tBatch("selected_messages", { count: selectionCount })
              : tRoot("mail_list_extra.selected_conversations", { count: selectionRows })}
          </span>
        </>
      )}

      <div className="flex-1 min-w-0" />

      {loadedCount > 0 && !sectioned && (
        <span className="text-xs text-muted-foreground tabular-nums pe-2 shrink-0">
          {/* The range readout. The list grows as it scrolls rather than
              paging, so there are no previous/next arrows to go with it. */}
          {t("conversations_range", { from: 1, to: loadedCount, total: displayedTotal })}
        </span>
      )}

    </div>,
  ));
}
