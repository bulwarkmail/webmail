// Which account the local settings mirror, and whose settings load from
// the server has finished in this page.

// settings-storage is one store for the whole browser. This key names the
// account whose server copy it currently mirrors, so a different account
// signing in can tell the local settings are not its own (#1185). Unset in
// browsers that never synced, where the local settings are the user's own
// device settings and the first sign-in adopts them.
const SETTINGS_OWNER_KEY = 'settings-sync-owner';

// Accounts whose settings load from the server has finished (with or
// without a copy) since this page loaded.
const settledLoads = new Set<string>();

/** Whether this account's settings load has finished in this page. */
export function isSettingsLoadSettled(accountId: string): boolean {
  return settledLoads.has(accountId);
}

const settledListeners = new Set<(accountId: string) => void>();

/** Called whenever an account's settings load finishes (with or without a copy). */
export function onSettingsLoadSettled(listener: (accountId: string) => void): () => void {
  settledListeners.add(listener);
  return () => settledListeners.delete(listener);
}

/** The account whose server copy the local settings (and template list) mirror; null if none. */
export function readSettingsOwner(): string | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage.getItem(SETTINGS_OWNER_KEY);
  } catch {
    return null;
  }
}

export function writeSettingsOwner(accountId: string | null): void {
  try {
    if (typeof window === 'undefined') return;
    if (accountId) window.localStorage.setItem(SETTINGS_OWNER_KEY, accountId);
    else window.localStorage.removeItem(SETTINGS_OWNER_KEY);
  } catch {
    /* storage unavailable */
  }
}

/** The settings load of this account finished, with or without a copy. */
export function settleSettingsLoad(accountId: string): void {
  settledLoads.add(accountId);
  for (const listener of settledListeners) listener(accountId);
}
