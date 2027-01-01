import { useAuthStore } from '@/stores/auth-store';
import { noteDraftsDeleted } from './deleted-drafts';

/**
 * Deletes a draft the composer saved, when its Discard's Undo is over.
 *
 * Through the login the draft was saved with, as a send is (#461), and in the
 * account it lives in: a draft back from an undone group send is in the
 * group's Drafts, and the own account may hold another message under the same
 * id. Never through another login, also not once that one is gone: the id
 * names another message there (as removeDraftVersion). `signedOut` runs then,
 * and nothing is deleted. A failed delete is only logged: the draft stays, as
 * it does when the id isn't that draft (JMAPClient.isDraftVersion). `kept` says so.
 */
export async function discardSavedDraft(
  draftId: string,
  draft: { accountId?: string; localAccountId?: string; blobId?: string } | undefined,
  signedOut: () => void,
  kept: () => void,
): Promise<void> {
  // Without its login nothing says where it is: it stays.
  if (!draft?.localAccountId) {
    kept();
    return;
  }
  const draftClient = useAuthStore.getState().getClientForAccount(draft.localAccountId);
  if (!draftClient) {
    signedOut();
    return;
  }
  try {
    if (!(await draftClient.removeDraftVersion(draftId, draft.accountId, draft.blobId))) {
      kept();
      return;
    }
    noteDraftsDeleted({ ids: [draftId], accountId: draft.accountId, localAccountId: draft.localAccountId });
  } catch (error) {
    console.error('Failed to discard draft:', error);
    kept();
  }
}
