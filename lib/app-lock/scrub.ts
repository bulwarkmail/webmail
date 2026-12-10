/**
 * What the app keeps in plain browser storage that names mail. A lock must not leave
 * it readable, so it goes before the lock screen comes up. Text that could not be saved
 * anywhere else is sealed first (see lib/app-lock/vault.ts).
 */

import { sealingNow, waitForSealing } from './sealing-code';
import { isVaultBusy } from './vault-lock';
import { APP_LOCK_HOLDER, isAppLockedNow, readAppLockFile } from './state';
import { openSealedLocal, sealDraft, sealLocal } from './vault';

/**
 * Subjects and senders: a list snapshot for a fast start, and the Pro tabs' names. And which
 * opened messages passed the sender check (lib/receipt-answers.ts), by login, account and blob id.
 */
const LOCAL_KEYS = ['email-snapshot', 'pro-tabs', 'bulwark-receipt-checked'];
/** People's names, and what notices said. Nothing fetches these back, so they wait sealed for the unlock. */
const SEALED_LOCAL_KEYS = ['contact-storage', 'notification-center'];
const SESSION_KEYS = ['bulwark-offline-lost'];
const SESSION_PREFIXES = ['bulwark-popout-compose:'];
const RESCUED_KEY = 'bulwark-rescued-drafts';

function removeSessionKeys(): void {
  for (const key of SESSION_KEYS) sessionStorage.removeItem(key);
  for (let index = sessionStorage.length - 1; index >= 0; index -= 1) {
    const key = sessionStorage.key(index);
    if (key && SESSION_PREFIXES.some((prefix) => key.startsWith(prefix))) sessionStorage.removeItem(key);
  }
}

/**
 * Takes out of plain storage what a lock covers, sealed. A lock of a running page never waits for
 * the X-Wing code (it seals with P-256 without it); the lock at a start may wait `waitForCodeMs`,
 * since nothing else is loaded yet and the values have sat on disk all along. A start that is
 * unlocked meanwhile stops: the values belong to the open app then.
 */
export async function scrubBrowserStorage({ waitForCodeMs = 0 }: { waitForCodeMs?: number } = {}): Promise<void> {
  // What needs no sealing goes at once, wait or no wait.
  try {
    removeSessionKeys();
  } catch {
    // Storage blocked: nothing was kept there either.
  }
  for (const key of LOCAL_KEYS) {
    try {
      localStorage.removeItem(key);
    } catch {
      // As above.
    }
  }
  const pqc = waitForCodeMs > 0 ? await waitForSealing(waitForCodeMs) : sealingNow();
  if (!isAppLockedNow()) return;
  try {
    const raw = sessionStorage.getItem(RESCUED_KEY);
    const rescued: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(rescued)) for (const draft of rescued) await sealDraft(draft, pqc);
    sessionStorage.removeItem(RESCUED_KEY);
  } catch {
    // Nothing readable to keep.
  }
  for (const key of SEALED_LOCAL_KEYS) {
    // At a start another tab may unlock while this one still seals: what it put back stays.
    if (waitForCodeMs > 0 && (await unlockedElsewhere())) return;
    try {
      const value = localStorage.getItem(key);
      if (value === null) continue;
      // Sealed with X-Wing, or with P-256 when its code isn't here (lib/app-lock/vault.ts). If even
      // that fails, the vault's database can't be written: the value goes anyway, because nothing a
      // lock covers may stay readable. Contacts come back from the server; notices are lost. No
      // vault at all means the lock went off meanwhile: the value stays.
      const sealed = await sealLocal(key, value, pqc).catch(() => null);
      if (sealed === false) continue;
      localStorage.removeItem(key);
    } catch {
      // As above.
    }
  }
}

/**
 * Another tab unlocked: it holds the key (it takes the holder lock before it puts anything back),
 * or the file says unlocked already.
 */
async function unlockedElsewhere(): Promise<boolean> {
  if (!readAppLockFile().locked) return true;
  try {
    const { held } = (await navigator.locks?.query?.()) ?? { held: [] };
    return (held ?? []).some((lock) => lock.name === APP_LOCK_HOLDER);
  } catch {
    return false;
  }
}

/**
 * Puts back what a lock sealed. Only the tab with the lock key can, and only while `stillOpen()`:
 * an unlock the app locked again during, or a later key's, writes nothing and the rows stay.
 * `late`: the app is open already (X-Wing rows whose code came after the unlock), so a key it has
 * written since is newer than any row and stays as it is.
 */
export async function restoreSealedStorage(lockKey: CryptoKey, stillOpen: () => boolean = () => true, { late = false }: { late?: boolean } = {}): Promise<'done' | 'busy' | 'failed'> {
  try {
    // Put back before the rows come off the list, oldest first, so the newest copy of a key wins.
    await openSealedLocal(lockKey, (entries) => {
      if (!stillOpen()) throw new Error('Locked again');
      const present = late ? new Set(entries.map(([key]) => key).filter((key) => localStorage.getItem(key) !== null)) : new Set<string>();
      for (const [key, value] of entries) if (!present.has(key)) localStorage.setItem(key, value);
    });
    return 'done';
  } catch (error) {
    // They stay sealed for the next unlock, or for the vault to be free (`busy`).
    return isVaultBusy(error) ? 'busy' : 'failed';
  }
}

/** The stores read storage once, at import: before anyone unlocked. They read it again now. */
export async function reloadSealedStores(): Promise<void> {
  try {
    const { reloadNotificationCenter } = await import('@/stores/notification-center-store');
    reloadNotificationCenter();
    const { useContactStore } = await import('@/stores/contact-store');
    await useContactStore.persist?.rehydrate();
  } catch {
    // What's on disk is there at the next load.
  }
}
