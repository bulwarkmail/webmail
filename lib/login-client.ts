import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

/**
 * The client of `login`, never another login's: ids name other messages and
 * folders there. Undefined while that login has none.
 */
export function loginClientOf(login: string): IJMAPClient | undefined {
  const auth = useAuthStore.getState();
  return auth.getClientForAccount(login) ?? (login === auth.activeAccountId ? auth.client ?? undefined : undefined);
}

/**
 * The client a thing that names its login (a draft, a send, a message's
 * source) goes through: that login's (loginClientOf), or `fallback` when it
 * names none.
 */
export function clientForLogin<T extends IJMAPClient | null | undefined>(
  login: string | null | undefined,
  fallback: T,
): IJMAPClient | undefined | T {
  return login ? loginClientOf(login) : fallback;
}

/**
 * Whether `login` is signed in here: not removed, and not waiting for a new
 * sign-in. The account list says so: a sign-out takes a login off it a moment
 * before another one becomes the active one. Without a list (demo mode has
 * none) the active login is the one that is here.
 */
export function loginIsHere(login: string): boolean {
  const { accounts, getAccountById } = useAccountStore.getState();
  const entry = getAccountById(login);
  if (entry) return !entry.awaitingSignIn;
  return login === useAuthStore.getState().activeAccountId && accounts.length === 0;
}

/** Whether `login` is another signed-in account than the active one. */
export function isOtherAccount(login: string | null | undefined): login is string {
  const auth = useAuthStore.getState();
  return !!login && login !== auth.activeAccountId && !!auth.getClientForAccount?.(login);
}
