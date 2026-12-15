import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { confirmConversationRemoval, confirmMailRemoval, type ConfirmFn, type RemovalConfirmT } from "@/lib/mail-removal-confirm";
import { runBatchEmailAction, undoMoveAction, type UndoLabels } from "@/lib/email-action-toast";
import { batchToastTitle, selectionRowCount } from "@/lib/selection-toast";
import { emailKeyFor } from "@/lib/thread-utils";
import { useEmailStore } from "@/stores/email-store";
import { useSettingsStore } from "@/stores/settings-store";
import { REFUSED_WITHOUT_REASON, TRASH_MISSING, deleteDestroys } from "@/stores/email/deletes";
import { recordUndo } from "@/lib/undo-history";
import { toast } from "@/stores/toast-store";
import { resolveSelectedEmails } from "@/stores/email/source-batches";
import { restoreBatchesFor } from "@/stores/email/restore-points";
import { ruleKeys } from "@/stores/email/row-where";

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** What deleting these messages does to each: destroyed, or moved to the Trash (deleteDestroys). */
export function deletePlan(messages: Email[], client: IJMAPClient): { forever: Email[]; trash: Email[] } {
  const forever: Email[] = [];
  const trash: Email[] = [];
  for (const message of messages) (deleteDestroys(message, client) ? forever : trash).push(message);
  return { forever, trash };
}

/**
 * The question before a delete, by what it does to each message: messages
 * destroyed are always asked about, with their count, and with the count
 * moved to the Trash when the set holds both; a move to the Trash only as
 * the settings say. `oneConversation`: one conversation row's messages,
 * asked about as that conversation, never with the batch question.
 */
async function confirmDelete(o: {
  forever: number; trash: number; oneConversation: boolean; more?: string;
  confirm: ConfirmFn; t: Translate; tRemove: RemovalConfirmT;
}): Promise<boolean> {
  const { forever, trash, oneConversation, more, confirm, t, tRemove } = o;
  if (forever > 0) {
    const title = trash > 0
      ? (oneConversation ? t('remove_questions.delete_conversation_title') : t('remove_questions.delete_confirm_title'))
      : (oneConversation ? t('remove_questions.delete_conversation_forever_title') : t('remove_questions.delete_forever_batch_title', { count: forever }));
    const message = trash > 0
      ? t('remove_questions.delete_mixed_message', { forever, trash })
      : (oneConversation ? t('remove_questions.delete_conversation_forever_message', { count: forever }) : t('remove_questions.delete_forever_batch_message', { count: forever }));
    return confirm({ title, message: [message, more].filter(Boolean).join(' '), confirmText: t('reader_actions.delete_forever'), variant: 'destructive' });
  }
  if (oneConversation) return confirmConversationRemoval('delete', confirm, tRemove, more);
  if (!useSettingsStore.getState().confirmBulkDelete) return confirmMailRemoval('delete', trash, confirm, tRemove);
  return confirm({
    title: t('remove_questions.delete_confirm_title'),
    message: t('remove_questions.delete_confirm_message', { count: trash }),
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
 * False when the user said no.
 */
export async function deleteMessages(o: {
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
}): Promise<boolean> {
  const { client, oneConversation = false, confirm, t, tRemove, undo, disableThreading } = o;
  const state = useEmailStore.getState();
  // The ticks as the conversation rule lets Delete take them (ruleKeys).
  const named = o.keys ?? ruleKeys(client, 'delete');
  const keys = named ?? state.selectedEmailKeys;
  if (keys.size === 0) {
    toast.info(t('notifications.row_only_drafts', { count: state.selectedEmailKeys.size }));
    return false;
  }
  const messages = resolveSelectedEmails({ ...state, selectedEmailKeys: keys });
  const { forever, trash } = deletePlan(messages, client);
  const more = o.sentCopies ? tRemove('includes_sent', { count: o.sentCopies }) : undefined;
  if (!(await confirmDelete({ forever: forever.length, trash: trash.length + (keys.size - messages.length), oneConversation, more, confirm, t, tRemove }))) return false;
  const rows = selectionRowCount(messages, keys.size, disableThreading);
  const restore = trash.length > 0 ? restoreBatchesFor(trash, client) : null;
  const undoAction = undoMoveAction(client, restore, undo, undefined, o.reopen);
  o.beforeDelete?.();
  const listedBefore = new Set(useEmailStore.getState().emails.map(emailKeyFor));
  const trashKeys = trash.map(emailKeyFor).filter((key) => listedBefore.has(key));
  let notDeleted: { count: number; reason: string } | null = null;
  await runBatchEmailAction(async () => {
    // Decided again by where each message is now; destroyed only when the
    // question said so (`forever`).
    const done = await useEmailStore.getState().batchDelete(client, named, new Set(forever.map(emailKeyFor)));
    const { emails: listed, error } = useEmailStore.getState();
    if (done || !error || trashKeys.length === 0) return done;
    const listedNow = new Set(listed.map(emailKeyFor));
    const left = trashKeys.filter((key) => listedNow.has(key)).length;
    if (left === 0 || left === trashKeys.length) return done;
    notDeleted = { count: left, reason: error };
    useEmailStore.setState({ error: null });
    return false;
  }, {
    success: forever.length > 0 && trash.length > 0
      ? t('notifications.deleted_mixed', { forever: forever.length, trash: trash.length })
      : batchToastTitle(t, forever.length > 0 ? 'delete' : 'trash', rows, disableThreading),
    successMessage: more,
    error: t('notifications.error_deleting'),
    undo: undoAction,
  });
  const partial = notDeleted as { count: number; reason: string } | null;
  if (partial) reportRefusal(partial, undoAction, t);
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
