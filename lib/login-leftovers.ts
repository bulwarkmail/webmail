import { FAVORITES_BY_LOGIN_KEY, MIGRATED_BY_LOGIN_KEY, RECENT_BY_LOGIN_KEY, forgetFileLists } from '@/lib/files-login-lists';
import { forgetMailSnapshot, forgetStoreOwners, readEnabled } from '@/lib/offline/state';
import { forgetMailViewShape } from '@/lib/boot-skeleton/hints';
import { forgetMailTracesOf } from '@/lib/mail-traces';
import { OWN_TAGS_KEY, forgetOwnTags } from '@/lib/own-tags-storage';
import { TRASH_ORIGINS_KEY, forgetTrashOrigins } from '@/lib/trash-origin';

/**
 * What browser storage holds under these keys names the login each entry is
 * of: a sign-out or a wipe of one login takes its own and leaves the others'.
 */
export const KEYS_BY_LOGIN = [FAVORITES_BY_LOGIN_KEY, RECENT_BY_LOGIN_KEY, MIGRATED_BY_LOGIN_KEY, TRASH_ORIGINS_KEY, OWN_TAGS_KEY];

/** Takes a login's entries out of them, and the list kept for the next start if it is this login's. */
export function forgetLoginLeftovers(accountId: string): void {
  forgetMailSnapshot(accountId);
  forgetFileLists(accountId);
  forgetTrashOrigins(accountId);
  forgetMailTracesOf(accountId);
  forgetMailViewShape();
  // As long as its mail is still on the device, the next sign-in under this address is compared with it.
  if (!readEnabled().includes(accountId)) forgetStoreOwners((account) => account === accountId);
}

/** A login that signs out leaves no templates and tags its server has; unsent ones wait for its next sign-in. */
export function forgetSignedOutCopies(accountId: string): void {
  forgetOwnTags(accountId, { keepUnsent: true });
  void import('@/stores/account-templates-store')
    .then(({ useAccountTemplatesStore }) => useAccountTemplatesStore.getState().forgetServerCopies(accountId))
    .catch(() => {});
}
