import type { AccountEntry } from '@/stores/account-store';
import { mainWindowStorage } from '@/lib/popout/window-role';

/**
 * Who signed in to each cookie slot last. Only a sign-in and a sign-out write
 * it, so unlike the stored account list it never holds an old tab's view
 * (stores/auth/session-ownership.ts). No credentials, but the ids are
 * addresses: a full sign-out removes it (lib/sign-out-cleanup.ts), a wipe of
 * one account that account's entry (lib/offline/device-wipe.ts).
 */
export const SLOT_SIGN_INS_KEY = 'account-sign-ins';

export type SlotHolder = Pick<AccountEntry, 'id' | 'cookieSlot' | 'awaitingSignIn'>
  & Partial<Pick<AccountEntry, 'serverUrl' | 'username' | 'authMode' | 'rememberMe' | 'providerSession' | 'signedInAt' | 'signInId' | 'impersonated'>>;

/** The well-formed entries of a stored list; null when it is none. */
export function slotHolders(entries: unknown): SlotHolder[] | null {
  if (!Array.isArray(entries)) return null;
  return entries.filter((entry): entry is SlotHolder => !!entry && typeof entry === 'object'
    && typeof (entry as SlotHolder).id === 'string' && typeof (entry as SlotHolder).cookieSlot === 'number');
}

/** Empty for sign-ins from before the record was kept: the stored list decides then. */
export function slotSignIns(): SlotHolder[] {
  try {
    return slotHolders(JSON.parse(mainWindowStorage().getItem(SLOT_SIGN_INS_KEY) ?? '[]')) ?? [];
  } catch {
    return [];
  }
}

/** Where the account store keeps its list (stores/account-store.ts). */
const ACCOUNT_LIST_KEY = 'account-registry';

/**
 * The account list as stored. Every tab writes what it changes there and none
 * reads it back while it runs: what another tab did since this page loaded
 * shows only here. Null when there is none or it can't be read; the caller then goes
 * by the list in memory.
 */
export function storedAccounts(): SlotHolder[] | null {
  try {
    const raw = mainWindowStorage().getItem(ACCOUNT_LIST_KEY);
    if (!raw) return null;
    return slotHolders((JSON.parse(raw) as { state?: { accounts?: unknown } } | null)?.state?.accounts);
  } catch {
    return null;
  }
}

function write(entries: SlotHolder[]): void {
  try {
    if (entries.length > 0) mainWindowStorage().setItem(SLOT_SIGN_INS_KEY, JSON.stringify(entries));
    else mainWindowStorage().removeItem(SLOT_SIGN_INS_KEY);
  } catch {
    /* no storage: the account list isn't shared between tabs either */
  }
}

/** Replaces what the account's and the slot's last sign-in was. */
export function writeSlotSignIn(signIn: SlotHolder): void {
  write([...slotSignIns().filter((entry) => entry.id !== signIn.id && entry.cookieSlot !== signIn.cookieSlot), signIn]);
}

/** Calls the listener with each account whose sign-in another window ended, or replaced with another account's. */
export function onSignInGoneElsewhere(listener: (accountId: string) => void): () => void {
  const idsOf = (value: string | null): string[] => {
    try {
      return slotHolders(JSON.parse(value ?? '[]'))?.map((entry) => entry.id) ?? [];
    } catch {
      return [];
    }
  };
  const onStorage = (event: StorageEvent) => {
    if (event.key !== SLOT_SIGN_INS_KEY) return;
    const left = idsOf(event.newValue);
    for (const id of idsOf(event.oldValue)) if (!left.includes(id)) listener(id);
  };
  window.addEventListener('storage', onStorage);
  return () => window.removeEventListener('storage', onStorage);
}

export function forgetSlotSignIn(accountId: string): void {
  const entries = slotSignIns();
  if (entries.some((entry) => entry.id === accountId)) write(entries.filter((entry) => entry.id !== accountId));
}
