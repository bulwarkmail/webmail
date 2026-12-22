/**
 * Drafts deleted in this window, whichever way: the composer's bin once its Undo
 * is over, a pop-out composer's bin, the list's Delete. The "Continue draft" bar
 * listens, so it never stands for a draft that is gone.
 */

export interface DeletedDrafts {
  ids: readonly string[];
  /** The JMAP account they were in, when the deleting side knows it. */
  accountId?: string;
  /** The login they were deleted through, when the deleting side knows it. */
  localAccountId?: string;
}

const listeners = new Set<(deleted: DeletedDrafts) => void>();

export function noteDraftsDeleted(deleted: DeletedDrafts): void {
  if (deleted.ids.length === 0) return;
  for (const listener of [...listeners]) listener(deleted);
}

/** Calls `listener` after each delete. Returns the unsubscribe. */
export function onDraftsDeleted(listener: (deleted: DeletedDrafts) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/**
 * Whether `deleted` took the draft `draftId` in that account and login. A side
 * either of them doesn't name counts as the same: the list's Delete knows ids only.
 */
export function draftWasDeleted(
  deleted: DeletedDrafts,
  draft: { draftId?: string | null; draftAccountId?: string; draftLocalAccountId?: string },
): boolean {
  if (!draft.draftId || !deleted.ids.includes(draft.draftId)) return false;
  if (deleted.accountId && draft.draftAccountId && deleted.accountId !== draft.draftAccountId) return false;
  if (deleted.localAccountId && draft.draftLocalAccountId && deleted.localAccountId !== draft.draftLocalAccountId) return false;
  return true;
}
