import { IS_LITE } from '@/lib/lite';
import { webLocks } from '@/lib/web-locks';

/**
 * A new sign-in and the writing of a sign-in context don't run at the same
 * moment, in any window. The server decides by the cookies a request brings
 * how much it can still write. Two at once don't see each other's, and what
 * both write can be too much for a proxy, which then refuses every page.
 * Contexts may be written together: the server counts with that
 * (lib/stalwart/auth-context.ts).
 *
 * Held for the request alone. One order everywhere, or two windows wait for
 * each other: first the wait for a sign-out (waitForCredentialCleanup) and the
 * slot's token lock, then this one.
 */
const SIGN_IN_LOCK = 'bulwark-sign-in';

/** Then it goes ahead: a window that hangs keeps nobody from signing in. */
const WAIT_MS = 10_000;

async function withSignInLock<T>(mode: LockMode, request: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  // Lite has no cookies.
  const locks = IS_LITE ? null : webLocks();
  if (!locks) return request();
  const giveUp = new AbortController();
  const stop = () => giveUp.abort();
  const timer = setTimeout(stop, WAIT_MS);
  if (signal?.aborted) stop();
  signal?.addEventListener('abort', stop);
  let started = false;
  try {
    return await locks.request(SIGN_IN_LOCK, { mode, signal: giveUp.signal }, () => {
      started = true;
      return request();
    }) as T;
  } catch (error) {
    if (started || signal?.aborted) throw error;
    return request();
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', stop);
  }
}

/** A request that signs an account in to a slot. */
export const whileSigningIn = <T>(request: () => Promise<T>) => withSignInLock('exclusive', request);

/** A request that writes a sign-in context. `signal` ends the wait, and `request` isn't sent then. */
export const whileWritingContext = <T>(request: () => Promise<T>, signal: AbortSignal) => withSignInLock('shared', request, signal);
