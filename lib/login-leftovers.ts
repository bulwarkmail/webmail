import { FAVORITES_BY_LOGIN_KEY, MIGRATED_BY_LOGIN_KEY, RECENT_BY_LOGIN_KEY, forgetFileLists } from '@/lib/files-login-lists';
import { forgetMailSnapshot } from '@/lib/offline/state';
import { TRASH_ORIGINS_KEY, forgetTrashOrigins } from '@/lib/trash-origin';

/**
 * What browser storage holds under these keys names the login each entry is
 * of: a sign-out or a wipe of one login takes its own and leaves the others'.
 */
export const KEYS_BY_LOGIN = [FAVORITES_BY_LOGIN_KEY, RECENT_BY_LOGIN_KEY, MIGRATED_BY_LOGIN_KEY, TRASH_ORIGINS_KEY];

/** Takes a login's entries out of them, and the list kept for the next start if it is this login's. */
export function forgetLoginLeftovers(accountId: string): void {
  forgetMailSnapshot(accountId);
  forgetFileLists(accountId);
  forgetTrashOrigins(accountId);
}

/** A login that signs out leaves no templates its server has; unsent ones wait for its next sign-in. */
export function forgetSignedOutTemplates(accountId: string): void {
  void import('@/stores/account-templates-store')
    .then(({ useAccountTemplatesStore }) => useAccountTemplatesStore.getState().forgetServerCopies(accountId))
    .catch(() => {});
}
