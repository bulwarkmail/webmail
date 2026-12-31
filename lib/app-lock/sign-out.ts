/**
 * The sign-out's side of the lock, and what a forgotten PIN leaves to do. Apart from
 * controller.ts because lib/sign-out-cleanup.ts is in every page's bundle and is imported
 * by what the controller imports.
 */

import { getDesktopBridge } from '@/lib/desktop/bridge';
import { writeAppLockFile } from './state';
import { deleteVault } from './vault';
import { hasStoredFlag, storeFlag } from '@/lib/stored-record';

/** The next login has to be a real one. See `requireFreshLogin`. */
export const FRESH_LOGIN_KEY = 'bulwark-fresh-login';

/** What shows main the tab really holds the key, in this tab's memory for as long as it does. */
let heldProof: Uint8Array | null = null;

export function rememberMainProof(proof: Uint8Array | null): void {
  heldProof = proof;
}

/**
 * Nobody is left to lock for. The tab with the key shows main its proof. Any other tab has
 * none, and main asks the user natively: a word from a page can't take a lock away.
 */
export async function forgetAppLockAtSignOut(): Promise<void> {
  const gone = deleteVault();
  writeAppLockFile({ on: false, locked: false });
  const proof = heldProof;
  heldProof = null;
  void getDesktopBridge()?.appLock?.forget(proof ?? undefined).catch(() => false);
  await gone;
}

/**
 * A forgotten PIN leaves the identity provider's session open: ending it takes the server
 * and a page of the provider's, and it isn't only this app's to end. So anyone at this
 * device could walk back in through it with no PIN and no password. The next login asks
 * the provider for a real one (`prompt=login`, in the flows that go through it). A provider
 * may ignore that, and the settings text doesn't promise more than asking. So does a
 * sign-out whose request to end that session got no answer.
 */
export function requireFreshLogin(): void {
  storeFlag(FRESH_LOGIN_KEY, true);
}

export function freshLoginRequired(): boolean {
  return hasStoredFlag(FRESH_LOGIN_KEY);
}

/** Somebody signed in through the provider. A password sign-in leaves its session as it is. */
export function freshLoginDone(): void {
  storeFlag(FRESH_LOGIN_KEY, false);
}
