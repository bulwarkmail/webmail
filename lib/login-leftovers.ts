import { forgetFileLists } from '@/lib/files-login-lists';
import { forgetTrashOrigins } from '@/lib/trash-origin';

/**
 * What this browser's storage holds of one login beyond the stores: it goes
 * when that login signs out and others stay. A full sign-out and a device wipe
 * take whole keys instead (lib/sign-out-cleanup.ts, lib/offline/device-wipe.ts).
 */
export function forgetLoginLeftovers(accountId: string): void {
  forgetFileLists(accountId);
  forgetTrashOrigins(accountId);
}
