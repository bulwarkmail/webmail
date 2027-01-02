import { evictAccount } from '@/lib/account-state-manager';
import { flushComposers } from '@/lib/compose-flush-registry';
import { forgetOwnTags } from '@/lib/own-tags-storage';
import { forgetPreferredIdentityOfAccount } from '@/stores/identity-preference';
import { forgetPrincipals } from '@/lib/delegation/known-principals';
import { isPopoutWindow } from '@/lib/popout/window-role';
import { useAccountStore } from '@/stores/account-store';
import { slotSignIns } from '@/lib/auth/slot-sign-ins';
import { forgetLoginRows } from './account-eviction';
import { EXPIRY_DRAFT_FLUSH_MS } from './client-events';
import { clients } from './connected-clients';
import { clearRefreshTimer } from './refresh-schedule';
import { storedAsAwaitingSignIn } from './session-ownership';
import { notifySignInAgain, startPageAgain } from './token-refresh';
import type { AuthGet, AuthSet } from './types';

/** The other window writes the account list right after its record of the sign-in. */
const LIST_WRITTEN_MS = 1000;

/** The accounts being left, and whether only a refused slot says so. */
const leaving = new Map<string, boolean>();

/**
 * Another window signed `accountId` out: this one leaves it too. Its open messages are
 * saved first, and it stays, saying so, when that fails. Shown here, another connected
 * account comes to the front, or the page starts again from the stored list. Nothing of
 * the slot is cleared: it can be somebody else's by now.
 */
export async function leaveSignedOutElsewhere(set: AuthSet, get: AuthGet, accountId: string, { slotRefused = false } = {}): Promise<void> {
  // A pop-out closes by itself (components/popout/popout-shell.tsx).
  if (isPopoutWindow()) return;
  if (leaving.has(accountId)) {
    // The sign-out itself, heard after the refusal it caused.
    if (!slotRefused) leaving.set(accountId, false);
    return;
  }
  const here = () => useAccountStore.getState().getAccountById(accountId);
  const signedIn = () => slotSignIns().some((entry) => entry.id === accountId);
  if (!here() || !clients.has(accountId)) return;
  leaving.set(accountId, slotRefused);
  try {
    await new Promise((resolve) => { setTimeout(resolve, LIST_WRITTEN_MS); });
    // Signed in again meanwhile, or everyone signed out and the page is leaving.
    if (signedIn() || !here() || !get().isAuthenticated) return;
    const saved = await flushComposers(EXPIRY_DRAFT_FLUSH_MS).catch(() => null);
    if (!saved || saved.failed > 0 || saved.timedOut) {
      notifySignInAgain();
      return;
    }
    if (get().activeAccountId === accountId) {
      const next = useAccountStore.getState().accounts.find((account) => account.id !== accountId && !account.awaitingSignIn && clients.has(account.id));
      if (next) await get().switchAccount(next.id);
    }
    const account = here();
    if (!account || signedIn()) return;
    // The other window took them out, and this one can have written since.
    if (!storedAsAwaitingSignIn(accountId)) forgetOwnTags(accountId, { keepUnsent: true });
    forgetPreferredIdentityOfAccount(accountId);
    if (get().activeAccountId === accountId) {
      await startPageAgain(get, account, { slotRefused: leaving.get(accountId) });
      return;
    }
    clearRefreshTimer(accountId);
    clients.get(accountId)?.disconnect();
    clients.delete(accountId);
    evictAccount(accountId);
    forgetLoginRows(set, accountId, get().client);
    forgetPrincipals(accountId);
    const { updateAccount, removeAccount } = useAccountStore.getState();
    if (storedAsAwaitingSignIn(accountId)) updateAccount(accountId, { awaitingSignIn: true, isConnected: false, hasError: false, errorMessage: undefined });
    // What the device keeps of it was the other window's to remove.
    else removeAccount(accountId, 'wiped');
  } finally {
    leaving.delete(accountId);
  }
}

/** This app's server says a slot holds another account than this window has there. */
export async function leaveLostSlot(set: AuthSet, get: AuthGet, slot: number): Promise<void> {
  const account = useAccountStore.getState().accounts.find((entry) => entry.cookieSlot === slot && !entry.awaitingSignIn);
  if (account) await leaveSignedOutElsewhere(set, get, account.id, { slotRefused: true });
}
