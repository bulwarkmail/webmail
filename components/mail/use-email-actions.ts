"use client";

import { useShallow } from "zustand/react/shallow";
import { useRef } from "react";
import { useTranslations } from "next-intl";
import type { Email, Mailbox, ThreadGroup, UnifiedMailboxRole } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { ConfirmFn } from "@/lib/mail-removal-confirm";
import { confirmConversationRemoval, confirmMailRemoval } from "@/lib/mail-removal-confirm";
import { confirmBatchDelete } from "@/lib/batch-delete-confirm";
import { isArchiveActionEnabled } from "@/lib/archive-gate";
import { archiveInboxTarget } from "@/lib/archive-inbox";
import { createMailboxWithHooks } from "@/lib/plugin-mail-hooks";
import { keywordRestorePoints, recordQuietUndo, runBatchEmailAction, setConversationTagsWithUndo, toastWithUndo, undoKeywordAction, undoLabels, undoMoveAction } from "@/lib/email-action-toast";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { listBesideReader, returnToListAfterAction } from "@/lib/return-to-list";
import { stepListEmail } from "@/lib/list-step";
import { KEYWORD_PREFIX, KEYWORD_PREFIX_LEGACY, emailKeyFor, getThreadTagIds, starToggleTargets, threadKeyFor } from "@/lib/thread-utils";
import { getMailboxPath } from "@/lib/mailbox-tree";
import { debug } from "@/lib/debug";
import { clientForLogin } from "@/lib/login-client";
import { useRemoveFromFolder } from "@/hooks/use-remove-from-folder";
import { useChooseMoveFolder } from "@/components/email/move-to-dialog";
import type { InterfaceLayout, MailLayout } from "@/stores/settings-state";
import { useAuthStore } from "@/stores/auth-store";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { inAccountFolder, resolveEmailActionContext, resolveSourceActionContext, sourceActionFolders, moveFoldersFor, type MoveFolderUnavailableError } from "@/stores/email/routing";
import { ArchiveMailboxNotFoundError, ensureArchiveMailbox } from "@/stores/email/archive";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { bulkDeleteIsPermanent, viewedFolder, TrashMailboxNotFoundError } from "@/stores/email/deletes";
import { removalFolder, canRemoveFromFolder } from "@/stores/email/moves";
import { restoreBatchesFor, restoreBatchesForSelection } from "@/stores/email/restore-points";
import type { CrossAccountMoveReceipt, EmailBlobContext, EmailRestoreBatch, MoveUnavailableReason } from "@/stores/email/types";
import { toast } from "@/stores/toast-store";

interface EmailActionsOptions {
  client: IJMAPClient | null;
  selectedEmail: Email | null;
  emails: Email[];
  mailboxes: Mailbox[];
  /** The folders of the login browsed (see viewMailboxes in the mail page). */
  viewMailboxes: Mailbox[];
  selectedMailbox: string;
  isUnifiedView: boolean;
  unifiedRole: UnifiedMailboxRole | null;
  disableThreading: boolean;
  isMobile: boolean;
  mvShell: boolean;
  /** Mountain View's list cursor is on a row that isn't open. */
  cursorOnly: boolean;
  /** The reading pane shows the open message's conversation. */
  paneConversationView: boolean;
  fullscreenReading: boolean;
  mailLayout: MailLayout;
  interfaceLayout: InterfaceLayout;
  conversationThread: ThreadGroup | null;
  closePhoneConversation: () => void;
  confirmDialog: ConfirmFn;
  moveUnavailableHint: (reason: MoveUnavailableReason | undefined) => string | undefined;
  /** Closes the open message and shows the list (the reader's Back). */
  backToList: () => void;
  openEmail: (email: Email) => Promise<unknown>;
}

/**
 * What can be done to a message from the reader, the list, the keys and the
 * palette: delete, archive, move, spam and not spam, star, pin, tag, mark read
 * or unread, each with Undo. Taking the open message out of its folder goes
 * back to the list or on to the next message, as "Return to the list" says.
 */
export function useEmailActions({
  client, selectedEmail, emails, mailboxes, viewMailboxes, selectedMailbox, isUnifiedView, unifiedRole,
  disableThreading, isMobile, mvShell, cursorOnly, paneConversationView, fullscreenReading, mailLayout,
  interfaceLayout, conversationThread, closePhoneConversation, confirmDialog, moveUnavailableHint,
  backToList, openEmail,
}: EmailActionsOptions) {
  const t = useTranslations();
  // The toasts' Undo after a delete to Trash, archive, move or spam report.
  const undo = undoLabels(useTranslations('notifications'));
  // "Confirm before deleting / archiving" (lib/mail-removal-confirm).
  const tRemove = useTranslations('email_list.confirm_remove');
  const {
    markAsRead, toggleStar, deleteEmail, batchDelete, moveThreadToMailbox, fetchMailboxes, moveToMailboxCrossAware,
    markAsSpam, undoSpam, patchEmailKeywords, refreshCurrentMailbox, fetchTagCounts,
  } = useEmailStore(useShallow((state) => ({
    markAsRead: state.markAsRead, toggleStar: state.toggleStar, deleteEmail: state.deleteEmail,
    batchDelete: state.batchDelete, moveThreadToMailbox: state.moveThreadToMailbox,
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
    const results = await Promise.all(sent.map((email) => markAsRead(client, email.id, read, emailKeyFor(email))));
    const done = sent.filter((_, i) => results[i]);
    if (done.length === 0) return;
    const points = keywordRestorePoints(done, ['$seen'], { $seen: read });
    recordQuietUndo(
      t(read ? 'notifications.email_marked_read' : 'notifications.email_marked_unread'),
      undoKeywordAction(client, points, undo),
    );
  };
  // A conversation row's star covers its whole conversation (#1985).
  const toggleStarWithUndo = async (email: Email, conversation?: Email[]): Promise<void> => {
    if (!client) return;
    const changing = starToggleTargets(email, conversation);
    const wasStarred = changing[0].keywords?.$flagged === true;
    const points = keywordRestorePoints(changing, ['$flagged']);
    const results = await Promise.all(changing.map((e) => toggleStar(client, e.id, emailKeyFor(e))));
    const done = points.filter((_, i) => results[i]);
    if (done.length === 0) return;
    recordQuietUndo(
      t(wasStarred ? 'notifications.email_unstarred' : 'notifications.email_starred'),
      undoKeywordAction(client, done, undo),
    );
  };

  // Delete on the ticked rows: the batch delete, asked first as the
  // settings say, with Undo. False when the user said no. `oneConversation`:
  // the rows are one conversation row's messages, asked about as that one
  // item (confirmConversationRemoval), never with the batch question.
  const deleteSelectedRows = async (opts: { beforeDelete?: () => void; reopen?: () => void; oneConversation?: boolean } = {}): Promise<boolean> => {
    if (!client) return false;
    const count = useEmailStore.getState().selectedEmailKeys.size;
    const currentMailbox = viewedFolder(mailboxes, { selectedMailbox, isUnifiedView, unifiedRole });
    const permanent = bulkDeleteIsPermanent(currentMailbox);
    const confirmed = !opts.oneConversation
      ? await confirmBatchDelete({ count, permanent, folder: currentMailbox, confirm: confirmDialog, t, tRemove })
      : permanent
        ? await confirmDialog({
            title: t('mail_p3_actions.delete_conversation_forever_title'),
            message: t('mail_p3_actions.delete_conversation_forever_message', { count }),
            confirmText: t('reader_actions.delete_forever'),
            variant: "destructive",
          })
        : await confirmConversationRemoval('delete', confirmDialog, tRemove);
    if (!confirmed) return false;
    const rows = selectionRowCount(resolveSelectedEmails(useEmailStore.getState()), count, disableThreading);
    const restore = permanent ? null : restoreBatchesForSelection(client);
    opts.beforeDelete?.();
    // A server that refuses some of them (a shared folder where only some
    // may be deleted) moves the others: those leave the list, the rest stay,
    // and the toast says how many stayed and why, with Undo for the others.
    const listedBefore = new Set(useEmailStore.getState().emails.map(emailKeyFor));
    const picked = [...useEmailStore.getState().selectedEmailKeys].filter((key) => listedBefore.has(key));
    let notDeleted: { count: number; reason: string } | null = null;
    await runBatchEmailAction(async () => {
      const done = await batchDelete(client, permanent);
      const { emails: listed, error } = useEmailStore.getState();
      if (done || !error || permanent) return done;
      const listedNow = new Set(listed.map(emailKeyFor));
      const left = picked.filter((key) => listedNow.has(key)).length;
      if (left === 0 || left === picked.length) return done;
      notDeleted = { count: left, reason: error };
      useEmailStore.setState({ error: null });
      return false;
    }, {
      success: batchToastTitle(t, permanent ? 'delete' : 'trash', rows, disableThreading),
      error: t('notifications.error_deleting'),
      undo: undoMoveAction(client, restore, undo, undefined, opts.reopen),
    });
    const partial = notDeleted as { count: number; reason: string } | null;
    if (partial) {
      toastWithUndo(t('notifications.some_not_deleted', { count: partial.count }), undoMoveAction(client, restore, undo, undefined, opts.reopen), partial.reason);
    }
    return true;
  };

  // Taking the open message out of the folder (delete, archive, move, spam,
  // not spam, remove from folder) returns to the list (Gmail-style), not the
  // next email, unless the user turned the setting off. Called once
  // the action is confirmed and right before the store removes the row: with
  // nothing selected its remove-and-advance opens nothing, so the next message
  // is not loaded and marked read on the way. A Mountain View cursor is no
  // open message and moves on to the next row. A message the list no longer
  // holds (a quick filter dropped it) stays selected: the store finds it
  // through the selection (#695), and with no row to go on from it opens
  // nothing after it anyway. (#1458)
  //
  // Left alone, the setting follows the layout (lib/return-to-list): with the
  // list beside the reading pane the next message opens instead, as in
  // Outlook. With the conversation in the reading pane that is the next
  // conversation down the list (the one above at the end), as its row opens it.
  const returnsToList = () => returnToListAfterAction(
    !fullscreenReading && listBesideReader({ mailLayout, interfaceLayout, isMobile }),
  );
  const leaveIfOpen = (email: Email) => {
    const { selectedEmail: open, emails: rows, listRows } = useEmailStore.getState();
    const key = emailKeyFor(email);
    if (!open || emailKeyFor(open) !== key || (mvShell && cursorOnly)) return;
    if (!rows.some((row) => emailKeyFor(row) === key)) return;
    if (returnsToList()) {
      backToList();
      return;
    }
    if (!paneConversationView || !listRows) return;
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
    const { selectedEmail: open, emails: rows } = useEmailStore.getState();
    if (isMobile || !open || emailKeyFor(open) !== emailKeyFor(email)) return undefined;
    const key = emailKeyFor(email);
    // What was unread before the action: the message opened in its place gets
    // marked read by opening, and Undo leaves it for the one put back, so it
    // gets its unread mark back (mail-p3-6).
    const unreadBefore = new Set(rows.filter((e) => !e.keywords?.$seen).map(emailKeyFor));
    const actionClient = client;
    // The message the action opens next; one the user picks after it keeps its mark.
    let opened: string | null = null;
    const stopWatching = useEmailStore.subscribe((state, prev) => {
      if (state.selectedEmail === prev.selectedEmail || !state.selectedEmail) return;
      const next = emailKeyFor(state.selectedEmail);
      if (next === key) return;
      opened = next;
      stopWatching();
    });
    setTimeout(stopWatching, 60_000);
    return () => {
      stopWatching();
      const state = useEmailStore.getState();
      const shown = state.selectedEmail;
      if (actionClient && shown && opened !== null && emailKeyFor(shown) === opened) {
        const thread = threadKeyFor(shown);
        for (const e of state.emails) {
          if (threadKeyFor(e) !== thread || !e.keywords?.$seen || !unreadBefore.has(emailKeyFor(e))) continue;
          void state.markAsRead(actionClient, e.id, false, emailKeyFor(e)).catch((error) => {
            debug.error('Failed to mark unread again after Undo:', error);
          });
        }
      }
      const restored = state.emails.find((e) => emailKeyFor(e) === key);
      if (restored) void reopenEmailRef.current?.(restored);
    };
  };

  const handleDelete = async (emailToDelete: Email | null = selectedEmail) => {
    if (!client || !emailToDelete) return;

    // The trash destination and current-folder check come from the email's own
    // login and account, as the delete itself is routed: its source in a list
    // that mixes accounts, else the folder being browsed. Never the list cached
    // under the bare account id, which can be another server's account. (#281)
    let action: ReturnType<typeof resolveEmailActionContext>;
    try {
      action = resolveEmailActionContext(emailToDelete, client);
    } catch (error) {
      toast.error(t('notifications.error_deleting'), error instanceof Error ? error.message : undefined);
      return;
    }
    const actionMailboxes = action.mailboxes;

    // Check if we're currently in the trash or junk folder. In unified view the
    // "current folder" is the unified role within the email's account.
    const currentMailbox = isUnifiedView
      ? (actionMailboxes.find(m => m.role === unifiedRole && emailToDelete.mailboxIds?.[m.id])
          ?? actionMailboxes.find(m => m.role === unifiedRole))
      : actionMailboxes.find(m => m.id === selectedMailbox);
    const isInTrash = currentMailbox?.role === 'trash';
    // Trash, Junk with "permanently delete junk", or the "Delete permanently"
    // setting: the mail is destroyed, so ask first, as the batch delete does.
    // A move to Trash gets Undo instead.
    const permanent = bulkDeleteIsPermanent(currentMailbox);
    const restore = permanent ? null : restoreBatchesFor([emailToDelete], client);

    if (permanent) {
      const confirmed = await confirmDialog({
        title: t('mail_p3_actions.delete_forever_title'),
        message: t('mail_p3_actions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: "destructive",
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirmDialog, tRemove))) {
      return;
    }

    const reopen = reopenAfterUndo(emailToDelete);
    leaveIfOpen(emailToDelete);

    // The store's delete reads the "Delete action" setting: move to the
    // email's own account's trash (marking it read when asked), or destroy
    // it. In Trash it always destroys. (#281 for the account routing)
    try {
      // false: a plugin stopped it and said why, so no "deleted" here.
      if (await deleteEmail(client, emailToDelete.id, isInTrash, emailKeyFor(emailToDelete))) {
        toastWithUndo(permanent ? t('notifications.email_deleted') : t('mail_list_extra.moved_to_trash'), undoMoveAction(client, restore, undo, undefined, reopen));
      }
    } catch (error) {
      console.error("Failed to delete email:", error);
      toast.error(
        t('notifications.error_deleting'),
        error instanceof TrashMailboxNotFoundError ? t('notifications.trash_not_found') : error instanceof Error ? error.message : undefined,
      );
    }
  };

  // A conversation's messages acted on as the batch actions act on ticked
  // rows: they become the selection for `run`. Other ticked rows stay
  // ticked, as they do when a single message is deleted or moved; a ticked
  // row that is gone afterwards drops out. True when `run` went ahead.
  const actOnRowsAsSelection = async (members: Email[], run: () => Promise<boolean>): Promise<boolean> => {
    const before = useEmailStore.getState().selectedEmailKeys;
    const keys = new Set(members.map(emailKeyFor));
    useEmailStore.setState({ selectedEmailKeys: keys });
    let done = false;
    try {
      done = await run();
    } finally {
      const listed = new Set(useEmailStore.getState().emails.map(emailKeyFor));
      useEmailStore.setState({ selectedEmailKeys: new Set([...before].filter((key) => !keys.has(key) || listed.has(key))) });
    }
    return done;
  };

  // "Delete conversation" in the reader (#1885): what ticking the
  // conversation's row in the list and Delete do, for the messages of it the
  // list holds (`members`), with the batch delete's question and Undo. Once
  // the user said yes, `leave` moves on as after Delete.
  const handleDeleteConversation = async (members: Email[], leave: () => void, reopen?: () => void, opts: { oneConversation?: boolean } = {}) => {
    if (!client || members.length < 2) return;
    await actOnRowsAsSelection(members, () => deleteSelectedRows({ beforeDelete: leave, reopen, oneConversation: opts.oneConversation }));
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
    const actionSource = { clientAccountId: source.clientAccountId, accountId: source.accountId, email: target };
    let folders: Mailbox[];
    let context: ReturnType<typeof resolveSourceActionContext>;
    try {
      context = resolveSourceActionContext(actionSource, target.id);
      folders = await sourceActionFolders(context);
    } catch (error) {
      toast.error(t('notifications.error_deleting'), error instanceof Error ? error.message : undefined);
      return;
    }
    // The folder it is deleted from: the one browsed when it is there, else
    // its own. In Trash, and wherever deleting destroys mail, ask first.
    const current = folders.find((m) => m.id === selectedMailbox && inAccountFolder(target, m))
      ?? folders.find((m) => inAccountFolder(target, m));
    const permanent = bulkDeleteIsPermanent(current);
    if (permanent) {
      const confirmed = await confirmDialog({
        title: t('mail_p3_actions.delete_forever_title'),
        message: t('mail_p3_actions.delete_forever_message'),
        confirmText: t('reader_actions.delete_forever'),
        variant: "destructive",
      });
      if (!confirmed) return;
    } else if (!(await confirmMailRemoval('delete', 1, confirmDialog, tRemove))) {
      return;
    }
    const restorePoints = permanent ? null : restoreBatchesFor([target], client, { client: context.client, accountId: context.accountId });
    await leave();
    try {
      // false: a plugin stopped it and said why.
      if (await deleteEmail(client, target.id, permanent, emailKeyFor(target), actionSource)) {
        toastWithUndo(
          permanent ? t('notifications.email_deleted') : t('mail_list_extra.moved_to_trash'),
          undoMoveAction(client, restorePoints, undo, undefined, restore),
        );
        return;
      }
      restore();
    } catch (error) {
      console.error("Failed to delete email:", error);
      restore();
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
    const moved = await actOnRowsAsSelection(members, async () => {
      const rows = selectionRowCount(resolveSelectedEmails(useEmailStore.getState()), members.length, disableThreading);
      const restore = restoreBatchesForSelection(client);
      const receipts: CrossAccountMoveReceipt[] = [];
      // The folder is one of the conversation's own login (moveFoldersFor).
      const offered = moveFoldersFor(members);
      const destination = offered.mailboxes.find((m) => m.id === mailboxId);
      leave();
      let done = false;
      await runBatchEmailAction(async () => (done = await useEmailStore.getState().batchMoveToMailbox(client, mailboxId, undefined, receipts)), {
        success: batchToastTitle(t, 'move', rows, disableThreading, destination ? getMailboxPath(destination, offered.mailboxes) : undefined),
        error: t('notifications.move_failed'),
        undo: undoMoveAction(client, restore, undo, receipts, reopen),
      });
      return done;
    });
    if (!moved) return;
    // The batch move leaves the open message selected. With no conversation
    // left to go on to, `leave` opens nothing, and the moved conversation
    // stayed in the reader beside an empty list: close it, as moving a
    // single message does.
    const open = useEmailStore.getState().selectedEmail;
    if (open && members.some((member) => emailKeyFor(member) === emailKeyFor(open))) backToList();
  };
  const handleMoveConversation = chooseMoveFolder
    ? (members: Email[], leave: () => void, reopen?: () => void) => {
        if (!client || members.length < 2) return;
        chooseMoveFolder({ emails: members, onMove: (mailboxId) => void moveConversationTo(members, mailboxId, leave, reopen) });
      }
    : undefined;

  const handleArchive = async (emailToArchive: Email | null = selectedEmail) => {
    if (!client || !emailToArchive) return;
    // In Archive, E and Archive's place in the menus bring it back to the
    // Inbox instead (mail-p3-4). The folder on screen is one of the browsed
    // login's folders (viewMailboxes): the same id names another folder in
    // the active login's list.
    const archiveInbox = isUnifiedView ? undefined : archiveInboxTarget(viewMailboxes, selectedMailbox);
    if (archiveInbox) {
      await handleMoveToMailbox(emailToArchive.id, archiveInbox.id, emailKeyFor(emailToArchive));
      return;
    }
    if (!isArchiveActionEnabled()) return;
    if (!(await confirmMailRemoval('archive', 1, confirmDialog, tRemove))) return;

    // In a list that mixes accounts (the unified views, a tag view) the archive
    // folder (and any year/month subfolders we create) must live in the email's
    // own account, reached through the login it is reachable via
    // (`sourceClientAccountId`) and routed to its owning JMAP account
    // (`sourceAccountId`), with that source's own folder list. For personal
    // sources these resolve to the account itself, so behavior is unchanged. (#281)
    const archiveClientId = emailToArchive.sourceAccountId ? emailToArchive.sourceClientAccountId : undefined;
    const archiveAccountId = archiveClientId ? emailToArchive.sourceAccountId : undefined;
    // An unstamped row of another login's folder (browsed in the Pro sidebar)
    // is that login's message, and the move goes through that login (see
    // resolveEmailActionContext): its Archive is found, or made, in that
    // login's folders and through its client. Folder ids repeat across
    // logins, so the active login's Archive id names another folder there.
    const viewLogin = archiveClientId ? null : useEmailStore.getState().viewingAccountId;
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
      ? resolveEmailActionContext(emailToArchive, client).mailboxes
      : useEmailStore.getState().mailboxes;
    const refreshMailboxes = () =>
      archiveAccountId
        ? useEmailStore.getState().fetchAccountMailboxes(archiveClient, archiveAccountId, archiveClientId)
        : otherLogin
          ? useEmailStore.getState().fetchAccountMailboxes(archiveClient, otherLogin)
          : fetchMailboxes(client);

    const currentMailboxes = readMailboxes();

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
          }
          destination = monthMailbox;
        }
      }

      let restore: EmailRestoreBatch[] | null = null;
      const reopen = reopenAfterUndo(emailToArchive);
      leaveIfOpen(emailToArchive);
      const archived = await moveThreadToMailbox(client, emailToArchive.id, destination.id, emailKeyFor(emailToArchive), (batches) => { restore = batches; });
      if (!archived) return;

      if (conversationThread && conversationThread.threadKey === threadKeyFor(emailToArchive)) closePhoneConversation();

      toastWithUndo(t('mail_list_extra.archived'), undoMoveAction(client, restore, undo, undefined, reopen));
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
  const openEmailCanLeaveFolder = !!selectedEmail && canRemoveFromFolder(selectedEmail, folderToLeave);

  const handleMoveToMailbox = async (emailId: string, mailboxId: string, emailKey?: string) => {
    if (!client) return;
    // Undo: back to its folders; a move to another account moves back the
    // same way (the receipts).
    const email = useEmailStore.getState().emails.find(e => (emailKey ? emailKeyFor(e) === emailKey : e.id === emailId));
    // The folder is one of the message's own login (moveFoldersFor), the
    // list the move looks it up in: the toast names the folder it went to.
    const offered = moveFoldersFor(email ? [email] : []);
    if (offered.unavailable) {
      toast.error(t('notifications.move_failed'), moveUnavailableHint(offered.unavailable));
      return;
    }
    const destinationList = offered.mailboxes;
    const destination = destinationList.find(m => m.id === mailboxId);
    const restore = email ? restoreBatchesFor([email], client) : null;
    const receipts: CrossAccountMoveReceipt[] = [];
    if (email) leaveIfOpen(email);
    try {
      if (!(await moveToMailboxCrossAware(client, emailId, mailboxId, emailKey, receipts))) return;
      // One line: "Moved to Family", not "Email moved. Moved to Family." (mail-18)
      toastWithUndo(
        destination
          ? t('mail_list_extra.moved_to', { mailbox: getMailboxPath(destination, destinationList) })
          : t('notifications.email_moved'),
        undoMoveAction(client, restore, undo, receipts),
      );
    } catch (error) {
      console.error("Failed to move email:", error);
      const reason = error instanceof Error && error.name === 'MoveFolderUnavailableError'
        ? moveUnavailableHint((error as MoveFolderUnavailableError).reason)
        : undefined;
      toast.error(t('notifications.move_failed'), reason ?? t('notifications.move_error'));
    }
  };

  // ---------------------------------------------------------------------
  // The rule for conversation rows:
  //
  // An action on a conversation row acts on the messages the row holds: the
  // conversation's messages the list has (in a folder, those in that
  // folder; in search results, the ones the search found, wherever they
  // are), as ticking the row and using the action does. That holds for
  // every way a row is acted on: its hover buttons, a swipe, its menu, drag
  // to a folder, and the keys on a Mountain View cursor row. It covers
  // Delete, Move, Archive, Spam, Not spam, Pin, mark read or unread, star,
  // tags, Remove from this folder and Copy to account.
  //
  // An action in the reader on the open message acts on that message,
  // unless its name says "conversation" (Delete conversation, Move
  // conversation to…).
  //
  // Reply, Reply all, Forward, Forward as attachment, Edit, Print, Save as,
  // View source, Find from sender and Rules are about one message, and take
  // the row's newest.
  //
  // Spam leaves out the user's own copies (in Sent or Drafts): a reply they
  // sent is not spam, and reporting it would teach the filter their own mail.
  // ---------------------------------------------------------------------
  //
  // A conversation the open message is part of leaves the reader as the
  // open message's own removal does.
  // Undo's reopening is set up once the action goes ahead (`leave`), not
  // before a question the user may answer No to.
  const leavingConversation = (members: Email[]) => {
    const open = useEmailStore.getState().selectedEmail;
    const openMember = open ? members.find((member) => emailKeyFor(member) === emailKeyFor(open)) : undefined;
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
  const handleDeleteRow = async (email: Email, conversation?: Email[]) => {
    if (disableThreading || !conversation || conversation.length < 2) return handleDelete(email);
    const { leave, reopen } = leavingConversation(conversation);
    await handleDeleteConversation(conversation, leave, reopen, { oneConversation: true });
  };
  const handleMoveRow = async (emailId: string, mailboxId: string, emailKey?: string, conversation?: Email[]) => {
    if (disableThreading || !conversation || conversation.length < 2) return handleMoveToMailbox(emailId, mailboxId, emailKey);
    const { leave, reopen } = leavingConversation(conversation);
    await moveConversationTo(conversation, mailboxId, leave, reopen);
  };
  const handleArchiveRow = async (email: Email, conversation?: Email[]) => {
    if (disableThreading || !conversation || conversation.length < 2) return handleArchive(email);
    if (!client) return;
    // In Archive, Archive's place brings the conversation back to the Inbox,
    // as it does for one message (mail-p3-4).
    const archiveInbox = isUnifiedView ? undefined : archiveInboxTarget(viewMailboxes, selectedMailbox);
    const { leave, reopen } = leavingConversation(conversation);
    if (archiveInbox) {
      await moveConversationTo(conversation, archiveInbox.id, leave, reopen);
      return;
    }
    if (!isArchiveActionEnabled()) return;
    if (!(await confirmConversationRemoval('archive', confirmDialog, tRemove))) return;
    await actOnRowsAsSelection(conversation, async () => {
      const restore = restoreBatchesForSelection(client);
      leave();
      let done = false;
      await runBatchEmailAction(async () => (done = await useEmailStore.getState().batchArchive(client)), {
        success: batchToastTitle(t, 'archive', 1, disableThreading),
        undo: undoMoveAction(client, restore, undo, undefined, reopen),
        error: t('notifications.error_archiving'),
        describeError: (error) => error instanceof ArchiveMailboxNotFoundError
          ? t('email_viewer.archive_mailbox_not_found')
          : undefined,
      });
      return done;
    });
  };
  // The user's own copies: in Sent or Drafts of their own account.
  const isOwnCopy = (email: Email): boolean => {
    if (!client) return false;
    try {
      const folders = resolveEmailActionContext(email, client).mailboxes;
      return folders.some((folder) => (folder.role === 'sent' || folder.role === 'drafts') && inAccountFolder(email, folder));
    } catch {
      return false;
    }
  };
  const runSpamRow = async (members: Email[], spam: boolean) => {
    if (!client) return;
    const restore = restoreBatchesFor(members, client);
    const { leave, reopen } = leavingConversation(members);
    leave();
    const ids = members.map((member) => member.id);
    try {
      const store = useEmailStore.getState();
      const done = spam ? await store.batchMarkAsSpam(client, ids) : await store.batchUndoSpam(client, ids);
      if (!done) return;
      toastWithUndo(
        spam
          ? t('email_viewer.spam.toast_batch', { count: ids.length })
          : t('email_viewer.spam.toast_not_spam_batch', { count: ids.length }),
        undoMoveAction(client, restore, undo, undefined, reopen),
      );
    } catch (error) {
      console.error("Failed to toggle spam:", error);
      toast.error(t(spam ? 'email_viewer.spam.error' : 'email_viewer.spam.error_not_spam'));
    }
  };
  const handleSpamRow = async (email: Email, conversation?: Email[]) => {
    const members = disableThreading || !conversation ? [email] : conversation.filter((member) => !isOwnCopy(member));
    if (members.length < 2) return handleMarkAsSpam(members[0] ?? email);
    await runSpamRow(members, true);
  };
  const handleUndoSpamRow = async (email: Email, conversation?: Email[]) => {
    if (disableThreading || !conversation || conversation.length < 2) return handleUndoSpam(email);
    await runSpamRow(conversation, false);
  };
  // Pin on a conversation row: the row shows pinned while any of its
  // messages is, so the pin comes off every pinned one; otherwise the newest
  // is pinned, which pins the row.
  const handleTogglePinnedRow = async (email: Email, conversation?: Email[]) => {
    const pinned = disableThreading ? [] : (conversation ?? []).filter((member) => member.keywords?.['$pinned'] === true);
    if (!client || pinned.length < 2) return handleTogglePinned(pinned[0] ?? email);
    try {
      for (const member of pinned) {
        await patchEmailKeywords(client, member.id, { $pinned: false }, emailKeyFor(member));
      }
      if (!isUnifiedView && !useEmailStore.getState().selectedKeyword) void refreshCurrentMailbox(client);
    } catch (error) {
      console.error("Failed to toggle pin:", error);
      toast.error(t('notifications.error_updating'));
    }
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
    const restore = restoreBatchesFor([emailToMark], client);
    leaveIfOpen(emailToMark);
    try {
      if (!(await markAsSpam(client, emailToMark.id, emailKeyFor(emailToMark)))) return;
      toastWithUndo(t('email_viewer.spam.toast_success'), undoMoveAction(client, restore, undo));
    } catch (_error) {
      console.error("Failed to mark as spam:", _error);
      toast.error(t('email_viewer.spam.error'));
    }
  };

  const handleUndoSpam = async (emailToRestore: Email | null = selectedEmail) => {
    if (!client || !emailToRestore) return;

    const restore = restoreBatchesFor([emailToRestore], client);
    leaveIfOpen(emailToRestore);
    try {
      if (!(await undoSpam(client, emailToRestore.id, emailKeyFor(emailToRestore)))) return;
      toastWithUndo(t('email_viewer.spam.toast_not_spam_success'), undoMoveAction(client, restore, undo));
    } catch (_error) {
      console.error("Failed to restore email:", _error);
      toast.error(t('email_viewer.spam.error_not_spam'));
    }
  };

  const handleTogglePinned = async (emailToPin: Email) => {
    if (!client) return;

    try {
      const email = emails.find(e => emailKeyFor(e) === emailKeyFor(emailToPin)) ?? emailToPin;
      const isPinned = email.keywords?.['$pinned'] === true;

      // Same routing as tags: the write goes to the email's own account, and
      // the local patch flips the icon immediately. Then refetch the first page
      // so the mail floats/sinks per the server's pinned-first sort. Skip the
      // refetch where that sort does not apply (unified views) or where it
      // would replace a tag-filtered list (refreshCurrentMailbox fetches by
      // folder only). (#281)
      // Only $pinned changes; the row's other keywords may be stale.
      await patchEmailKeywords(client, email.id, { $pinned: !isPinned }, emailKeyFor(email));
      if (!isUnifiedView && !useEmailStore.getState().selectedKeyword) {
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
  const handleSetTag = async (emailId: string, tagId: string | null, emailKey?: string, conversation?: Email[]) => {
    if (!client) return;

    if (conversation && conversation.length > 1) {
      try {
        const current = getThreadTagIds(conversation);
        const add = tagId !== null && !current.includes(tagId);
        const tagIds = tagId === null ? current : [tagId];
        await setConversationTagsWithUndo(client, conversation, tagIds, add, {
          describe: () => t(add ? 'notifications.email_tagged' : 'notifications.tag_removed'),
          labels: undo,
        });
      } catch (error) {
        console.error("Failed to set tag:", error);
        toast.error(t('notifications.tag_failed'));
      }
      return;
    }

    try {
      // Remove any existing tag keywords. By the row's key when given: the bare
      // id can also be another account's message in a merged view.
      // The open message need not be listed: one older than the loaded page,
      // opened by its address, has no row. (#2092)
      const isTarget = (e: Email) => (emailKey ? emailKeyFor(e) === emailKey : e.id === emailId);
      const email = emails.find(isTarget) ?? (selectedEmail && isTarget(selectedEmail) ? selectedEmail : undefined);
      if (!email) {
        toast.error(t('notifications.tag_failed'));
        return;
      }

      // Only the tag keywords change: writing the whole set from this row
      // would undo keywords another client set since ($seen, $answered).
      const keywords = email.keywords ?? {};
      const changes: Record<string, boolean> = {};

      if (tagId === null) {
        // Remove all tag keywords
        Object.keys(keywords).forEach(key => {
          if (keywords[key] && (key.startsWith(KEYWORD_PREFIX) || key.startsWith(KEYWORD_PREFIX_LEGACY))) {
            changes[key] = false;
          }
        });
      } else {
        // Both prefixes name the same tag when read, so taking one off has to
        // clear whichever spellings are actually set.
        const activeKeys = [KEYWORD_PREFIX + tagId, KEYWORD_PREFIX_LEGACY + tagId]
          .filter(key => keywords[key]);
        if (activeKeys.length > 0) {
          activeKeys.forEach(key => {
            changes[key] = false;
          });
        } else {
          // Add the tag without disturbing others
          changes[KEYWORD_PREFIX + tagId] = true;
        }
      }

      // Routes the write to the email's own account, then patches the email in
      // place so the list keeps its scroll/pagination state instead of being
      // reset to the first page by a full refetch. Resolving the account at the
      // call site covered only the unified view, so a tag set on a directly
      // selected shared folder was written to the reaching account and silently
      // dropped by the server. (#281)
      const names = Object.keys(changes);
      const points = keywordRestorePoints([email], names);
      if (await patchEmailKeywords(client, emailId, changes, emailKeyFor(email)) && names.length > 0) {
        // Ctrl+Z puts the tags back as they were.
        const added = Object.values(changes).some(Boolean);
        recordQuietUndo(t(added ? 'notifications.email_tagged' : 'notifications.tag_removed'), undoKeywordAction(client, points, undo));
      }

      // Refresh tag counts
      fetchTagCounts(client);
    } catch (error) {
      // The message keeps its old tags. Stalwart 1.0 refuses keywords over
      // 128 bytes and more than 100 on one message.
      console.error("Failed to set tag:", error);
      toast.error(t('notifications.tag_failed'));
    }
  };

  return {
    toastUpdateFailure, markReadWithUndo, toggleStarWithUndo, deleteSelectedRows, returnsToList, leaveIfOpen,
    reopenAfterUndo, reopenEmailRef, handleDelete, handleDeleteConversation, handleDeleteConversationMessage, handleMoveConversation,
    handleDeleteRow, handleMoveRow, handleArchiveRow, handleSpamRow, handleUndoSpamRow, handleTogglePinnedRow, handleArchive,
    removeFromFolder, openEmailCanLeaveFolder, handleMoveToMailbox, handleToggleStar, handleMarkAsSpam, handleUndoSpam,
    handleTogglePinned, handleSetTag,
  };
}
