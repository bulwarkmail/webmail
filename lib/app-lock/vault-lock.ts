/**
 * One lock around every change to app lock's vault record and its two row stores, across the
 * tabs and windows of this origin: `navigator.locks` (Chromium, Firefox 96+, Safari 15.4+, the
 * desktop app's renderer and dialog windows, which are Chromium). The browser releases a lock when
 * the page that held it goes away, closed or crashed. Without Web Locks (an embedded webview that
 * lacks them) this tab's own changes still run one at a time, and the compare-and-write in
 * lib/app-lock/vault.ts guards against other tabs, as it does against a build from before this one,
 * which never takes the lock.
 *
 * A wait for it ends after a deadline with VaultBusyError: a tab that holds it and stops running
 * (paused in a debugger, kept in a page cache, a browser that suspends it) must not leave an unlock
 * or a sign-out waiting for good. Each caller decides what a busy vault means (vault.ts and
 * controller.ts). The lock is never stolen.
 *
 * Nothing that waits on the network runs under it: the sealing code is loaded before the lock is
 * asked for, never inside.
 */

const VAULT_LOCK = 'bulwark-app-lock-vault';
const DEFAULT_DEADLINE_MS = 5_000;

let deadlineMs = DEFAULT_DEADLINE_MS;
let queue: Promise<unknown> = Promise.resolve();

/** Another tab held the vault lock past the deadline. Nothing ran. */
export class VaultBusyError extends Error {
  constructor() {
    super('Another window is busy with the app lock');
    this.name = 'VaultBusyError';
  }
}

export function isVaultBusy(error: unknown): boolean {
  return (error as Error | null)?.name === 'VaultBusyError';
}

/** Test only: how long a wait for the lock may take. */
export function setVaultLockDeadlineForTests(ms: number | null): void {
  deadlineMs = ms ?? DEFAULT_DEADLINE_MS;
}

function webLocks(): LockManager | null {
  const locks = typeof navigator !== 'undefined' ? (navigator as Navigator & { locks?: LockManager }).locks : undefined;
  return locks && typeof locks.request === 'function' ? locks : null;
}

/**
 * Runs `work` holding the vault lock. Waits for it at most the deadline, then throws
 * VaultBusyError without running `work`.
 */
export function withVaultLock<T>(work: () => Promise<T>): Promise<T> {
  const locks = webLocks();
  if (locks) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), deadlineMs);
    let started = false;
    return (locks.request(VAULT_LOCK, { signal: controller.signal }, () => {
      started = true;
      clearTimeout(timer);
      return work();
    }) as Promise<T>).catch((error: unknown) => {
      clearTimeout(timer);
      if (!started) throw new VaultBusyError();
      throw error;
    });
  }
  // This tab's own queue, with the same deadline: a turn that comes too late doesn't run.
  let expired = false;
  const turn = queue.then(() => undefined, () => undefined);
  const next = new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      expired = true;
      reject(new VaultBusyError());
    }, deadlineMs);
    void turn.then(async () => {
      if (expired) return;
      clearTimeout(timer);
      try {
        resolve(await work());
      } catch (error) {
        reject(error);
      }
    });
  });
  // The next turn waits for this work, not for this caller's deadline.
  queue = turn.then(() => next.then(() => undefined, () => undefined));
  return next;
}

/**
 * For sealing while the app locks, which must not wait: with the lock if it's free now, else at
 * once without it. `held` tells `work` which. Work run without the lock is written to be safe on
 * its own (lib/app-lock/vault.ts, "Sealing while locking").
 */
export async function withVaultLockIfFree<T>(work: (held: boolean) => Promise<T>): Promise<T> {
  const locks = webLocks();
  if (!locks) return work(false);
  let result: { value: T } | null = null;
  await locks.request(VAULT_LOCK, { ifAvailable: true }, async (lock) => {
    if (!lock) return;
    result = { value: await work(true) };
  });
  if (result) return (result as { value: T }).value;
  return work(false);
}
