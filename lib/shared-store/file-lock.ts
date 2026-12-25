import { randomBytes } from 'node:crypto';
import { mkdir, readdir, rename, rm, rmdir, stat, utimes } from 'node:fs/promises';
import path from 'node:path';

/**
 * A write lock on one file that holds across processes: the old and the new
 * container on one data volume during an update (#2256). Plain files and
 * renames only, so it works on any volume and needs no native code.
 *
 * The lock is the folder `<file>.write-lock` with one entry, a folder named
 * after the holder's random token. Taking it: a temp folder with the token in it is renamed to
 * that name, which fails while another holder's folder is there. A holder
 * touches its entry every few seconds; one that wasn't touched for
 * LOCK_STALE_MS belongs to a process that died (or hangs), and the next
 * writer takes it over by renaming that entry to its own token. Only one
 * rename of an entry can succeed, so of two writers taking over the same
 * lock exactly one wins. An empty folder is a lock that was being released
 * and counts as free.
 *
 * On a volume nobody can write to (config mounted read-only) there is no
 * lock to take: the task runs, and its first write fails with the reason.
 */

export const LOCK_SUFFIX = '.write-lock';
/** A holder that didn't touch its lock for this long is taken over. */
export const LOCK_STALE_MS = 10_000;
const HEARTBEAT_MS = 2_000;
/** Give up waiting after this long: well past a takeover, so only a lock that keeps being renewed gets here. */
const MAX_WAIT_MS = 30_000;

/** The lock was taken over while held (this process stalled past LOCK_STALE_MS); nothing was written. */
export class FileLockLostError extends Error {
  constructor(file: string) {
    super(`Lost the write lock on ${file}; the change was not saved`);
    this.name = 'FileLockLostError';
  }
}

export interface HeldLock {
  /** Throws FileLockLostError when another process took the lock over. Call right before writing. */
  check(): Promise<void>;
}

function code(error: unknown): string | undefined {
  return (error as NodeJS.ErrnoException)?.code;
}

/** Whether this process can't write next to the file at all. On Windows EACCES and EPERM also come from another writer. */
function isUnwritable(error: unknown): boolean {
  return code(error) === 'EROFS' || (process.platform !== 'win32' && (code(error) === 'EACCES' || code(error) === 'EPERM'));
}

/** Put a folder holding `token` in place as the lock; false when one is there already. */
async function install(lock: string, token: string): Promise<boolean> {
  const tmp = `${lock}.${token}.tmp`;
  try {
    await mkdir(tmp);
  } catch (error) {
    if (code(error) !== 'ENOENT') throw error;
    await mkdir(path.dirname(lock), { recursive: true });
    await mkdir(tmp);
  }
  try {
    await mkdir(path.join(tmp, token));
    // Replaces an empty folder (a lock being released) on POSIX, never a held one.
    await rename(tmp, lock);
    return true;
  } catch (error) {
    await rm(tmp, { recursive: true, force: true }).catch(() => {});
    // Windows refuses a rename onto any existing folder, with EPERM or EACCES.
    const busy = process.platform === 'win32' ? ['EEXIST', 'ENOTEMPTY', 'EPERM', 'EACCES', 'EBUSY'] : ['EEXIST', 'ENOTEMPTY'];
    if (busy.includes(code(error) ?? '')) return false;
    throw error;
  }
}

/**
 * Look at the lock someone else holds. True when this process took it
 * over; false to wait and try again.
 */
async function inspect(lock: string, token: string): Promise<boolean> {
  let entries: string[];
  try {
    entries = await readdir(lock);
  } catch (error) {
    if (code(error) === 'ENOENT') return false;
    throw error;
  }
  if (entries.length === 0) {
    // Being released, or left by a crash between the two steps of a release.
    await rmdir(lock).catch(() => {});
    return false;
  }
  const now = Date.now();
  for (const entry of entries) {
    try {
      if (now - (await stat(path.join(lock, entry))).mtimeMs < LOCK_STALE_MS) return false;
    } catch {
      return false;
    }
  }
  const stale = path.join(lock, entries.sort()[0]);
  try {
    // Fresh before it changes hands, so nobody takes the new holder's entry for stale.
    const at = new Date();
    await utimes(stale, at, at);
    await rename(stale, path.join(lock, token));
    return true;
  } catch (error) {
    // Released meanwhile, or another writer took it over first.
    if (code(error) === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Run `task` while holding the write lock on `file`, across processes.
 * Callers serialize within their process first (serializeLocal): this lock
 * isn't reentrant.
 */
export async function withFileLock<T>(file: string, task: (lock: HeldLock) => Promise<T>): Promise<T> {
  const lock = `${file}${LOCK_SUFFIX}`;
  const token = randomBytes(8).toString('hex');
  const entry = path.join(lock, token);
  const started = Date.now();
  let free: boolean;
  try {
    free = await install(lock, token);
  } catch (error) {
    if (!isUnwritable(error)) throw error;
    return task({ async check() { throw error; } });
  }
  for (let attempt = 0; !free && !(await inspect(lock, token)); attempt++) {
    if (Date.now() - started > MAX_WAIT_MS) throw new Error(`Timed out waiting for the write lock on ${file}`);
    const delay = Math.min(50, 2 ** attempt) * (0.5 + Math.random());
    await new Promise((resolve) => setTimeout(resolve, delay));
    free = await install(lock, token);
  }

  const since = Date.now();
  const heartbeat = setInterval(() => {
    const at = new Date();
    utimes(entry, at, at).catch(() => {});
  }, HEARTBEAT_MS);
  heartbeat.unref?.();
  try {
    return await task({
      async check() {
        // Nobody takes over an entry younger than LOCK_STALE_MS, and ours was fresh when we got it.
        if (Date.now() - since < LOCK_STALE_MS / 2) return;
        try {
          await stat(entry);
        } catch (error) {
          if (code(error) === 'ENOENT') throw new FileLockLostError(file);
          throw error;
        }
      },
    });
  } finally {
    clearInterval(heartbeat);
    // Only our own entry: a lock taken over from us stays with its new holder.
    await rmdir(entry).catch(() => {});
    await rmdir(lock).catch(() => {});
  }
}
