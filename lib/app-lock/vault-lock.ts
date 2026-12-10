/**
 * One lock around every change to app lock's vault record and its two row stores, across the
 * tabs and windows of this origin: `navigator.locks` (Chromium, Firefox 96+, Safari 15.4+, the
 * desktop app's renderer and dialog windows, which are Chromium). The browser releases a lock when
 * the page that held it goes away, closed or crashed. Without Web Locks (an embedded webview that
 * lacks them) this tab's own changes still run one at a time, and the compare-and-write in
 * lib/app-lock/vault.ts guards against other tabs, as it does against a build from before this one,
 * which never takes the lock.
 *
 * Nothing that waits on the network runs under it: the sealing code is loaded before the lock is
 * asked for, never inside.
 */

const VAULT_LOCK = 'bulwark-app-lock-vault';

let queue: Promise<unknown> = Promise.resolve();

function webLocks(): LockManager | null {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  return locks && typeof locks.request === 'function' ? locks : null;
}

/** Runs `work` holding the vault lock, waiting for it as long as another tab holds it. */
export function withVaultLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  if (locks) return locks.request(VAULT_LOCK, () => work()) as Promise<T>;
  const next = queue.then(work, work);
  queue = next.catch(() => undefined);
  return next;
}

/**
 * For sealing while the app locks, which must not wait: with the lock if it's free now, else at
 * once without it. Work run without the lock is written to be safe on its own (lib/app-lock/vault.ts,
 * "Sealing while locking").
 */
export async function withVaultLockIfFree<T>(work: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  if (!locks) return work();
  let result: { value: T } | null = null;
  await locks.request(VAULT_LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    result = { value: await work() };
  });
  if (result) return (result as { value: T }).value;
  return work();
}
