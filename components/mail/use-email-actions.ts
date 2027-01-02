"use client";

import { useShallow } from "zustand/react/shallow";
import { useRef } from "react";
import { useTranslations } from "next-intl";
import type { Email, Mailbox, ThreadGroup } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { confirmConversationRemoval, confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { confirmAt, readerPlace, rowPlace, selectionPlace, type MailAsk } from "@/components/email/mail-ask";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { deleteMessages } from "@/lib/delete-messages";
import { isArchiveActionEnabled } from "@/lib/archive-gate";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { createMailboxWithHooks } from "@/lib/plugin-mail-hooks";
import { STAR_KEYWORDS } from "@/lib/flag-colors";
import { keywordRestorePoints, recordQuietUndo, runBatchEmailAction, setConversationTagsWithUndo, toastWithUndo, undoKeywordAction, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { listBesideReader, returnToListAfterAction } from "@/lib/return-to-list";
import { stepListEmail } from "@/lib/list-step";
import { emailKeyFor, getThreadTagIds, starToggleTargets, threadKeyFor, tagChanges } from "@/lib/thread-utils";
import { actionKeyFor, originOf } from "@/lib/mail-origin";
import { captureListPlace } from "@/stores/email/list-requests";
import { listedOrOpen, messageMatcher, messagesMatcher, singleEmailMatcher } from "@/stores/email/row-patches";
import { askedMessages } from "@/stores/email/source-batches";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { debug } from "@/lib/debug";
import { clientForLogin } from "@/lib/login-client";
import { useRemoveFromFolder } from "@/hooks/use-remove-from-folder";
import { useChooseMoveFolder } from "@/components/email/move-to-dialog";
import type { InterfaceLayout, MailLayout } from "@/stores/settings-state";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { emailWriteSource, inAccountFolder, resolveEmailActionContext, resolveSourceActionContext, sourceActionFolders, moveFoldersFor, isInAccountOf, isOfOpenFolder, messageRef, sourceElsewhere, type MoveFolderUnavailableError } from "@/stores/email/routing";
import { ArchiveMailboxNotFoundError, ensureArchiveMailbox } from "@/stores/email/archive";
import { bulkDeleteIsPermanent, currentLeaveView, deleteDestroys, deleteDestroysIn, folderToLeave as leftFolder, folderToLeaveOnDelete, MessageMovedError, TrashMailboxNotFoundError, type LeaveView } from "@/stores/email/deletes";
import { rowMessages, sentCopiesOutsideFolder, type RowAction } from "@/lib/conversation-row";
import { listRowWhere } from "@/stores/email/row-where";
import { shownMailboxName } from "@/lib/mailbox-label";
import { removalFolder, canRemoveFromFolder } from "@/stores/email/moves";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import type { CrossAccountMoveReceipt, EmailBlobContext, EmailRestoreBatch, MoveUnavailableReason, EmailActionSource } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";
import { useEmailStoreApi } from "@/hooks/use-email-store-api";

interface EmailActionsOptions {
  client: IJMAPClient | null;
  selectedEmail: Email | null;
  emails: Email[];
  /** The folders of the login browsed (see viewMailboxes in the mail page). */
  viewMailboxes: Mailbox[];
  selectedMailbox: string;
  isUnifiedView: boolean;
  disableThreading: boolean;
  isMobile: boolean;
  /** Mountain View's list cursor is on a row that isn't open. */
  cursorOnly: boolean;
  /** The reading pane shows the open message's conversation. */
  paneConversationView: boolean;
  fullscreenReading: boolean;
  mailLayout: MailLayout;
  interfaceLayout: InterfaceLayout;
  conversationThread: ThreadGroup | null;
  closePhoneConversation: () => void;
  /** Asks in the page, where the action was started. */
  ask: MailAsk;
  moveUnavailableHint: (reason: MoveUnavailableReason | undefined) => string | undefined;
  /** Closes the open message and shows the list (the reader's Back). */
  backToList: () => void;
  openEmail: (email: Email) => Promise<unknown>;
  /** The copies of a message the store doesn't hold (the conversation on screen) take the folders it is in. */
  showFolders: (email: Email, mailboxIds: Record<string, boolean>) => void;
}

/** Where an action's question goes, and what happens on screen once the user said yes. */
interface AskedFrom {
  /** The place that asks (components/email/mail-ask); the reader or the message's row unless named. */
  at?: string;
  /** Runs after the yes, before the message leaves its folder. */
  leave?: () => void;
}

/**
 * What can be done to a message from the reader, the list, the keys and the
 * palette: delete, archive, move, spam and not spam, star, pin, tag, mark read
 * or unread, each with Undo. Taking the open message out of its folder goes
 * back to the list or on to the next message, as "Return to the list" says.
 */
export function useEmailActions({
  client, selectedEmail, emails, viewMailboxes, selectedMailbox, isUnifiedView,
  disableThreading, isMobile, cursorOnly, paneConversationView, fullscreenReading, mailLayout,
  interfaceLayout, conversationThread, closePhoneConversation, ask, moveUnavailableHint,
  backToList, openEmail, showFolders,
}: EmailActionsOptions) {
  const emailStore = useEmailStoreApi();
  const t = useTranslations();
  // The toasts' Undo after a delete to Trash, archive, move or spam report.
  const undo = undoLabels(useTranslations('notifications'));
  // "Confirm before deleting / archiving" (lib/mail-removal-confirm).
  const tRemove = useTranslations('remove_questions');
  const {
    markAsRead, toggleStar, deleteEmail, moveThreadToMailbox, fetchMailboxes, moveToMailboxCrossAware,
    markAsSpam, undoSpam, patchEmailKeywords, refreshCurrentMailbox, fetchTagCounts,
  } = useEmailStore(useShallow((state) => ({
    markAsRead: state.markAsRead, toggleStar: state.toggleStar, deleteEmail: state.deleteEmail,
    moveThreadToMailbox: state.moveThreadToMailbox,
    fetchMailboxes: state.fetchMailboxes, moveToMailboxCrossAware: state.moveToMailboxCrossAware,
    markAsSpam: state.markAsSpam, undoSpam: state.undoSpam, patchEmailKeywords: state.patchEmailKeywords,
    refreshCurrentMailbox: state.refreshCurrentMailbox, fetchTagCounts: state.fetchTagCounts,
  })));

  // A read or star change the server refused (a read-only shared folder)
  // leaves the message as it was; say so rather than fail silently.
  const toastUpdateFailure = (error: unknown) => {
    console.error("Failed to update email:", error);
    toast.error(t('notifications.error_updating'));
  };

  // A message the user marks read or unread, or stars: no toast, but Ctrl+Z
  // puts it back and a screen reader hears what happened. Not for the
  // automatic mark-as-read on opening a message. A conversation row passes
  // all of its messages: it stays bold while any of them is unread (#1683).
  const markReadWithUndo = async (target: Email | Email[], read: boolean): Promise<void> => {
    if (!client) return;
    const emails = Array.isArray(target) ? target : [target];
    const changing = emails.filter((email) => (email.keywords?.$seen ?? false) !== read);
    // A single message already in that state still goes to the store, as before.
    const sent = changing.length > 0 ? changing : emails.slice(0, 1);
    // Taken now: they name the account on screen, which can be another one later.
    const before = keywordRestorePoints(emailStore.getState, sent, ['$seen'], { $seen: read });
    const results = await Promise.all(sent.map((email) => markAsRead(client, email.id, read, ...messageRef(emailStore.getState, email))));
    const done = new Set(sent.filter((_, i) => results[i]).map(emailKeyFor));
    if (done.size === 0) return;
    const points = before.filter((point) => done.has(point.key));
    recordQuietUndo(
      t(read ? 'notifications.email_marked_read' : 'notifications.email_marked_unread'),
      undoKeywordAction(emailStore.getState, client, points, undo),
    );
  };
  // A conversation row's star covers its whole conversation (#1985).
  const toggleStarWithUndo = async (email: Email, conversation?: Email[]): Promise<void> => {
    if (!client) return;
    const changing = starToggleTargets(email, conversation);
    const wasStarred = changing[0].keywords?.$flagged === true;
    // With the color bits, so Undo of an unstar brings the color back.
    const points = keywordRestorePoints(emailStore.getState, changing, [...STAR_KEYWORDS]);
    const results = await Promise.all(changing.map((e) => toggleStar(client, e.id, ...messageRef(emailStore.getState, e))));
    const done = points.filter((_, i) => results[i]);
    if (done.length === 0) return;
    recordQuietUndo(
      t(wasStarred ? 'notifications.email_unstarred' : 'notifications.email_starred'),
      undoKeywordAction(emailStore.getState, client, done, undo),
    );
  };

  // The reader's toolbar while the message is open in it, else its row in the list.
  const openReaderPlace = () => {
    if (isMobile && conversationThread) return readerPlace(conversationThread.latestEmail);
    const open = emailStore.getState().selectedEmail;
    return open && !cursorOnly ? readerPlace(open) : null;
  };
  const listRowPlace = (email: Email) => {
    const key = emailKeyFor(email);
    const rows = emailStore.getState().listRows ?? [];
    const row = rows.find((r) => r.key === key) ?? rows.find((r) => r.members.includes(key));
    return row ? `row:${row.key}` : rowPlace(email);
  };
  const placeOf = (email: Email) => {
    const reader = openReaderPlace();
    return reader === readerPlace(email) ? reader : listRowPlace(email);
  };

  // Delete on the ticked rows: the batch delete, asked first as the
  // settings say, with Undo. False when the user said no. `oneConversation`:
  // the rows are one conversation row's messages, asked about as that one
  // item (confirmConversationRemoval), never with the batch question.
  const deleteSelectedRows = async (opts: { beforeDelete?: () => void; reopen?: () => void; oneConversation?: boolean; sentCopies?: number; keys?: Set<string>; forGood?: boolean; at?: string } = {}): Promise<boolean> => {
    if (!client) return false;
    const { at = selectionPlace(emailStore.getState().selectedEmailKeys), ...options } = opts;
    return deleteMessages(emailStore.getState, emailStore.setState, { client, confirm: confirmAt(ask.confirm, at), t, tRemove, undo, disableThreading, ...options });
  };

  // Taking the open message out of the folder (delete, archive, move, spam,
  // not spam, remove from folder) returns to the list (Gmail-style), not the
  // next email, unless the user turned the setting off. Called once
  // the action is confirmed and right before the store removes the row: with
  // nothing selected its remove-and-advance opens nothing, so the next message
  // is not loaded and marked read on the way. A Mountain View cursor is no
  // open message and moves on to the next row. A message the list doesn't
  // hold (a quick filter dropped it, or a link opened it) has no next row
  // either. It is closed too when it says where it was read from; else it
  // stays selected, and the store finds it through that (#695). (#1458)
  //
  // Left alone, the setting follows the layout (lib/return-to-list): with the
  // list beside the reading pane the next message opens instead, as in
  // Outlook. With the conversation in the reading pane that is the next
  // conversation down the list (the one above at the end), as its row opens it.
  const returnsToList = () => returnToListAfterAction(
    !fullscreenReading && listBesideReader({ mailLayout, interfaceLayout, isMobile }),
  );
  const leaveIfOpen = (email: Email) => {
    const { selectedEmail: open, emails: rows, listRows } = emailStore.getState();
    const key = emailKeyFor(email);
    const isIt = messageMatcher(email);
    if (!open || !isIt(open) || cursorOnly) return;
    const listed = rows.some(isIt);
    if (!listed && !originOf(email)) return;
    // Without a next one a phone would keep an empty reader.
    if (returnsToList() || (!listed && isMobile)) {
      backToList();
      return;
    }
    if (!listed || !paneConversationView || !listRows) return;
    const below = stepListEmail(rows, key, 1, listRows);
    const next = below && emailKeyFor(below) !== key ? below : stepListEmail(rows, key, -1, listRows);
    if (!next || emailKeyFor(next) === key || threadKeyFor(next) === threadKeyFor(email)) return;
    backToList();
    void openEmail(next);
  };
  // Undo puts back the message that was open, and opens it again, where it
  // was open in the reading pane. Phones stay in the list.
  const reopenEmailRef = useRef<((email: Email) => Promise<unknown>) | null>(null);
  const reopenAfterUndo = (email: Email) => {
    const { selectedEmail: open, emails: rows } = emailStore.getState();
    const isIt = messageMatcher(email);
    if (isMobile || !open || !isIt(open)) return undefined;
    // What was unread before the action: the message opened in its place gets
    // marked read by opening, and Undo leaves it for the one put back, so it
    // gets its unread mark back (mail-p3-6).
    const unreadBefore = new Set(rows.filter((e) => !e.keywords?.$seen).map(emailKeyFor));
    const actionClient = client;
    // The message the action opens next; one the user picks after it keeps its mark.
    let opened: string | null = null;
    const stopWatching = emailStore.subscribe((state, prev) => {
      if (state.selectedEmail === prev.selectedEmail || !state.selectedEmail) return;
      if (isIt(state.selectedEmail)) return;
      opened = emailKeyFor(state.selectedEmail);
      stopWatching();
    });
    setTimeout(stopWatching, 60_000);
    return () => {
      stopWatching();
      const state = emailStore.getState();
      const shown = state.selectedEmail;
      if (actionClient && shown && opened !== null && emailKeyFor(shown) === opened) {
        const thread = threadKeyFor(shown);
        for (const e of state.emails) {
          if (threadKeyFor(e) !== thread || !e.keywords?.$seen || !unreadBefore.has(emailKeyFor(e))) continue;
          void state.markAsRead(actionClient, e.id, false, actionKeyFor(e)).catch((error) => {
            debug.error('Failed to mark unread again after Undo:', error);
          });
        }
      }
      const restored = state.emails.find(singleEmailMatcher(email.id, actionKeyFor(email)));
      if (restored) void reopenEmailRef.current?.(restored);
    };
  };

  // What a yes was about has left the list: nothing is done, and it says so.
  const sayGone = () => { toast.error(t('deep_link.message_not_found')); };
  // It is no longer where the question about deleting it for good found it, so it stays. Every
  // copy on screen shows it where it is now: the next Delete goes by that.
  const stays = (email: Email, { mailboxIds }: MessageMovedError) => {
    showFolders(email, mailboxIds);
    toast.info(t('pwaWindows.message_moved'));
  };

  // `forGood`: destroyed wherever it is (Shift+Delete), asked first like every destroy.
  const handleDelete = async (emailToDelete: Email | null = selectedEmail, forGood = false, from: AskedFrom = {}) => {
    if (!client || !emailToDelete) return;
    const confirm = confirmAt(ask.confirm, from.at ?? placeOf(emailToDelete));
    const asked = askedMessages(emailStore.getState, [emailToDelete]);
    // The folder it is deleted from, as the question says it: none for a message that isn't of the one shown.
    const view: LeaveView = isOfOpenFolder(emailStore.getState(), emailToDelete)
      ? currentLeaveView(emailStore.getState) : { selectedMailbox: null, unifiedRole: null };

    // The trash destination and current-folder check come from the email's own
    // login and account, as the delete itself is routed: its source in a list
    // that mixes accounts, else the folder being browsed. Never the list cached
    // under the bare account id, which can be another server's account. (#281)
    try {
      resolveEmailActionContext(emailStore.getState, emailToDelete, client);
    } catch (error) {
      toast.error(t('notifications.error_deleting'), error instanceof Error ? error.message : undefined);
      return;
    }

    // Taken now: asked about deleting it for good, that is where it is looked up and destroyed,
    // whatever login or folder is open by then.
    const { clientAccountId, accountId } = emailWriteSource(emailStore.getState, emailToDelete, client);

    // Destroyed when the message is itself in Trash (or Junk, as the user
    // chose), or with the "Delete permanently" setting: never because the
    // list it was opened from is Trash (a search there lists other folders'
    // mail). So ask first, as the batch delete does; a move to Trash gets
    // Undo instead.
    const permanent = forGood || deleteDestroys(emailStore.getState, emailToDelete, client);
    // In the Trash or Junk on screen and another folder too: it leaves that
    // folder (folderToLeaveOnDelete), said so in the question and the toast.
    const leaving = permanent ? undefined : folderToLeaveOnDelete(emailStore.getState, emailToDelete, client, view);
    if ((permanent || leaving) && !isFullCatalogReady()) {
      const isSameList = captureListPlace(emailStore.getState);
      await waitForFullCatalog();
      // Another folder is open: nothing was asked yet, and the row to ask in is gone.
      if (!isSameList()) return;
    }
    const leftFolder = leaving ? shownMailboxName(leaving, t) : undefined;

    if (permanent) {
      const confirmed = await confirm({
        title: t('remove_questions.delete_forever_title'),
        message: t('remove_questions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: "destructive",
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirm, tRemove, leftFolder ? tRemove('leave_line', { count: 1, folder: leftFolder }) : undefined, leftFolder))) {
      return;
    }

    // Asked about deleting it for good, the store finds out where it is. It is destroyed there or
    // stays, and only leaves the screen once it goes.
    const askedForGood = permanent && !forGood;
    const now = asked();
    if (!now && !askedForGood) return sayGone();
    const current = now?.[0] ?? emailToDelete;
    // By where it is now, as the store decides it.
    // Undo puts it back as it is now, not as it was before the question.
    const left = permanent ? undefined : folderToLeaveOnDelete(emailStore.getState, current, client, view);
    const restore = permanent ? null : restoreBatchesFor(emailStore.getState, [current], client);
    const reopen = reopenAfterUndo(emailToDelete);
    const leave = () => { from.leave?.(); leaveIfOpen(emailToDelete); };
    if (!askedForGood) leave();

    // The store's delete reads the "Delete action" setting: move to the
    // email's own account's trash (marking it read when asked), or destroy
    // it. In Trash it always destroys. (#281 for the account routing)
    try {
      // false: a plugin stopped it and said why, so no "deleted" here.
      const [key, held] = messageRef(emailStore.getState, current);
      const where: [source?: EmailActionSource, view?: LeaveView, askedForGood?: { leave: () => void }] = askedForGood
        ? [clientAccountId ? { clientAccountId, accountId, email: emailToDelete } : held, view, { leave }]
        : held || view.selectedMailbox === null ? [held, view] : [];
      if (await deleteEmail(client, emailToDelete.id, forGood ? 'anywhere' : permanent, key, ...where)) {
        toastWithUndo(
          permanent ? t('notifications.email_deleted')
            : left ? t('notifications.left_folder', { count: 1, folder: shownMailboxName(left, t) })
              : t('mail_list_extra.moved_to_trash'),
          undoMoveAction(emailStore.getState, client, restore, undo, undefined, reopen),
        );
      }
    } catch (error) {
      if (error instanceof MessageMovedError) return stays(emailToDelete, error);
      console.error("Failed to delete email:", error);
      toast.error(
        t('notifications.error_deleting'),
        error instanceof TrashMailboxNotFoundError ? t('notifications.trash_not_found') : error instanceof Error ? error.message : undefined,
      );
    }
  };

  // A conversation's messages go to the batch actions by their keys, never
  // as the selection: borrowing it ticked the row, swapped the reader for the
  // selection pane while the question was open, and dropped ticks made
  // during the request. Other ticked rows stay ticked.
  const keysOf = (members: Email[]) => new Set(members.map(emailKeyFor));

  // "Delete conversation" in the reader (#1885): what ticking the
  // conversation's row in the list and Delete do, for the messages of it the
  // list holds (`members`), with the batch delete's question and Undo. Once
  // the user said yes, `leave` moves on as after Delete.
  const handleDeleteConversation = async (members: Email[], leave: () => void, reopen?: () => void, opts: { oneConversation?: boolean; sentCopies?: number; forGood?: boolean; at?: string } = {}) => {
    if (!client || members.length < 2) return;
    await deleteSelectedRows({ beforeDelete: leave, reopen, oneConversation: opts.oneConversation, sentCopies: opts.sentCopies, keys: keysOf(members), forGood: opts.forGood, at: opts.at ?? openReaderPlace() ?? listRowPlace(members[0]) });
  };

  // Delete in one conversation message's menu (#2124): that message alone,
  // in the login and account the conversation is read from (older messages
  // are often not in the list), with Delete's question and Undo. Once the
  // user said yes, `leave` takes it off screen (the delete waits for it);
  // `restore` puts it back when the delete didn't happen or Undo brought it
  // back.
  const handleDeleteConversationMessage = async (
    target: Email, source: EmailBlobContext, { leave, restore }: { leave: () => unknown; restore: () => void },
  ): Promise<void> => {
    if (!client || !source.client || !source.clientAccountId) return;
    const confirm = confirmAt(ask.confirm, openReaderPlace() ?? listRowPlace(target));
    const actionSource = { clientAccountId: source.clientAccountId, accountId: source.accountId, email: target };
    const asked = askedMessages(emailStore.getState, [target]);
    const beforeRow = asked()?.[0];
    let folders: Mailbox[];
    let context: ReturnType<typeof resolveSourceActionContext>;
    try {
      context = resolveSourceActionContext(emailStore.getState, actionSource, target.id);
      folders = await sourceActionFolders(context);
    } catch (error) {
      toast.error(t('notifications.error_deleting'), error instanceof Error ? error.message : undefined);
      return;
    }
    // The folder it is deleted from: the one browsed when it is there, else
    // its own. In Trash, and wherever deleting destroys mail, ask first.
    const current = folders.find((m) => m.id === selectedMailbox && inAccountFolder(target, m))
      ?? folders.find((m) => inAccountFolder(target, m));
    // A destroy only when the message is in nothing but its Trash (or Junk):
    // a copy in another folder is taken out of the folder on screen instead.
    const destroying = bulkDeleteIsPermanent(current);
    const permanent = destroying && deleteDestroysIn(target, folders);
    // The folder it leaves instead, as the store decides it (folderToLeave).
    const view = currentLeaveView(emailStore.getState);
    const leaving = permanent ? undefined : leftFolder(target, folders, view, () => false);
    if ((permanent || leaving) && !isFullCatalogReady()) await waitForFullCatalog();
    const leftFolderName = leaving ? shownMailboxName(leaving, t) : undefined;
    if (permanent) {
      const confirmed = await confirm({
        title: t('remove_questions.delete_forever_title'),
        message: t('remove_questions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: "destructive",
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirm, tRemove, leftFolderName ? tRemove('leave_line', { count: 1, folder: leftFolderName }) : undefined, leftFolderName))) {
      return;
    }
    const now = asked();
    if (!now && !permanent) return sayGone();
    // Use the conversation's own copy when the list row hasn't changed since asking
    // (the conversation fetch may already carry fresher folders than an older list row);
    // take the updated store row when it moved while the question was open.
    // Asked about deleting it for good, that is about the copy asked about: the store finds out whether it is still there.
    const currentEmail = permanent || !now || now[0] === beforeRow ? target : now[0];
    // By where it is now, as the store decides it.
    const left = permanent ? undefined : leftFolder(currentEmail, folders, view, () => false);
    const restorePoints = permanent ? null : restoreBatchesFor(emailStore.getState, [currentEmail], client, { client: context.client, accountId: context.accountId });
    let hasLeft = false;
    const go = async () => { hasLeft = true; await leave(); };
    if (!permanent) await go();
    try {
      // false: a plugin stopped it and said why.
      if (await deleteEmail(client, target.id, permanent, emailKeyFor(currentEmail), { ...actionSource, email: currentEmail }, view, permanent ? { leave: go } : undefined)) {
        toastWithUndo(
          permanent ? t('notifications.email_deleted')
            : left ? t('notifications.left_folder', { count: 1, folder: shownMailboxName(left, t) })
              : t('mail_list_extra.moved_to_trash'),
          undoMoveAction(emailStore.getState, client, restorePoints, undo, undefined, restore),
        );
        return;
      }
      if (hasLeft) restore();
    } catch (error) {
      if (error instanceof MessageMovedError) return stays(target, error);
      console.error("Failed to delete email:", error);
      if (hasLeft) restore();
      toast.error(
        t('notifications.error_deleting'),
        error instanceof TrashMailboxNotFoundError ? t('notifications.trash_not_found') : error instanceof Error ? error.message : undefined,
      );
    }
  };

  // "Move conversation to…" in the reader: the Move dialog, then what ticking
  // the conversation's row in the list and Move do, for the messages of it
  // the list holds (`members`), with the batch move's toast and Undo. Once a
  // folder is picked, `leave` moves on as after Move.
  const chooseMoveFolder = useChooseMoveFolder();
  const moveConversationTo = async (members: Email[], mailboxId: string, leave: () => void, reopen?: () => void) => {
    if (!client) return;
    const rows = selectionRowCount(members, members.length, disableThreading);
    const restore = restoreBatchesFor(emailStore.getState, members, client);
    const receipts: CrossAccountMoveReceipt[] = [];
    // The folder is one of the conversation's own login (moveFoldersFor).
    const offered = moveFoldersFor(emailStore.getState, members);
    const destination = offered.mailboxes.find((m) => m.id === mailboxId);
    leave();
    let moved = false;
    await runBatchEmailAction(emailStore.getState, emailStore.setState, async () => (moved = await emailStore.getState().batchMoveToMailbox(client, mailboxId, undefined, receipts, keysOf(members))), {
      success: batchToastTitle(t, 'move', rows, disableThreading, destination ? getMailboxPath(destination, offered.mailboxes) : undefined),
      error: t('notifications.move_failed'),
      undo: undoMoveAction(emailStore.getState, client, restore, undo, receipts, reopen),
    });
    if (!moved) return;
    // The batch move leaves the open message selected. With no conversation
    // left to go on to, `leave` opens nothing, and the moved conversation
    // stayed in the reader beside an empty list: close it, as moving a
    // single message does.
    const open = emailStore.getState().selectedEmail;
    if (open && messagesMatcher(members)(open)) backToList();
  };
  const handleMoveConversation = chooseMoveFolder
    ? (members: Email[], leave: () => void, reopen?: () => void) => {
        if (!client || members.length < 2) return;
        chooseMoveFolder({ emails: members, onMove: (mailboxId) => void moveConversationTo(members, mailboxId, leave, reopen) });
      }
    : undefined;

  const handleArchive = async (emailToArchive: Email | null = selectedEmail, from: AskedFrom = {}) => {
    if (!client || !emailToArchive) return;
    // In Archive, E and Archive's place in the menus bring it back to the
    // Inbox instead (mail-p3-4). The folder on screen is one of the browsed
    // login's folders (viewMailboxes): the same id names another folder in
    // the active login's list.
    const archiveInbox = isUnifiedView || !isOfOpenFolder(emailStore.getState(), emailToArchive) ? undefined : archiveInboxTarget(viewMailboxes, selectedMailbox);
    if (archiveInbox) {
      from.leave?.();
      await handleMoveToMailbox(emailToArchive.id, archiveInbox.id, actionKeyFor(emailToArchive), emailToArchive);
      return;
    }
    if (!isArchiveActionEnabled()) return;
    const asked = askedMessages(emailStore.getState, [emailToArchive]);
    if (!(await confirmMailRemoval('archive', 1, confirmAt(ask.confirm, from.at ?? placeOf(emailToArchive)), tRemove))) return;
    if (!asked()) return sayGone();
    from.leave?.();

    // In a list that mixes accounts (the unified views, a tag view) the archive
    // folder (and any year/month subfolders we create) must live in the email's
    // own account, reached through the login it is reachable via
    // (`sourceClientAccountId`) and routed to its owning JMAP account
    // (`sourceAccountId`), with that source's own folder list. For personal
    // sources these resolve to the account itself, so behavior is unchanged. (#281)
    // A message that is not of the folder shown goes the same way.
    const elsewhere = sourceElsewhere(emailStore.getState(), emailToArchive);
    const archiveClientId = elsewhere?.login ?? (emailToArchive.sourceAccountId ? emailToArchive.sourceClientAccountId : undefined);
    const archiveAccountId = elsewhere?.account ?? (archiveClientId ? emailToArchive.sourceAccountId : undefined);
    // An unstamped row of another login's folder (browsed in the Pro sidebar)
    // is that login's message, and the move goes through that login (see
    // resolveEmailActionContext): its Archive is found, or made, in that
    // login's folders and through its client. Folder ids repeat across
    // logins, so the active login's Archive id names another folder there.
    const viewLogin = archiveClientId ? null : emailStore.getState().viewingAccountId;
    const otherLogin = viewLogin && viewLogin !== useAuthStore.getState().activeAccountId ? viewLogin : null;
    const archiveClient = archiveClientId
      ? useAuthStore.getState().getClientForAccount(archiveClientId)
      : clientForLogin(otherLogin, client);
    if (!archiveClient) {
      toast.error(t('notifications.error_archiving'), t('notifications.not_connected'));
      return;
    }
    // Read fresh mailboxes from the store – batch archive calls this in a loop,
    // and each iteration needs to see folders created by prior iterations.
    const readMailboxes = () => archiveAccountId || otherLogin
      ? resolveEmailActionContext(emailStore.getState, emailToArchive, client).mailboxes
      : emailStore.getState().mailboxes;
    const refreshMailboxes = () =>
      archiveAccountId
        ? emailStore.getState().fetchAccountMailboxes(archiveClient, archiveAccountId, archiveClientId)
        : otherLogin
          ? emailStore.getState().fetchAccountMailboxes(archiveClient, otherLogin)
          : fetchMailboxes(client);

    // The folders of a message's own account need not be loaded yet. Without them its
    // Archive looks missing and would be made a second time.
    if (archiveAccountId && readMailboxes().length === 0) await refreshMailboxes();
    const currentMailboxes = readMailboxes();
    if (archiveAccountId && currentMailboxes.length === 0) {
      toast.error(t('notifications.error_archiving'));
      return;
    }

    const { archiveMode } = useSettingsStore.getState();

    try {
      // Scope like batchArchive: the owning account in unified view, otherwise
      // the selected shared folder's owner, otherwise the user's own archive
      // (#889); created on first use when the account has none (#578).
      const archiveMailbox = await ensureArchiveMailbox({
        client: archiveClient,
        mailboxes: currentMailboxes,
        selectedMailboxId: selectedMailbox,
        accountId: archiveAccountId,
        refresh: async () => {
          await refreshMailboxes();
          return readMailboxes();
        },
      });
      if (!archiveMailbox) return; // a plugin refused the Archive folder

      let destination: Mailbox;
      if (archiveMode === 'single') {
        destination = archiveMailbox;
      } else {
        const emailDate = new Date(emailToArchive.receivedAt);
        const year = emailDate.getFullYear().toString();
        const month = (emailDate.getMonth() + 1).toString().padStart(2, '0');
        const archiveId = archiveMailbox.originalId || archiveMailbox.id;
        // By the server's ids: the list names a shared account's folders and
        // their parents `account:id`, so a group's year folder was never
        // found again. The folders go in the Archive's own account, and only
        // that account's are looked at: the own folders have server ids too.
        const parentOf = (m: Mailbox) => (m.parentId && m.accountId && m.parentId.startsWith(`${m.accountId}:`)
          ? m.parentId.slice(m.accountId.length + 1)
          : m.parentId);
        const folderAccountId = archiveMailbox.accountId ?? archiveAccountId;
        const isFolder = (m: Mailbox, name: string, parentId: string) =>
          m.name === name && parentOf(m) === parentId && (!folderAccountId || m.accountId === folderAccountId);

        let yearMailbox = currentMailboxes.find(m => isFolder(m, year, archiveId)) ?? null;
        if (!yearMailbox) {
          yearMailbox = await createMailboxWithHooks(archiveClient, year, archiveId, folderAccountId);
          if (!yearMailbox) return; // a plugin refused the folder
          await refreshMailboxes();
          // As the login lists it: a shared account's folder has another id there than in the server's answer.
          yearMailbox = readMailboxes().find(m => isFolder(m, year, archiveId)) ?? yearMailbox;
        }

        if (archiveMode === 'year') {
          destination = yearMailbox;
        } else {
          const yearId = yearMailbox.originalId || yearMailbox.id;
          const afterYear = readMailboxes();
          let monthMailbox = afterYear.find(m => isFolder(m, month, yearId)) ?? null;
          if (!monthMailbox) {
            monthMailbox = await createMailboxWithHooks(archiveClient, month, yearId, folderAccountId);
            if (!monthMailbox) return; // a plugin refused the folder
            await refreshMailboxes();
            monthMailbox = readMailboxes().find(m => isFolder(m, month, yearId)) ?? monthMailbox;
          }
          destination = monthMailbox;
        }
      }

      let restore: EmailRestoreBatch[] | null = null;
      const reopen = reopenAfterUndo(emailToArchive);
      leaveIfOpen(emailToArchive);
      const [key, held] = messageRef(emailStore.getState, emailToArchive);
      const archived = await moveThreadToMailbox(client, emailToArchive.id, destination.id, key, (batches) => { restore = batches; }, ...(held ? [held] : []));
      if (!archived) return;

      if (conversationThread && conversationThread.threadKey === threadKeyFor(emailToArchive)) closePhoneConversation();

      toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(emailStore.getState, client, restore, undo, undefined, reopen));
      void refreshMailboxes();
    } catch (error) {
      console.error("Failed to archive email:", error);
      if (error instanceof ArchiveMailboxNotFoundError) {
        toast.error(t('email_viewer.archive_mailbox_not_found'));
        return;
      }
      toast.error(t('notifications.error_archiving'), error instanceof Error ? error.message : undefined);
    }
  };

  // "Remove from this folder" for the open message (#615): only when it is
  // in the folder the list shows and in another one too.
  const removeFromFolder = useRemoveFromFolder();
  const folderToLeave = useEmailStore(removalFolder);
  const openEmailCanLeaveFolder = !!selectedEmail && !!folderToLeave && canRemoveFromFolder(selectedEmail, folderToLeave)
    && isInAccountOf(emailStore.getState(), selectedEmail, folderToLeave);

  // `picked`: the message as the caller holds it, for one the list doesn't hold (any more).
  const handleMoveToMailbox = async (
    emailId: string, mailboxId: string, emailKey?: string, picked?: Email, onUndone?: () => void,
  ): Promise<boolean> => {
    if (!client) return false;
    // Undo: back to its folders; a move to another account moves back the
    // same way (the receipts).
    const [key, refHeld] = picked ? messageRef(emailStore.getState, picked) : [emailKey];
    const email = refHeld?.email ?? listedOrOpen(emailStore.getState(), singleEmailMatcher(emailId, key)) ?? picked;
    // The folder is one of the message's own login (moveFoldersFor), the
    // list the move looks it up in: the toast names the folder it went to.
    const offered = moveFoldersFor(emailStore.getState, email ? [email] : []);
    if (offered.unavailable) {
      toast.error(t('notifications.move_failed'), moveUnavailableHint(offered.unavailable));
      return false;
    }
    const destinationList = offered.mailboxes;
    const destination = destinationList.find(m => m.id === mailboxId);
    const restore = email ? restoreBatchesFor(emailStore.getState, [email], client) : null;
    const write = email ? emailWriteSource(emailStore.getState, email, client) : null;
    const receipts: CrossAccountMoveReceipt[] = [];
    if (email) leaveIfOpen(email);
    // Not open any more by now, perhaps. An unlisted message (such as an older
    // message of a conversation) carries its login and account explicitly.
    let source = email ? messageRef(emailStore.getState, email)[1] : undefined;
    if (!source && email && !listedOrOpen(emailStore.getState(), singleEmailMatcher(emailId, key)) && write?.clientAccountId) {
      source = { clientAccountId: write.clientAccountId, accountId: write.accountId, email };
    }
    try {
      if (!(await moveToMailboxCrossAware(client, emailId, mailboxId, key, receipts, ...(source ? [source] : [])))) return false;
      // One line: "Moved to Family", not "Email moved. Moved to Family." (mail-18)
      toastWithUndo(
        destination
          ? t('mail_list_extra.moved_to', { mailbox: getMailboxPath(destination, destinationList) })
          : t('notifications.email_moved'),
        undoMoveAction(emailStore.getState, client, restore, undo, receipts, onUndone),
      );
      return true;
    } catch (error) {
      console.error("Failed to move email:", error);
      const reason = error instanceof Error && error.name === 'MoveFolderUnavailableError'
        ? moveUnavailableHint((error as MoveFolderUnavailableError).reason)
        : undefined;
      toast.error(t('notifications.move_failed'), reason ?? t('notifications.move_error'));
      return false;
    }
  };

  // Conversation rows act by the rule in lib/conversation-row.ts
  // (rowMessages): the messages the row holds, never a draft from outside
  // Drafts, and Archive and Spam leave Sent copies in Sent.
  const rowWhere = () => listRowWhere(emailStore.getState, client);
  /** What a row's action takes: the newest message alone for a row of one, else rowMessages. */
  const rowTargets = (email: Email, conversation: Email[] | undefined, action: RowAction): Email[] =>
    disableThreading || !conversation || conversation.length < 2 ? [email] : rowMessages(conversation, action, rowWhere());

  // A conversation the open message is part of leaves the reader as the
  // open message's own removal does.
  // Undo's reopening is set up once the action goes ahead (`leave`), not
  // before a question the user may answer No to.
  const leavingConversation = (members: Email[]) => {
    const open = emailStore.getState().selectedEmail;
    const openMember = open ? members.find((member) => messageMatcher(member)(open)) : undefined;
    if (!openMember) return { leave: () => {}, reopen: undefined };
    let reopenOpen: (() => void) | undefined;
    return {
      leave: () => {
        reopenOpen = reopenAfterUndo(openMember);
        leaveIfOpen(openMember);
      },
      reopen: () => reopenOpen?.(),
    };
  };
  // A row the rule leaves nothing of (drafts outside Drafts; for Archive
  // also the user's Sent copies): nothing is done, and it says why.
  const onlyDrafts = (conversation: Email[] | undefined) => {
    const where = rowWhere();
    const count = conversation?.length ?? 1;
    const drafts = (conversation ?? []).every((e) => e.keywords?.$draft === true || where.inDrafts(e));
    toast.info(drafts ? t('notifications.row_only_drafts', { count }) : t('notifications.archive_own_copies', { count }));
  };
  const handleDeleteRow = async (email: Email, conversation?: Email[], forGood = false) => {
    const members = rowTargets(email, conversation, 'delete');
    if (members.length === 0) return onlyDrafts(conversation);
    const at = listRowPlace(email);
    if (members.length < 2) return handleDelete(members[0], forGood, { at });
    const { leave, reopen } = leavingConversation(members);
    await handleDeleteConversation(members, leave, reopen, { oneConversation: true, sentCopies: sentCopiesOutsideFolder(members, rowWhere()), forGood, at });
  };
  const handleMoveRow = async (emailId: string, mailboxId: string, emailKey?: string, conversation?: Email[]) => {
    const newest = conversation?.find(singleEmailMatcher(emailId, emailKey));
    const members = newest ? rowTargets(newest, conversation, 'move') : [];
    if (!newest || members.length < 2) {
      if (newest && members.length === 0) return onlyDrafts(conversation);
      const only = members[0];
      await (only ? handleMoveToMailbox(only.id, mailboxId, actionKeyFor(only), only) : handleMoveToMailbox(emailId, mailboxId, emailKey));
      return;
    }
    const { leave, reopen } = leavingConversation(members);
    await moveConversationTo(members, mailboxId, leave, reopen);
  };
  const handleArchiveRow = async (email: Email, conversation?: Email[]) => {
    const members = rowTargets(email, conversation, 'archive');
    if (members.length === 0) return onlyDrafts(conversation);
    const at = listRowPlace(email);
    if (members.length < 2) return handleArchive(members[0], { at });
    if (!client) return;
    // In Archive, Archive's place brings the conversation back to the Inbox,
    // as it does for one message (mail-p3-4).
    const archiveInbox = isUnifiedView || !members.every((member) => isOfOpenFolder(emailStore.getState(), member))
      ? undefined : archiveInboxTarget(viewMailboxes, selectedMailbox);
    const { leave, reopen } = leavingConversation(members);
    if (archiveInbox) {
      await moveConversationTo(members, archiveInbox.id, leave, reopen);
      return;
    }
    if (!isArchiveActionEnabled()) return;
    const asked = askedMessages(emailStore.getState, members);
    if (!(await confirmConversationRemoval('archive', confirmAt(ask.confirm, at), tRemove))) return;
    const now = asked();
    if (!now) return sayGone();
    const restore = restoreBatchesFor(emailStore.getState, now, client);
    leave();
    await runBatchEmailAction(emailStore.getState, emailStore.setState, () => emailStore.getState().batchArchive(client, undefined, keysOf(now)), {
      success: batchToastTitle(t, 'archive', 1, disableThreading),
      undo: undoMoveAction(emailStore.getState, client, restore, undo, undefined, reopen),
      error: t('notifications.error_archiving'),
      describeError: (error) => error instanceof ArchiveMailboxNotFoundError
        ? t('email_viewer.archive_mailbox_not_found')
        : undefined,
    });
  };
  const runSpamRow = async (members: Email[], spam: boolean) => {
    if (!client) return;
    const restore = restoreBatchesFor(emailStore.getState, members, client, undefined, { spam: true });
    const { leave, reopen } = leavingConversation(members);
    leave();
    const ids = members.map((member) => member.id);
    const keys = keysOf(members);
    try {
      const store = emailStore.getState();
      const done = spam ? await store.batchMarkAsSpam(client, ids, keys) : await store.batchUndoSpam(client, ids, keys);
      if (!done) return;
      toastWithUndo(
        spam
          ? t('email_viewer.spam.toast_batch', { count: ids.length })
          : t('email_viewer.spam.toast_not_spam_batch', { count: ids.length }),
        undoMoveAction(emailStore.getState, client, restore, undo, undefined, reopen),
      );
    } catch (error) {
      console.error("Failed to toggle spam:", error);
      toast.error(t(spam ? 'email_viewer.spam.error' : 'email_viewer.spam.error_not_spam'));
    }
  };
  const handleSpamRow = async (email: Email, conversation?: Email[]) => {
    const where = rowWhere();
    const members = rowTargets(email, conversation, 'spam')
      .filter((member) => where.folderRole === 'sent' || !(where.inSent(member) || where.inDrafts(member)));
    // Only the user's own copies: nothing to report, and reporting them
    // would teach the filter their own mail. Say so rather than do nothing.
    if (members.length === 0) {
      toast.info(t('notifications.spam_own_copies', { count: conversation?.length ?? 1 }));
      return;
    }
    if (members.length < 2) return handleMarkAsSpam(members[0]);
    await runSpamRow(members, true);
  };
  const handleUndoSpamRow = async (email: Email, conversation?: Email[]) => {
    const members = rowTargets(email, conversation, 'notSpam');
    if (members.length < 2) return members[0] ? handleUndoSpam(members[0]) : undefined;
    await runSpamRow(members, false);
  };
  // Pin on a conversation row: the row shows pinned while any of its
  // messages is, so the pin comes off every pinned one; otherwise the newest
  // is pinned, which pins the row.
  const handleTogglePinnedRow = async (email: Email, conversation?: Email[]) => {
    const members = rowTargets(email, conversation, 'pin');
    const pinned = members.filter((member) => member.keywords?.['$pinned'] === true);
    if (!client || pinned.length < 2) {
      const target = pinned[0] ?? members[0];
      return target ? handleTogglePinned(target) : undefined;
    }
    try {
      for (const member of pinned) {
        await patchEmailKeywords(client, member.id, { $pinned: false }, ...messageRef(emailStore.getState, member));
      }
      if (!isUnifiedView && !emailStore.getState().selectedKeyword) void refreshCurrentMailbox(client);
    } catch (error) {
      console.error("Failed to toggle pin:", error);
      toast.error(t('notifications.error_updating'));
    }
  };
  // Read, star and tags on a row (its buttons, a swipe, its menu, the cursor keys).
  const markReadRow = async (target: Email | Email[], read: boolean): Promise<void> => {
    if (!Array.isArray(target)) return markReadWithUndo(target, read);
    const members = rowTargets(target[0], target, 'read');
    if (members.length > 0) await markReadWithUndo(members, read);
  };
  const toggleStarRow = async (email: Email, conversation?: Email[]): Promise<void> => {
    const members = rowTargets(email, conversation, 'star');
    if (members.length > 0) await toggleStarWithUndo(members[0], members);
  };
  const setTagRow = async (emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[]) => {
    const newest = conversation?.find(singleEmailMatcher(emailId, emailKey));
    if (!newest) { await handleSetTag(emailId, tagId, emailKey, conversation); return; }
    const members = rowTargets(newest, conversation, 'tag');
    if (members.length === 0) return;
    await handleSetTag(members[0].id, tagId, actionKeyFor(members[0]), members, members[0]);
  };

  const handleToggleStar = async () => {
    if (!client || !selectedEmail) return;

    try {
      await toggleStarWithUndo(selectedEmail);
    } catch (error) {
      console.error("Failed to toggle star:", error);
      toast.error(t('notifications.error_updating'));
    }
  };

  const handleMarkAsSpam = async (emailToMark: Email | null = selectedEmail) => {
    if (!client || !emailToMark) return;

    // Undo puts it back in its own folders, read state included, as every
    // other Undo does.
    const restore = restoreBatchesFor(emailStore.getState, [emailToMark], client, undefined, { spam: true });
    leaveIfOpen(emailToMark);
    try {
      const [key, held] = messageRef(emailStore.getState, emailToMark);
      if (!(await markAsSpam(client, emailToMark.id, key, ...(held ? [{ held }] : [])))) return;
      toastWithUndo(t('email_viewer.spam.toast_success'), undoMoveAction(emailStore.getState, client, restore, undo));
    } catch (_error) {
      console.error("Failed to mark as spam:", _error);
      toast.error(t('email_viewer.spam.error'));
    }
  };

  const handleUndoSpam = async (emailToRestore: Email | null = selectedEmail) => {
    if (!client || !emailToRestore) return;

    const restore = restoreBatchesFor(emailStore.getState, [emailToRestore], client, undefined, { spam: true });
    leaveIfOpen(emailToRestore);
    try {
      const [key, held] = messageRef(emailStore.getState, emailToRestore);
      if (!(await undoSpam(client, emailToRestore.id, key, ...(held ? [{ held }] : [])))) return;
      toastWithUndo(t('email_viewer.spam.toast_not_spam_success'), undoMoveAction(emailStore.getState, client, restore, undo));
    } catch (_error) {
      console.error("Failed to restore email:", _error);
      toast.error(t('email_viewer.spam.error_not_spam'));
    }
  };

  const handleTogglePinned = async (emailToPin: Email) => {
    if (!client) return;

    try {
      const email = emails.find(singleEmailMatcher(emailToPin.id, actionKeyFor(emailToPin))) ?? emailToPin;
      const isPinned = email.keywords?.['$pinned'] === true;

      // Same routing as tags: the write goes to the email's own account, and
      // the local patch flips the icon immediately. Then refetch the first page
      // so the mail floats/sinks per the server's pinned-first sort. Skip the
      // refetch where that sort does not apply (unified views) or where it
      // would replace a tag-filtered list (refreshCurrentMailbox fetches by
      // folder only). (#281)
      // Only $pinned changes; the row's other keywords may be stale.
      await patchEmailKeywords(client, email.id, { $pinned: !isPinned }, ...messageRef(emailStore.getState, email));
      if (!isUnifiedView && !emailStore.getState().selectedKeyword) {
        void refreshCurrentMailbox(client);
      }
    } catch (error) {
      console.error("Failed to toggle pin:", error);
      toast.error(t('notifications.error_updating'));
    }
  };

  // `conversation`: every message of a collapsed conversation row, which the
  // change covers. The row shows a tag while any of them has it, so taking it
  // off takes it off all of them, and putting it on puts it on all. (#460)
  // `picked` as for handleMoveToMailbox.
  const handleSetTag = async (
    emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[], picked?: Email, onUndone?: () => void,
  ): Promise<boolean> => {
    if (!client) return false;

    if (conversation && conversation.length > 1) {
      try {
        const current = getThreadTagIds(conversation);
        const add = tagId !== null && !current.includes(tagId);
        const tagIds = tagId === null ? current : [tagId];
        return await setConversationTagsWithUndo(emailStore.getState, client, conversation, tagIds, add, {
          describe: () => t(add ? 'notifications.email_tagged' : 'notifications.tag_removed'),
          labels: undo,
        });
      } catch (error) {
        console.error("Failed to set tag:", error);
        toast.error(t('notifications.tag_failed'));
        return false;
      }
    }

    try {
      // Remove any existing tag keywords. By the row's key when given: the bare
      // id can also be another account's message in a merged view.
      // The open message need not be listed: one older than the loaded page,
      // opened by its address, has no row. (#2092)
      const isTarget = singleEmailMatcher(emailId, emailKey);
      const listed = listedOrOpen(emailStore.getState(), isTarget);
      const email = listed ?? picked;
      if (!email) {
        toast.error(t('notifications.tag_failed'));
        return false;
      }

      // Only the tag keywords change: writing the whole set from this row
      // would undo keywords another client set since ($seen, $answered).
      const changes = tagChanges(email.keywords ?? {}, tagId);

      // Routes the write to the email's own account, then patches the email in
      // place so the list keeps its scroll/pagination state instead of being
      // reset to the first page by a full refetch. Resolving the account at the
      // call site covered only the unified view, so a tag set on a directly
      // selected shared folder was written to the reaching account and silently
      // dropped by the server. (#281)
      const names = Object.keys(changes);
      const points = keywordRestorePoints(emailStore.getState, [email], names);
      const [key, refHeld] = messageRef(emailStore.getState, email);
      let source = refHeld;
      if (!source && !listed) {
        const write = emailWriteSource(emailStore.getState, email, client);
        if (write.clientAccountId) source = { clientAccountId: write.clientAccountId, accountId: write.accountId, email };
      }
      const changed = await patchEmailKeywords(client, emailId, changes, key, ...(source ? [source] : []));
      if (changed && names.length > 0) {
        // Ctrl+Z puts the tags back as they were.
        const added = Object.values(changes).some(Boolean);
        recordQuietUndo(t(added ? 'notifications.email_tagged' : 'notifications.tag_removed'), undoKeywordAction(emailStore.getState, client, points, undo, onUndone));
      }

      // Refresh tag counts
      fetchTagCounts(client);
      return changed && names.length > 0;
    } catch (error) {
      // The message keeps its old tags. Stalwart 1.0 refuses keywords over
      // 128 bytes and more than 100 on one message.
      console.error("Failed to set tag:", error);
      toast.error(t('notifications.tag_failed'));
      return false;
    }
  };

  return {
    toastUpdateFailure, markReadWithUndo, toggleStarWithUndo, deleteSelectedRows, returnsToList, leaveIfOpen,
    reopenAfterUndo, reopenEmailRef, handleDelete, handleDeleteConversation, handleDeleteConversationMessage, handleMoveConversation,
    handleDeleteRow, handleMoveRow, handleArchiveRow, handleSpamRow, handleUndoSpamRow, handleTogglePinnedRow, handleArchive,
    markReadRow, toggleStarRow, setTagRow,
    removeFromFolder, openEmailCanLeaveFolder, handleMoveToMailbox, handleToggleStar, handleMarkAsSpam, handleUndoSpam,
    handleTogglePinned, handleSetTag,
  };
}
