/**
 * One window per restored tab. The list of open tabs is stored for the next start, and a
 * second window (a duplicated browser tab, another window of the desktop app) reads the
 * same one: two composers on one draft would replace each other's version of it. A Web
 * Lock says who has it, and goes by itself with the page that held it.
 */

/** Less than a person notices, more than a page needs to let go of its locks on a reload. */
const CLAIM_WAIT_MS = 1500;

/**
 * Takes `name` for this window until `release`. False when another window has it. True
 * where the browser has no locks (a plain http address), as nothing there can tell.
 */
export function claimForWindow(name: string, waitMs = CLAIM_WAIT_MS): { claimed: Promise<boolean>; release: () => void } {
  const locks = typeof navigator === 'undefined' ? undefined : navigator.locks;
  if (!locks?.request) return { claimed: Promise.resolve(true), release: () => {} };
  let letGo: () => void = () => {};
  const held = new Promise<void>((resolve) => { letGo = resolve; });
  const giveUp = new AbortController();
  const claimed = new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => giveUp.abort(), waitMs);
    locks.request(name, { signal: giveUp.signal }, () => {
      clearTimeout(timer);
      resolve(true);
      return held;
    }).catch(() => {
      clearTimeout(timer);
      resolve(false);
    });
  });
  return { claimed, release: () => { giveUp.abort(); letGo(); } };
}
