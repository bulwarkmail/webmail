import type { Email, Mailbox } from "@/lib/jmap/types";
import { shownMailboxName } from "@/lib/mailbox-label";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { confirmConversationRemoval, confirmMailRemoval, type ConfirmFn, type RemovalConfirmT } from "@/lib/mail-removal-confirm";
import { runBatchEmailAction, undoMoveAction, type UndoLabels } from "@/lib/email-action-toast";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { emailKeyFor } from "@/lib/thread-utils";
import { isFullCatalogReady, waitForFullCatalog } from "@/i18n/catalog-ready";
import { useSettingsStore } from "@/stores/settings-store";
import { REFUSED_WITHOUT_REASON, TRASH_MISSING, deleteDestroys, folderToLeaveOnDelete, foreverDelete } from "@/stores/email/deletes";
import { recordUndo } from "@/lib/undo-history";
import { toast } from "@/stores/toast-store";
import { captureListPlace } from "@/stores/email/list-requests";
import { askedSelection, resolveSelectedEmails } from "@/stores/email/source-batches";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import { ruleKeys } from "@/stores/email/row-where";
import type { StoreGet, StoreSet } from "@/stores/email/types";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * What deleting these messages does to each: destroyed (deleteDestroys),
 * taken out of the Trash or Junk on screen while it stays in another folder
 * (`leave`, folderToLeaveOnDelete; `leftFolder` names that folder), or
 * moved to the Trash. `asked`: those the question said are destroyed, and no others.
 */
export function deletePlan(get: StoreGet, messages: Email[], client: IJMAPClient, asked?: ReadonlyMap<string, Email>): { forever: Email[]; trash: Email[]; leave: Email[]; leftFolder?: Mailbox } {
  const forever: Email[] = [];
  const trash: Email[] = [];
  const leave: Email[] = [];
  let leftFolder: Mailbox | undefined;
  for (const message of messages) {
    if (asked ? asked.has(emailKeyFor(message)) : deleteDestroys(get, message, client)) {
      forever.push(message);
      continue;
    }
    const folder = folderToLeaveOnDelete(get, message, client);
    if (folder) {
      leave.push(message);
      leftFolder ??= folder;
    } else {
      trash.push(message);
    }
  }
  return { forever, trash, leave, leftFolder };
}

/**
 * The question before a delete, by what it does to each message: messages
 * destroyed are always asked about, with their count, and with the count
 * moved to the Trash when the set holds both; a move to the Trash only as
 * the settings say. `oneConversation`: one conversation row's messages,
 * asked about as that conversation, never with the batch question.
 */
async function confirmDelete(o: {
  forever: number; trash: number; leave: number; rows: number; disableThreading: boolean;
  leftFolder?: string; leaveLine?: string; oneConversation: boolean; more?: string;
  confirm: ConfirmFn; t: Translate; tRemove: RemovalConfirmT;
}): Promise<boolean> {
  const { forever, trash, leave, rows, disableThreading, leftFolder, leaveLine, oneConversation, confirm, t, tRemove } = o;
  const join = (...parts: Array<string | undefined>) => parts.filter(Boolean).join(' ');
  const folder = leftFolder ?? '';

  if (forever > 0) {
    if (trash > 0 || leave > 0) {
      const title = oneConversation ? t('remove_questions.delete_conversation_title') : t('remove_questions.delete_confirm_title');
      const body = trash > 0 && leave > 0
        ? t('remove_questions.delete_mixed_all', { forever, trash, leave, folder })
        : trash > 0
          ? t('remove_questions.delete_mixed_message', { forever, trash })
          : t('remove_questions.delete_mixed_forever_leave', { forever, leave, folder });
      return confirm({ title, message: join(body, o.more), confirmText: t('reader_actions.delete_forever'), variant: 'destructive' });
    }
    const singleConversation = oneConversation || (!disableThreading && rows === 1);
    const title = singleConversation
      ? t('remove_questions.delete_conversation_forever_title')
      : !disableThreading
        ? t('remove_questions.delete_conversations_forever_title', { count: rows })
        : t('remove_questions.delete_forever_batch_title', { count: forever });
    const body = singleConversation
      ? t('remove_questions.delete_conversation_forever_message', { count: forever })
      : t('remove_questions.delete_forever_batch_message', { count: forever });
    return confirm({ title, message: join(body, o.more), confirmText: t('reader_actions.delete_forever'), variant: 'destructive' });
  }

  // Only leaving Trash/Junk while staying in another folder: never say "Delete" (#2174).
  if (trash === 0 && leave > 0) {
    if (oneConversation) return confirmConversationRemoval('delete', confirm, tRemove, o.more, leaveLine, folder);
    if (!useSettingsStore.getState().confirmBulkDelete) {
      return confirmMailRemoval('delete', leave, confirm, tRemove, join(leaveLine, o.more) || undefined, folder);
    }
    return confirm({
      title: t('remove_questions.leave_title', { count: leave, folder }),
      message: join(leaveLine, o.more),
      confirmText: t('remove_questions.remove', { count: leave }),
      variant: 'default',
    });
  }

  // Some move to Trash and some leave Trash/Junk: name both counts cleanly (#2174).
  if (leave > 0) {
    const mixedMessage = join(t('remove_questions.delete_mixed_trash_leave', { trash, leave, folder }), o.more);
    if (oneConversation) return confirmConversationRemoval('delete', confirm, tRemove, undefined, mixedMessage);
    if (!useSettingsStore.getState().confirmBulkDelete) {
      return confirmMailRemoval('delete', trash + leave, confirm, tRemove, mixedMessage);
    }
    return confirm({
      title: t('remove_questions.delete_confirm_title'),
      message: mixedMessage,
      confirmText: t('email_list.batch_actions.delete'),
      variant: 'destructive',
    });
  }

  if (oneConversation) return confirmConversationRemoval('delete', confirm, tRemove, o.more);

  // Ticked rows moving to Trash: count conversations when threading is on so
  // the question matches the selection bar and toast (#2174).
  if (!disableThreading) {
    if (!useSettingsStore.getState().confirmBulkDelete) {
      if (!useSettingsStore.getState().confirmDelete) return true;
      return confirm({
        title: tRemove('delete_conversations_title', { count: rows }),
        message: join(tRemove('delete_conversations_message', { count: rows }), o.more),
        confirmText: tRemove('delete', { count: rows }),
        variant: 'destructive',
      });
    }
    return confirm({
      title: t('remove_questions.delete_conversations_title', { count: rows }),
      message: join(t('remove_questions.delete_conversations_confirm_message', { count: rows }), o.more),
      messageOnly: true,
      confirmText: t('email_list.batch_actions.delete'),
      variant: 'destructive',
    });
  }

  if (!useSettingsStore.getState().confirmBulkDelete) {
    return confirmMailRemoval('delete', trash, confirm, tRemove, o.more ? join(tRemove('delete_message', { count: trash }), o.more) : undefined);
  }
  return confirm({
    title: t('remove_questions.delete_confirm_title'),
    message: join(t('remove_questions.delete_confirm_message', { count: trash }), o.more),
    messageOnly: true,
    confirmText: t('email_list.batch_actions.delete'),
    variant: 'destructive',
  });
}

/**
 * Deletes the ticked rows, or the messages `keys` names (a conversation
 * row's), the one way every Delete of several messages goes: asked first as
 * confirmDelete says, then each message destroyed or moved to the Trash by
 * where it is (batchDelete), and a toast that says what happened, with Undo
 * for what went to the Trash. A server that refuses some of the move (a
 * shared folder where only some may be deleted) moves the others: those
 * leave the list, the rest stay, and the toast says how many stayed and why.
 * One the question said is destroyed stays when it is no longer where the
 * question found it (stillThere), and the toast counts it. The yes is about
 * these messages as they are by then (askedMessages). False when the user
 * said no or none of them is in the list any more.
 */
export async function deleteMessages(get: StoreGet, set: StoreSet, o: {
  client: IJMAPClient;
  keys?: Set<string>;
  oneConversation?: boolean;
  confirm: ConfirmFn;
  t: Translate;
  tRemove: RemovalConfirmT;
  undo: UndoLabels;
  disableThreading: boolean;
  /** Runs once the user said yes, right before the delete. */
  beforeDelete?: () => void;
  /** Undo's last step: open again what was open. */
  reopen?: () => void;
  /** The user's Sent copies among them that the list's folder doesn't show (a search row); said in the question and the toast. */
  sentCopies?: number;
  /** Destroy them wherever they are (Shift+Delete), instead of moving them to the Trash. */
  forGood?: boolean;
}): Promise<boolean> {
  const { client, oneConversation = false, confirm, t, tRemove, undo, disableThreading } = o;
  const state = get();
  // The ticks as the conversation rule lets Delete take them (ruleKeys).
  const named = o.keys ?? ruleKeys(get, client, 'delete');
  const keys = named ?? state.selectedEmailKeys;
  if (keys.size === 0) {
    toast.info(t('notifications.row_only_drafts', { count: state.selectedEmailKeys.size }));
    return false;
  }
  const messages = resolveSelectedEmails({ ...state, selectedEmailKeys: keys });
  const asked = askedSelection(get, keys);
  const planOf = (which: Email[], asked?: ReadonlyMap<string, Email>): ReturnType<typeof deletePlan> =>
    (o.forGood ? { forever: which, trash: [], leave: [] } : deletePlan(get, which, client, asked));
  const plan = planOf(messages);
  if (!isFullCatalogReady()) {
    const isSameList = captureListPlace(get);
    await waitForFullCatalog();
    // Another folder is open: nothing was asked yet, and the row to ask in is gone.
    if (!isSameList()) return false;
  }
  // The folder as the sidebar names it ("Papierkorb", not the server's "Deleted Items").
  const nameOf = (folder: Mailbox | undefined) => (folder ? shownMailboxName(folder, t) : undefined);
  const more = o.sentCopies ? tRemove('includes_sent', { count: o.sentCopies }) : undefined;
  const leaveLine = plan.leave.length > 0 ? tRemove('leave_line', { count: plan.leave.length, folder: nameOf(plan.leftFolder) ?? '' }) : undefined;
  if (!(await confirmDelete({
    forever: plan.forever.length,
    trash: plan.trash.length + (keys.size - messages.length),
    leave: plan.leave.length,
    rows: selectionRowCount(messages, keys.size, disableThreading),
    disableThreading,
    leftFolder: nameOf(plan.leftFolder),
    leaveLine,
    oneConversation,
    more,
    confirm,
    t,
    tRemove,
  }))) return false;
  const now = asked();
  if (!now) {
    toast.error(t('deep_link.message_not_found'));
    return false;
  }
  // Destroyed are those the question said; what happens to the others goes by where they are now.
  const forever = foreverDelete(plan.forever);
  const { forever: going, trash, leave, ...by } = planOf(now.messages, forever.asked);
  const leftFolder = nameOf(by.leftFolder);
  const rows = selectionRowCount(now.messages, now.keys.size, disableThreading);
  // Undo puts back what moved to the Trash and what left the Trash or Junk.
  const restore = trash.length + leave.length > 0 ? restoreBatchesFor(get, [...trash, ...leave], client) : null;
  const removed = leave.length > 0 ? t('notifications.left_folder', { count: leave.length, folder: leftFolder ?? '' }) : undefined;
  const undoAction = undoMoveAction(get, client, restore, undo, undefined, o.reopen);
  o.beforeDelete?.();
  const listedBefore = new Set(get().emails.map(emailKeyFor));
  const recoverable = [...trash, ...leave];
  const recoverableKeys = recoverable.map(emailKeyFor).filter((key) => listedBefore.has(key));
  let notDeleted: { count: number; reason: string } | null = null;
  let succeededUndo: ReturnType<typeof undoMoveAction> | undefined;
  // With `destroyed` messages destroyed: those are counted one by one when some of them stayed or were gone.
  const successTitle = (destroyed: number) => (destroyed > 0 && trash.length > 0 && leave.length > 0
    ? t('notifications.deleted_mixed_all', { forever: destroyed, trash: trash.length, leave: leave.length, folder: leftFolder ?? '' })
    : destroyed > 0 && trash.length > 0
      ? t('notifications.deleted_mixed', { forever: destroyed, trash: trash.length })
      : destroyed > 0 && leave.length > 0
        ? t('notifications.deleted_mixed_forever_leave', { forever: destroyed, leave: leave.length, folder: leftFolder ?? '' })
        : trash.length > 0 && leave.length > 0
          ? t('notifications.deleted_mixed_trash_leave', { trash: trash.length, leave: leave.length, folder: leftFolder ?? '' })
          : destroyed === 0 && trash.length === 0 && removed
            ? removed
            : destroyed === going.length
              ? batchToastTitle(t, destroyed > 0 ? 'delete' : 'trash', rows, disableThreading)
              : batchToastTitle(t, 'delete', destroyed + trash.length, true));
  const outcome = {
    success: successTitle(going.length),
    successMessage: more,
    error: t('notifications.error_deleting'),
    undo: undoAction,
    failure: () => forever.failure,
  };
  /** A notice of its own tells of the failure. */
  const noticeGiven = () => {
    if (get().error === forever.failure) set({ error: null });
    forever.failure = undefined;
  };
  // Named, unless they are what is ticked: then the ticks go with them.
  const ticked = get().selectedEmailKeys;
  const isTicked = !named && ticked.size === now.keys.size && [...ticked].every((key) => now.keys.has(key));
  await runBatchEmailAction(get, set, async () => {
    const done = await get().batchDelete(client, isTicked ? undefined : now.keys, forever, ...(o.forGood ? [true] : []));
    const { emails: listed } = get();
    const error = forever.failure;
    const [destroyed, stayed, gone] = [forever.destroyed.length, forever.moved.length, forever.gone.length];
    if (done && stayed + gone > 0) {
      const kept = stayed > 0 ? t('notifications.some_not_deleted', { count: stayed }) : undefined;
      if (destroyed + recoverable.length === 0) {
        toast.info(now.messages.length === 1 && kept ? t('pwaWindows.message_moved') : kept ?? t('deep_link.message_not_found'));
        return false;
      }
      outcome.success = successTitle(destroyed);
      outcome.successMessage = [more, kept].filter(Boolean).join(' ') || undefined;
    }
    // Part of what was to be destroyed was not: nothing else was tried then (batchDelete).
    if (!done && error && destroyed + stayed > 0 && destroyed + stayed + gone < going.length) {
      const said = destroyed > 0 ? `${t('notifications.emails_deleted', { count: destroyed })}. ${error}` : error;
      toast.error(t('notifications.some_not_deleted', { count: now.messages.length - destroyed - gone }), said);
      noticeGiven();
      return false;
    }
    if (done || !error || recoverableKeys.length === 0) return done;
    const listedNow = new Set(listed.map(emailKeyFor));
    const left = recoverableKeys.filter((key) => listedNow.has(key)).length;
    if (left === 0 || left === recoverableKeys.length) return done;
    notDeleted = { count: left + stayed, reason: error };
    const goneRecoverable = recoverable.filter((m) => !listedNow.has(emailKeyFor(m)));
    succeededUndo = goneRecoverable.length > 0
      ? undoMoveAction(get, client, restoreBatchesFor(get, goneRecoverable, client), undo, undefined, o.reopen)
      : undefined;
    noticeGiven();
    return false;
  }, outcome);
  const partial = notDeleted as { count: number; reason: string } | null;
  if (partial) reportRefusal(partial, succeededUndo ?? undoAction, t);
  return true;
}

/** How long the server's own words may be in a toast. */
const SERVER_TEXT_LIMIT = 150;

/**
 * Some messages stayed: an error toast with how many, why, and Undo for
 * those that went. The server's words are marked as its answer and cut to
 * one short line (a hostile or broken server writes what it likes); the
 * whole text goes to the console for support.
 */
function reportRefusal(partial: { count: number; reason: string }, undo: ReturnType<typeof undoMoveAction>, t: Translate): void {
  const title = t('notifications.some_not_deleted', { count: partial.count });
  let message: string;
  if (partial.reason === TRASH_MISSING) message = t('notifications.delete_trash_missing');
  else if (partial.reason === REFUSED_WITHOUT_REASON) message = t('notifications.delete_refused');
  else {
    console.warn('The server refused to delete some messages:', partial.reason);
    const line = partial.reason.replace(/\s+/g, ' ').trim();
    const reason = line.length > SERVER_TEXT_LIMIT ? `${line.slice(0, SERVER_TEXT_LIMIT - 1).trimEnd()}…` : line;
    message = t('notifications.server_said', { reason });
  }
  if (undo) recordUndo(title, undo.onClick, undo.keys);
  toast.error(title, { message, action: undo ? { label: undo.label, onClick: undo.onClick } : undefined });
}
