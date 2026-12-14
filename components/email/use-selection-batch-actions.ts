"use client";

import type { ConfirmFn } from "@/lib/mail-removal-confirm";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { MoveFolders } from "@/stores/email/types";
import type { Email, Mailbox, UnifiedMailboxRole } from "@/lib/jmap/types";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { useMemo } from "react";
import { batchToastTitle } from "@/lib/selection-toast";
import { useEmailStore } from "@/stores/email-store";
import { ArchiveMailboxNotFoundError } from "@/stores/email/archive";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { bulkDeleteIsPermanent, viewedFolder } from "@/stores/email/deletes";
import { confirmBatchDelete } from "@/lib/batch-delete-confirm";
import { restoreBatchesForSelection } from "@/stores/email/restore-points";
import { type CrossAccountMoveReceipt } from "@/stores/email/types";
import { useShallow } from "zustand/react/shallow";
import { emailKeyFor, getEmailTagIds } from "@/lib/thread-utils";
import { useTranslations } from "next-intl";
import { toast } from "@/stores/toast-store";
import { confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { markSelectionReadWithUndo, runBatchEmailAction, setSelectionStarredWithUndo, setSelectionTagWithUndo, toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { commonTagScope } from "@/hooks/use-account-tags";


interface UseSelectionBatchActionsOptions {
  client: IJMAPClient | null;
  confirmDialog: ConfirmFn;
  disableThreading: boolean;
  emails: Email[];
  /** A batch action is running: the bar's buttons wait. */
  isProcessing: boolean;
  isUnifiedView: boolean;
  /** Runs `fn` after `ms` unless the list has gone (useTimeoutWhileMounted). */
  later: (fn: () => void, ms: number) => void;
  mailboxes: Mailbox[];
  selectedEmailKeys: Set<string>;
  selectedMailbox: string;
  /** The folders the selection's own login offers (useMoveFolders). */
  selectionFolders: MoveFolders;
  /** What the bar counts: conversations when it shows them (mail-18). */
  selectionRows: number;
  setIsProcessing: (processing: boolean) => void;
  unifiedRole: UnifiedMailboxRole | null;
}

/**
 * What the selection bar does to the ticked rows: mark read or unread, tag,
 * star, report spam or not spam, archive, move and delete, each with Undo
 * and a toast that counts what the bar counts (mail-18). One at a time:
 * the bar's buttons wait while one runs.
 */
export function useSelectionBatchActions(page: UseSelectionBatchActionsOptions) {
  const {
    client, confirmDialog, disableThreading, emails, isProcessing, isUnifiedView, later, mailboxes, selectedEmailKeys, selectedMailbox, selectionFolders, selectionRows, setIsProcessing, unifiedRole,
  } = page;
  const tSpam = useTranslations('email_viewer.spam');
  const tNotifications = useTranslations('notifications');
  const tSelection = useTranslations('selectionView');
  const tViewer = useTranslations('email_viewer');
  const tRoot = useTranslations();
  const undo = undoLabels(tNotifications);
  const tRemove = useTranslations('email_list.confirm_remove');
  const { batchDelete, batchMoveToMailbox, batchArchive, batchMarkAsSpam, batchUndoSpam } = useEmailStore(useShallow((state) => ({
    batchDelete: state.batchDelete, batchMoveToMailbox: state.batchMoveToMailbox, batchArchive: state.batchArchive,
    batchMarkAsSpam: state.batchMarkAsSpam, batchUndoSpam: state.batchUndoSpam,
  })));

  // The store reports a refused message (a read-only shared folder) through
  // its error; the rest of the selection is marked.
  // A toast with Undo (and Ctrl+Z) puts the messages back as they were.
  const markSelectionRead = (read: boolean) => client
    ? markSelectionReadWithUndo(client, read, {
        success: tNotifications(read ? 'emails_marked_read' : 'emails_marked_unread', { count: selectedEmailKeys.size }),
        error: tNotifications('error_updating'),
        labels: undo,
      })
    : Promise.resolve();

  const handleBatchMarkAsRead = async (read: boolean) => {
    if (!client || isProcessing) return;
    setIsProcessing(true);
    try {
      await markSelectionRead(read);
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  // What the tag picker shows for the selection: a tag on every selected
  // message is checked, one on only some of them is drawn as partial.
  const selectionTags = useMemo(() => {
    const selected = emails.filter((email) => selectedEmailKeys.has(emailKeyFor(email)));
    const counts = new Map<string, number>();
    for (const email of selected) {
      for (const tagId of getEmailTagIds(email.keywords)) counts.set(tagId, (counts.get(tagId) ?? 0) + 1);
    }
    const all: string[] = [];
    const some: string[] = [];
    for (const [tagId, count] of counts) (count === selected.length ? all : some).push(tagId);
    // A selection within one group account offers that account's shared tags.
    return { all, some, scope: commonTagScope(selected) };
  }, [emails, selectedEmailKeys]);

  // A tag every selected message has comes off; any other goes onto all of
  // them. The selection stays, so several tags can be changed in a row.
  const handleBatchToggleTag = async (tagId: string) => {
    if (!client) return;
    try {
      const add = !selectionTags.all.includes(tagId);
      await setSelectionTagWithUndo(client, tagId, add, {
        describe: (count) => tNotifications(add ? 'emails_tagged' : 'tag_removed_count', { count }),
        labels: undo,
      });
    } catch (error) {
      console.error("Failed to tag emails:", error);
      toast.error(tNotifications('error_updating'));
    }
  };

  const handleBatchSetStarred = async (starred: boolean) => {
    if (!client || isProcessing) return;
    setIsProcessing(true);
    try {
      await setSelectionStarredWithUndo(client, starred, {
        success: tSelection(starred ? 'starred' : 'unstarred'),
        error: tNotifications('error_updating'),
        labels: undo,
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchUndoSpam = async () => {
    if (!client || isProcessing) return;
    setIsProcessing(true);
    try {
      const emailIds = resolveSelectedEmails(useEmailStore.getState()).map(e => e.id);
      const restore = restoreBatchesForSelection(client);
      if (await batchUndoSpam(client, emailIds)) {
        toastWithUndo(tSpam('toast_not_spam_batch', { count: emailIds.length }), undoMoveAction(client, restore, undo));
      }
    } catch {
      toast.error(tSpam('error_not_spam'));
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchMarkAsSpam = async () => {
    if (!client || isProcessing) return;
    setIsProcessing(true);
    try {
      const emailIds = resolveSelectedEmails(useEmailStore.getState()).map(e => e.id);
      const restore = restoreBatchesForSelection(client);
      if (await batchMarkAsSpam(client, emailIds)) {
        toastWithUndo(tSpam('toast_batch', { count: emailIds.length }), undoMoveAction(client, restore, undo));
      }
    } catch {
      toast.error(tSpam('error'));
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchArchive = async () => {
    if (!client || isProcessing) return;
    if (!(await confirmMailRemoval('archive', selectedEmailKeys.size, confirmDialog, tRemove))) return;
    setIsProcessing(true);
    const rows = selectionRows;
    const restore = restoreBatchesForSelection(client);
    try {
      await runBatchEmailAction(() => batchArchive(client), {
        success: batchToastTitle(tRoot, 'archive', rows, disableThreading),
        error: tNotifications('error_archiving'),
        describeError: (error) => error instanceof ArchiveMailboxNotFoundError
          ? tViewer('archive_mailbox_not_found')
          : undefined,
        undo: undoMoveAction(client, restore, undo),
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchMoveToMailbox = async (mailboxId: string) => {
    if (!client || isProcessing) return;
    setIsProcessing(true);
    const rows = selectionRows;
    // Undo puts the messages back; those a mixed-account list moved to
    // another account move back the same way (the receipts).
    const restore = restoreBatchesForSelection(client);
    const receipts: CrossAccountMoveReceipt[] = [];
    try {
      // The selection's own login's folder list, the one the move uses.
      const folders = selectionFolders.mailboxes;
      const destination = folders.find((m) => m.id === mailboxId);
      await runBatchEmailAction(() => batchMoveToMailbox(client, mailboxId, undefined, receipts), {
        // "3 conversations moved to Family" (mail-18).
        success: batchToastTitle(tRoot, 'move', rows, disableThreading, destination ? getMailboxPath(destination, folders) : undefined),
        error: tNotifications('move_failed'),
        undo: undoMoveAction(client, restore, undo, receipts),
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchDelete = async () => {
    if (!client || isProcessing) return;

    const currentMailbox = viewedFolder(mailboxes, { selectedMailbox, isUnifiedView, unifiedRole });
    const isInTrash = bulkDeleteIsPermanent(currentMailbox);

    if (!(await confirmBatchDelete({
      count: selectedEmailKeys.size, permanent: isInTrash, folder: currentMailbox, confirm: confirmDialog, t: tRoot, tRemove,
    }))) return;

    setIsProcessing(true);
    const rows = selectionRows;
    const restore = isInTrash ? null : restoreBatchesForSelection(client);
    try {
      await runBatchEmailAction(() => batchDelete(client, isInTrash), {
        success: batchToastTitle(tRoot, isInTrash ? 'delete' : 'trash', rows, disableThreading),
        error: tNotifications('error_deleting'),
        undo: undoMoveAction(client, restore, undo),
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  return {
    handleBatchArchive, handleBatchDelete, handleBatchMarkAsRead, handleBatchMarkAsSpam, handleBatchMoveToMailbox, handleBatchSetStarred, handleBatchToggleTag, handleBatchUndoSpam, markSelectionRead, selectionTags,
  };
}
