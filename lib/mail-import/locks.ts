/**
 * Web Locks across the tabs of this browser, held until released: one tab
 * imports a file at a time, and an export's private file isn't swept while
 * the tab that wrote it still uses it. Where the browser has no Web Locks,
 * every request succeeds (one tab can't know about another then).
 */

import { webLocks } from '@/lib/web-locks';

/**
 * Waits for the lock for as long as it takes, then holds it until released. The browser
 * frees a lock when the page holding it goes, so a window can wait to take over from one
 * that closes, reloads or is rebuilt.
 */
export function waitForLock(name: string): Promise<() => void> {
  const locks = webLocks();
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    locks
      .request(name, {}, () => new Promise<void>((release) => resolve(release)))
      .catch(() => resolve(() => {}));
  });
}

export function hasWebLocks(): boolean {
  return webLocks() !== null;
}

/** Takes the lock if nobody holds it: a release function, or null when another tab has it. */
export function holdLock(name: string): Promise<(() => void) | null> {
  const locks = webLocks();
  if (!locks) return Promise.resolve(() => {});
  return new Promise((resolve) => {
    locks
      .request(name, { ifAvailable: true }, (lock) => {
        if (!lock) {
          resolve(null);
          return;
        }
        return new Promise<void>((release) => resolve(release));
      })
      .catch(() => resolve(() => {}));
  });
}
