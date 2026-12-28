/**
 * For a dialog or hook that keeps something of the active login. No imports,
 * so anything can register here without pulling the stores in.
 */

const clearers = new Set<() => void>();

/** `clear` runs whenever the account changes or signs out (clearAllStores in lib/account-state-manager.ts). */
export function onAccountChange(clear: () => void): void {
  clearers.add(clear);
}

export function clearForAccountChange(): void {
  for (const clear of clearers) clear();
}
