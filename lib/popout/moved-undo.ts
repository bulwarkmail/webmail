import { toastWithUndo, undoLabels, undoMoveAction } from '@/lib/email-action-toast';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useAuthStore } from '@/stores/auth-store';
import type { EmailRestoreBatch } from '@/stores/email/types';
import { announceMovedToMainWindow, type PopoutMovedNotice } from './channel';
import { useEmailStore } from '@/stores/email-store';

type MoveKind = PopoutMovedNotice['kind'];
type Translate = (key: string, values?: Record<string, string | number>) => string;

/**
 * The toast's title for each kind, the main window's words (mail-18):
 * "Archived", "Moved to Trash", "Removed from {folder}" when a message only
 * left Trash/Junk (#2174), and "Email deleted" only for a delete for good,
 * which has nothing to restore.
 */
function movedTitle(kind: MoveKind, hasRestore: boolean, t: Translate, leftFolder?: string): string {
  if (kind === 'archive') return t('mail_list_extra.archived');
  if (kind === 'delete') {
    if (leftFolder) return t('notifications.left_folder', { count: 1, folder: leftFolder });
    return t(hasRestore ? 'mail_list_extra.moved_to_trash' : 'notifications.email_deleted');
  }
  return t('notifications.email_moved');
}

/** `t` of the `notifications` namespace, for the Undo labels. */
const notificationsOf = (t: Translate): Translate => (key, values) => t(`notifications.${key}`, values);

/** A move this window made, with logins in place of clients, so another window can undo it. */
export function movedNotice(kind: MoveKind, batches: EmailRestoreBatch[] | null, options?: { leftFolder?: string }): PopoutMovedNotice {
  const auth = useAuthStore.getState();
  const clients = [...auth.getAllConnectedClients()];
  return {
    kind,
    batches: (batches ?? []).map((batch) => ({
      login: clients.find(([, client]) => client === batch.client)?.[0]
        ?? (batch.client === auth.client ? auth.activeAccountId : null),
      accountId: batch.accountId,
      points: batch.points,
    })),
    ...(options?.leftFolder ? { leftFolder: options.leftFolder } : {}),
  };
}

/**
 * A notice's restore batches, each through this window's client of the login
 * it names. A batch whose login has no client here, or that names none, is
 * not restored: through any other login its message and folder ids name
 * other messages and folders.
 */
export function restoreBatchesFromNotice(notice: PopoutMovedNotice): EmailRestoreBatch[] {
  const auth = useAuthStore.getState();
  return notice.batches.flatMap((batch) => {
    const client = batch.login
      ? auth.getClientForAccount(batch.login) ?? (batch.login === auth.activeAccountId ? auth.client : null)
      : null;
    return client && batch.points.length > 0 ? [{ client, accountId: batch.accountId, points: batch.points }] : [];
  });
}

/**
 * The toast with Undo after a message view archived, deleted or moved its
 * message. A message window closes right after, and its toast would go with
 * it: there the main window shows the toast and keeps the Undo, so Ctrl+Z in
 * the main window reaches it. With no main window to take it, this one does.
 */
export async function offerMoveUndo(
  kind: MoveKind,
  client: IJMAPClient | null | undefined,
  restore: EmailRestoreBatch[] | null,
  t: Translate,
  inOwnWindow: boolean,
  options?: { leftFolder?: string },
): Promise<void> {
  if (inOwnWindow && (await announceMovedToMainWindow(movedNotice(kind, restore, options)))) return;
  toastWithUndo(movedTitle(kind, !!restore?.length, t, options?.leftFolder), undoMoveAction(useEmailStore.getState, client, restore, undoLabels(notificationsOf(t))));
}

/** The main window's side of offerMoveUndo. `t` is the root translator, as there. */
export function takeOverMoved(notice: PopoutMovedNotice, t: Translate): void {
  const batches = restoreBatchesFromNotice(notice);
  toastWithUndo(movedTitle(notice.kind, notice.batches.length > 0, t, notice.leftFolder), undoMoveAction(useEmailStore.getState, useAuthStore.getState().client, batches, undoLabels(notificationsOf(t))));
}
