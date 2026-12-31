"use client";

import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { MoveFolders } from "@/stores/email/types";
import type { Email } from "@/lib/jmap/types";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { useMemo } from "react";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { useEmailStore } from "@/stores/email-store";
import { ArchiveMailboxNotFoundError } from "@/stores/email/archive";
import { askedSelection, resolveSelectedEmails } from "@/stores/email/source-batches";
import { deleteMessages } from "@/lib/delete-messages";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import { listSelectionFor } from "@/stores/email/row-where";
import { sentCopiesOutsideFolder, type RowAction } from "@/lib/conversation-row";
import { listRowWhere } from "@/stores/email/row-where";
import { type CrossAccountMoveReceipt } from "@/stores/email/types";
import { useShallow } from "zustand/react/shallow";
import { emailKeyFor, getEmailTagIds } from "@/lib/thread-utils";
import { useTranslations } from "next-intl";
import { toast } from "@/stores/toast-store";
import { confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { confirmAt, selectionPlace, type MailAsk } from "@/components/email/mail-ask";
import { markSelectionReadWithUndo, runBatchEmailAction, setSelectionStarredWithUndo, setSelectionTagWithUndo, toastWithUndo, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { commonTagScope } from "@/hooks/use-account-tags";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";


interface UseSelectionBatchActionsOptions {
  client: IJMAPClient | null;
  /** Asks in the selection bar. */
  ask: MailAsk;
  disableThreading: boolean;
  emails: Email[];
  /** A batch action is running: the bar's buttons wait. */
  isProcessing: boolean;
  /** Runs `fn` after `ms` unless the list has gone (useTimeoutWhileMounted). */
  later: (fn: () => void, ms: number) => void;
  selectedEmailKeys: Set<string>;
  /** The folders the selection's own login offers (useMoveFolders). */
  selectionFolders: MoveFolders;
  /** What the bar counts: conversations when it shows them (mail-18). */
  selectionRows: number;
  setIsProcessing: (processing: boolean) => void;
}

/**
 * What the selection bar does to the ticked rows: mark read or unread, tag,
 * star, report spam or not spam, archive, move and delete, each with Undo
 * and a toast that counts what the bar counts (mail-18). One at a time:
 * the bar's buttons wait while one runs. A ticked conversation row gives
 * each action what the row's own action takes of it (listSelectionFor,
 * lib/conversation-row.ts; the store's batch actions keep to it on the
 * ticks too): no draft from outside Drafts, and Archive and Spam leave the
 * user's Sent copies in Sent.
 */
export function useSelectionBatchActions(page: UseSelectionBatchActionsOptions) {
  const emailStore = useEmailStoreApi();
  const {
    client, ask, disableThreading, emails, isProcessing, later, selectedEmailKeys, selectionFolders, selectionRows, setIsProcessing,
  } = page;
  const tSpam = useTranslations('email_viewer.spam');
  const tNotifications = useTranslations('notifications');
  const tSelection = useTranslations('selectionView');
  const tViewer = useTranslations('email_viewer');
  const tRoot = useTranslations();
  const undo = undoLabels(tNotifications);
  const confirm = () => confirmAt(ask.confirm, selectionPlace(emailStore.getState().selectedEmailKeys));
  const tRemove = useTranslations('remove_questions');
  /** The ticked messages `action` takes (listSelectionFor). */
  const keysFor = (action: RowAction) => listSelectionFor(emailStore.getState, client, action);
  const messagesOf = (keys: Set<string>) => resolveSelectedEmails({ ...emailStore.getState(), selectedEmailKeys: keys });
  /** Nothing the action may take: says why rather than doing nothing. */
  const sayNothingTaken = (action: RowAction): void => {
    const count = selectedEmailKeys.size;
    const drafts = messagesOf(selectedEmailKeys).every((email) => email.keywords?.$draft === true);
    toast.info(drafts
      ? tNotifications('row_only_drafts', { count })
      : tNotifications(action === 'spam' ? 'spam_own_copies' : 'archive_own_copies', { count }));
  };
  const { batchMoveToMailbox, batchArchive, batchMarkAsSpam, batchUndoSpam } = useEmailStore(useShallow((state) => ({
    batchMoveToMailbox: state.batchMoveToMailbox, batchArchive: state.batchArchive,
    batchMarkAsSpam: state.batchMarkAsSpam, batchUndoSpam: state.batchUndoSpam,
  })));

  // The store reports a refused message (a read-only shared folder) through
  // its error; the rest of the selection is marked.
  // A toast with Undo (and Ctrl+Z) puts the messages back as they were.
  const markSelectionRead = (read: boolean) => {
    if (!client) return Promise.resolve();
    const keys = keysFor('read');
    return markSelectionReadWithUndo(emailStore.getState, emailStore.setState, client, read, {
      success: tNotifications(read ? 'emails_marked_read' : 'emails_marked_unread', { count: keys.size }),
      error: tNotifications('error_updating'),
      labels: undo,
    });
  };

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
    return { all, some, scope: commonTagScope(emailStore.getState, selected) };
  }, [emailStore, emails, selectedEmailKeys]);

  // A tag every selected message has comes off; any other goes onto all of
  // them. The selection stays, so several tags can be changed in a row.
  const handleBatchToggleTag = async (tagId: string) => {
    if (!client) return;
    try {
      const add = !selectionTags.all.includes(tagId);
      await setSelectionTagWithUndo(emailStore.getState, client, tagId, add, {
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
      await setSelectionStarredWithUndo(emailStore.getState, emailStore.setState, client, starred, {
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
      const keys = keysFor('notSpam');
      const messages = messagesOf(keys);
      const emailIds = messages.map(e => e.id);
      const restore = restoreBatchesFor(emailStore.getState, messages, client, undefined, { spam: true });
      if (await batchUndoSpam(client, emailIds, keys)) {
        toastWithUndo(tSpam('toast_not_spam_batch', { count: emailIds.length }), undoMoveAction(emailStore.getState, client, restore, undo));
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
      const keys = keysFor('spam');
      const messages = messagesOf(keys);
      if (messages.length === 0) {
        sayNothingTaken('spam');
        return;
      }
      const emailIds = messages.map(e => e.id);
      const restore = restoreBatchesFor(emailStore.getState, messages, client, undefined, { spam: true });
      if (await batchMarkAsSpam(client, emailIds, keys)) {
        toastWithUndo(tSpam('toast_batch', { count: emailIds.length }), undoMoveAction(emailStore.getState, client, restore, undo));
      }
    } catch {
      toast.error(tSpam('error'));
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchArchive = async () => {
    if (!client || isProcessing) return;
    const keys = keysFor('archive');
    if (keys.size === 0) {
      sayNothingTaken('archive');
      return;
    }
    const asked = askedSelection(emailStore.getState, keys);
    if (!(await confirmMailRemoval('archive', keys.size, confirm(), tRemove))) return;
    const now = asked();
    if (!now) {
      toast.error(tRoot('deep_link.message_not_found'));
      return;
    }
    setIsProcessing(true);
    const rows = selectionRowCount(now.messages, now.keys.size, disableThreading);
    const restore = restoreBatchesFor(emailStore.getState, now.messages, client);
    try {
      await runBatchEmailAction(emailStore.getState, emailStore.setState, () => batchArchive(client, undefined, now.keys), {
        success: batchToastTitle(tRoot, 'archive', rows, disableThreading),
        error: tNotifications('error_archiving'),
        describeError: (error) => error instanceof ArchiveMailboxNotFoundError
          ? tViewer('archive_mailbox_not_found')
          : undefined,
        undo: undoMoveAction(emailStore.getState, client, restore, undo),
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  const handleBatchMoveToMailbox = async (mailboxId: string) => {
    if (!client || isProcessing) return;
    const keys = keysFor('move');
    if (keys.size === 0) {
      sayNothingTaken('move');
      return;
    }
    setIsProcessing(true);
    const rows = selectionRows;
    // Undo puts the messages back; those a mixed-account list moved to
    // another account move back the same way (the receipts).
    const restore = restoreBatchesFor(emailStore.getState, messagesOf(keys), client);
    const receipts: CrossAccountMoveReceipt[] = [];
    try {
      // The selection's own login's folder list, the one the move uses.
      const folders = selectionFolders.mailboxes;
      const destination = folders.find((m) => m.id === mailboxId);
      await runBatchEmailAction(emailStore.getState, emailStore.setState, () => batchMoveToMailbox(client, mailboxId, undefined, receipts, keys), {
        // "3 conversations moved to Family" (mail-18).
        success: batchToastTitle(tRoot, 'move', rows, disableThreading, destination ? getMailboxPath(destination, folders) : undefined),
        error: tNotifications('move_failed'),
        undo: undoMoveAction(emailStore.getState, client, restore, undo, receipts),
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  // Each message is destroyed or moved to the Trash by where it is, not by
  // the folder on screen (deleteMessages).
  const handleBatchDelete = async () => {
    if (!client || isProcessing) return;
    try {
      const keys = keysFor('delete');
      if (keys.size === 0) {
        sayNothingTaken('delete');
        return;
      }
      // The user's Sent copies a search lists among the ticked rows: said in the question and the toast.
      const sentCopies = sentCopiesOutsideFolder(messagesOf(keys), listRowWhere(emailStore.getState, client));
      await deleteMessages(emailStore.getState, emailStore.setState, {
        client, keys, sentCopies, confirm: confirm(), t: tRoot, tRemove, undo, disableThreading,
        // Not before the answer: the bar stays usable while it asks.
        beforeDelete: () => setIsProcessing(true),
      });
    } finally {
      later(() => setIsProcessing(false), 500);
    }
  };

  return {
    handleBatchArchive, handleBatchDelete, handleBatchMarkAsRead, handleBatchMarkAsSpam, handleBatchMoveToMailbox, handleBatchSetStarred, handleBatchToggleTag, handleBatchUndoSpam, markSelectionRead, selectionTags,
  };
}
