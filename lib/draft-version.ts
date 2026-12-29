import type { DraftSource } from '@/lib/draft-source';
import { blobIdOf, isStandInId } from '@/lib/jmap/stand-in-ids';
import { useAuthStore } from '@/stores/auth-store';
import { toast } from '@/stores/toast-store';

/**
 * A saved draft as it was when it was read or saved: the login and JMAP account
 * that held it, its id there, and its blob id, which stays with the message. An
 * id alone doesn't say what to remove. A draft made on this device (a stand-in
 * id) has no blob id yet.
 */
export interface DraftVersion {
  localAccountId: string;
  accountId: string;
  id: string;
  blobId?: string;
}

/**
 * The version `draft` is, read or saved at `place`; without an account there,
 * in the login's own one. Undefined when something of it isn't known: a draft
 * without a version is never removed.
 */
export function draftVersionOf(draft: { id: string; blobId?: string }, place: DraftSource): DraftVersion | undefined {
  const { localAccountId } = place;
  const blobId = blobIdOf(draft);
  if (!localAccountId || (!blobId && !isStandInId(draft.id))) return undefined;
  const accountId = place.accountId ?? useAuthStore.getState().getClientForAccount(localAccountId)?.getAccountId();
  return accountId ? { localAccountId, accountId, id: draft.id, blobId } : undefined;
}

/**
 * Destroys a draft version through its own login, and only while it is that
 * draft (JMAPClient.removeDraftVersion). False when it stays.
 */
export async function removeDraftVersion(version: DraftVersion | undefined): Promise<boolean> {
  const client = version && useAuthStore.getState().getClientForAccount(version.localAccountId);
  return client ? client.removeDraftVersion(version) : false;
}

type Say = (key: 'email_composer.discard_signed_out' | 'email_composer.draft_saved' | 'notifications.error_deleting') => string;

/** Discard didn't remove the draft. */
export function sayDraftStays(t: Say): void {
  toast.error(t('notifications.error_deleting'), { message: t('email_composer.draft_saved') });
}

/** Discard, as every host of the composer does it. A draft that stays is said to. */
export async function discardDraftVersion(version: DraftVersion | undefined, t: Say): Promise<void> {
  if (version && !useAuthStore.getState().getClientForAccount(version.localAccountId)) {
    toast.error(t('email_composer.discard_signed_out'));
  } else if (!(await removeDraftVersion(version))) {
    sayDraftStays(t);
  }
}
