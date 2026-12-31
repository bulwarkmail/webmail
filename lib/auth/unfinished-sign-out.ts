import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { apiFetch } from '@/lib/browser-navigation';
import { readText, writeText } from '@/lib/browser-storage';
import { isRecord } from '@/lib/is-record';
import { createListeners } from '@/lib/listeners';
import { settleInPool } from '@/lib/settle-in-pool';
import { webLocks } from '@/lib/web-locks';

/**
 * The server's side of a sign-out. The cookies are HttpOnly, so only the
 * server can delete them, and it may be out of reach or its answer may not get
 * through a proxy. Until a slot is cleared, a note in localStorage names it:
 * no start restores or adopts it, the next start and the login page finish the
 * sign-out, and the login page says so when that fails. The note is written
 * before the requests go out, so a tab closed meanwhile leaves it. It holds
 * slot numbers, no account and no address.
 *
 * A sign-in to such a slot holds it from before its first request that writes
 * a cookie, so that no window clears it meanwhile. The slot leaves the note
 * once the server has confirmed that what was there is gone (settleSignIn).
 *
 * One key per slot, and one per hold: windows write them without a lock, and
 * none may put back what another one changed.
 */
export const COOKIES_TO_CLEAR_KEY = 'bulwark-cookies-to-clear';
const slotKey = (slot: number) => `${COOKIES_TO_CLEAR_KEY}:${slot}`;
/** Until when a sign-in holds the slot. */
const holdKey = (slot: number) => `bulwark-sign-in-hold:${slot}`;
/** A sign-out was tried and came to nothing: the login page says so. */
const FAILED_KEY = 'bulwark-sign-out-failed';

const ALL_SLOTS: readonly number[] = Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, slot) => slot);
/** What a sign-out clears: one slot, or every slot the browser has cookies for. */
export type SignOutTarget = number | 'all';
const slotsOf = (target: SignOutTarget) => (target === 'all' ? ALL_SLOTS : [target]);

/** How long a sign-in keeps its slot without coming up. Above what a provider and the mail server take together. */
const SIGN_IN_HOLD_MS = 5 * 60_000;
/** A start and a sign-in wait this long for a server that hangs. */
const FINISH_MS = 8_000;
const RETRY_AFTER_MS = 500;
/** Above the answers 50 slots take, for a browser that keeps its cookies whatever the answer says. */
const MAX_ANSWERS = 20;
const SLOTS_AT_ONCE = 4;
const CLEARING_LOCK = 'bulwark-sign-out';

const changed = createListeners();

/** Calls the listener when the note changes, in this window or in another. */
export function onSignOutNote(listener: () => void): () => void {
  const stop = changed.subscribe(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === FAILED_KEY || event.key.startsWith(COOKIES_TO_CLEAR_KEY)) listener();
  };
  window.addEventListener('storage', onStorage);
  return () => {
    stop();
    window.removeEventListener('storage', onStorage);
  };
}

/** Slots that belong to an unfinished sign-out: what they hold signs nobody in. */
export function unfinishedSlots(): number[] {
  // Without a number, as older versions left it for a forgotten PIN: every slot.
  if (readText(COOKIES_TO_CLEAR_KEY) !== null) {
    for (const slot of ALL_SLOTS) writeText(slotKey(slot), '1');
    if (readText(slotKey(MAX_ACCOUNT_SLOTS - 1)) === null) return [...ALL_SLOTS];
    writeText(COOKIES_TO_CLEAR_KEY, null);
  }
  return ALL_SLOTS.filter((slot) => readText(slotKey(slot)) !== null);
}

export function signOutFailed(): boolean {
  return readText(FAILED_KEY) !== null && unfinishedSlots().length > 0;
}

/** Without the slots a sign-in holds. */
function dueSlots(): number[] {
  return unfinishedSlots().filter((slot) => !(Number(readText(holdKey(slot))) > Date.now()));
}

/** A sign-out of `target` starts. */
export function noteSignOut(target: SignOutTarget): void {
  if (unfinishedSlots().length === 0) writeText(FAILED_KEY, null);
  for (const slot of slotsOf(target)) {
    writeText(slotKey(slot), '1');
    writeText(holdKey(slot), null);
  }
  changed.notify();
}

function takeOut(slots: readonly number[]): void {
  for (const slot of slots) {
    writeText(slotKey(slot), null);
    writeText(holdKey(slot), null);
  }
  if (unfinishedSlots().length === 0) writeText(FAILED_KEY, null);
  changed.notify();
}

/** The server put a sign-in of its own into `slot`, in the place of what was there. */
export function noteSignedIn(slot: number): void {
  heldHere.delete(slot);
  takeOut([slot]);
}

/** Only while the note names a slot: one that isn't there any more was signed in to since. */
function noteFailure(): void {
  if (unfinishedSlots().length > 0) writeText(FAILED_KEY, '1');
  changed.notify();
}

type Answer = { kind: 'done'; endSessionUrl: string | null } | { kind: 'refused'; status: number } | { kind: 'unreached' };

/** A proxy or the server found the request's own headers, the cookies, too large. */
const TOO_LARGE: readonly number[] = [400, 413, 431, 494];
const tooLarge = (answer: Answer) => answer.kind === 'refused' && TOO_LARGE.includes(answer.status);

/** The provider logout URL from a token DELETE answer, when it is one a browser may be sent to. */
function readEndSessionUrl(body: Record<string, unknown>): string | null {
  const url = body.end_session_url;
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * DELETE one of the credential endpoints, again as long as its answer says
 * `more`: one answer only holds so many Set-Cookie headers. `next` is asked
 * after the first. keepalive lets a request that outlives the page finish.
 */
async function deleteCredentials(first: string, next: string, signal?: AbortSignal): Promise<Answer> {
  let endSessionUrl: string | null = null;
  let path = first;
  try {
    for (let asked = 0; asked < MAX_ANSWERS; asked++) {
      const res = await apiFetch(path, { method: 'DELETE', keepalive: true, ...(signal ? { signal } : {}) });
      // Anything but the route's JSON came from something in front of it.
      const body: unknown = res.ok ? await res.json().catch(() => null) : null;
      if (!isRecord(body)) {
        console.warn(`[auth] Sign-out could not clear ${path}: HTTP ${res.status}`);
        return { kind: 'refused', status: res.status };
      }
      endSessionUrl ??= readEndSessionUrl(body);
      if (body.more !== true) return { kind: 'done', endSessionUrl };
      path = next;
    }
    console.warn(`[auth] Sign-out could not clear ${path}: the browser keeps the cookies`);
    return { kind: 'refused', status: 200 };
  } catch (err) {
    console.warn(`[auth] Sign-out could not reach ${path}:`, err);
    return { kind: 'unreached' };
  }
}

export interface ClearOptions {
  /** The slot whose identity provider session is to end as well, when all are cleared. */
  endSessionSlot?: number | null;
  /** Off: the refresh token is dropped and not revoked. */
  revoke?: boolean;
  signal?: AbortSignal;
}

/**
 * Both endpoints at once, so that a tab closed right after has sent both. The
 * token one gets more cookies than the other: refused for their size, it is
 * asked again when the session one's are gone. Any other failure gets one more
 * try after a moment.
 */
async function clearBoth(target: SignOutTarget, { endSessionSlot = null, revoke = true, signal }: ClearOptions): Promise<{ cleared: boolean; endSessionUrl: string | null; tokensAnswered: boolean }> {
  const which = target === 'all' ? 'all=true' : `slot=${target}`;
  const ending = endSessionSlot === null ? '' : `&end_session_slot=${endSessionSlot}`;
  const dropOnly = revoke ? '' : '&revoke=false';
  const askSession = () => deleteCredentials(`/api/auth/session?${which}`, `/api/auth/session?${which}`, signal);
  const askToken = () => deleteCredentials(`/api/auth/token?${which}${ending}${dropOnly}`, `/api/auth/token?${which}${dropOnly}`, signal);

  let [session, token] = await Promise.all([askSession(), askToken()]);
  const tokenTooLarge = tooLarge(token);
  if (session.kind !== 'done' || (token.kind !== 'done' && !tokenTooLarge)) {
    await new Promise((resolve) => setTimeout(resolve, RETRY_AFTER_MS));
  }
  if (!signal?.aborted) {
    const sessionAgain = session.kind === 'done' ? session : askSession();
    if (tokenTooLarge) await sessionAgain;
    [session, token] = await Promise.all([sessionAgain, token.kind === 'done' ? token : askToken()]);
  }
  return {
    cleared: session.kind === 'done' && token.kind === 'done',
    endSessionUrl: token.kind === 'done' ? token.endSessionUrl : null,
    tokensAnswered: token.kind === 'done',
  };
}

export interface Cleared {
  /** Ends the provider's session, when that was asked for and there is one. */
  endSessionUrl: string | null;
  /** The token route answered, so no `endSessionUrl` means that there is none. */
  tokensAnswered: boolean;
}

/**
 * Revoke and clear the credentials of `target` on the server. The note
 * follows: cleared slots leave it, a failure stays in it.
 */
export function clearOnServer(target: SignOutTarget, options: ClearOptions = {}): Promise<Cleared> {
  const work = clearBoth(target, options).then(({ cleared, ...answer }) => {
    if (cleared) takeOut(slotsOf(target));
    else noteFailure();
    return answer;
  });
  // Doesn't wait for the lock: it only shows a sign-in in another window that this is under way.
  void webLocks()?.request(CLEARING_LOCK, { mode: 'shared' }, () => work.catch(() => null)).catch(() => {});
  return work;
}

let finishing: Promise<boolean> | null = null;

/** Clear what the note names. True when nothing is left. */
export function finishSignOut(): Promise<boolean> {
  finishing ??= tryToFinish().finally(() => { finishing = null; });
  return finishing;
}

async function tryToFinish(): Promise<boolean> {
  const due = dueSlots();
  if (due.length > 0) {
    const controller = new AbortController();
    const { signal } = controller;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<void>((resolve) => { timer = setTimeout(() => { controller.abort(); resolve(); }, FINISH_MS); });
    const work = due.length === ALL_SLOTS.length
      ? clearOnServer('all', { signal })
      // Somebody signed in to one of all since: only a slot at a time leaves theirs alone.
      : settleInPool(due, SLOTS_AT_ONCE, async (slot) => {
        if (signal.aborted) return;
        await clearOnServer(slot, { signal });
        // The server won't do better with the next one.
        if (unfinishedSlots().includes(slot)) controller.abort();
      });
    await Promise.race([work, tooLong]);
    clearTimeout(timer);
    if (due.some((slot) => dueSlots().includes(slot))) noteFailure();
  }
  return unfinishedSlots().length === 0;
}

/** Until no window is clearing anything. */
async function othersCleared(): Promise<void> {
  const giveUp = new AbortController();
  const timer = setTimeout(() => giveUp.abort(), FINISH_MS);
  await webLocks()?.request(CLEARING_LOCK, { signal: giveUp.signal }, () => {}).catch(() => {});
  clearTimeout(timer);
}

const heldHere = new Set<number>();

/**
 * Before a sign-in writes to `slot`: an unfinished sign-out of it is finished
 * first, here or in the window that is at it. When that doesn't work, the
 * sign-in holds the slot, and replaces what is there.
 */
export async function readyForSignIn(slot: number): Promise<void> {
  if (!unfinishedSlots().includes(slot)) return;
  await othersCleared();
  // Held already, by an earlier try whose page is gone or by another window: nothing clears it.
  if (dueSlots().includes(slot)) await finishSignOut();
  if (!unfinishedSlots().includes(slot)) return;
  heldHere.add(slot);
  writeText(holdKey(slot), String(Date.now() + SIGN_IN_HOLD_MS));
  // One that began before the slot was held.
  await othersCleared();
}

function release(slot: number): void {
  heldHere.delete(slot);
  writeText(holdKey(slot), null);
}

/** This window's sign-in came to nothing: its slot is to be cleared again. */
export function releaseHeldSlots(): void {
  for (const slot of [...heldHere]) release(slot);
}

/**
 * A sign-in to `slot` came up. `earlierGone`: whether the server confirmed a
 * write that replaces or drops the sign-in that was there. If it didn't, that
 * one can still be in the browser: the slot stays in the note, and the next
 * start clears it and asks for a new sign-in. Without its hold the slot
 * belongs to a sign-out that came later.
 */
export async function settleSignIn(slot: number, earlierGone: boolean | Promise<boolean>): Promise<void> {
  if (!heldHere.has(slot)) return;
  const gone = await Promise.resolve(earlierGone).catch(() => false);
  if (gone && readText(holdKey(slot)) !== null) noteSignedIn(slot);
  else release(slot);
}
