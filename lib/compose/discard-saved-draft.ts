import { useAuthStore } from '@/stores/auth-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { noteDraftsDeleted } from './deleted-drafts';

/**
 * Deletes a draft the composer saved, when its Discard's Undo is over.
 *
 * Through the login the draft was saved with, as a send is (#461), and in the
 * account it lives in: a draft back from an undone group send is in the
 * group's Drafts, and the own account may hold another message under the same
 * id. Never through another login, also not once that one is gone: the id
 * names another message there (as removeDraftVersion). `signedOut` runs then,
 * and nothing is deleted. A failed delete is only logged: the draft stays.
 */
export async function discardSavedDraft(
  draftId: string,
  draft: { accountId?: string; localAccountId?: string } | undefined,
  client: IJMAPClient,
  signedOut: () => void,
): Promise<void> {
  const draftClient = draft?.localAccountId
    ? useAuthStore.getState().getClientForAccount(draft.localAccountId)
    : client;
  if (!draftClient) {
    signedOut();
    return;
  }
  try {
    await draftClient.deleteEmail(draftId, draft?.accountId);
    noteDraftsDeleted({ ids: [draftId], accountId: draft?.accountId, localAccountId: draft?.localAccountId });
  } catch (error) {
    console.error('Failed to discard draft:', error);
  }
}
