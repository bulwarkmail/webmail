import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { decryptPayload, decryptSession, encryptPayload, sessionAuthHeader, type SessionCredentials } from '@/lib/auth/crypto';
import { maxSessionHoursOf } from '@/lib/auth/policy-address';
import { isPastMaxAge, limitsEnforcedSince, readSignInStamp, signInStampCookieName } from '@/lib/auth/session-age';
import { asideSessionCookieName, sessionCookieName, stalwartAuthContextCookieName } from '@/lib/auth/session-cookie';
import { accessTokenCookieName, cachedAccessTokenExpiry, refreshTokenCookieName } from '@/lib/oauth/tokens';
import { revokeWopiTokens, type WopiSignIn } from '@/lib/wopi/revocation';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { clearIdToken, idTokenCookieName } from '@/lib/oauth/end-session';
import { fitsSetCookieBudget } from '@/lib/oauth/set-cookie-budget';
import { logger } from '@/lib/logger';

export { stalwartAuthContextCookieName };

export interface StalwartAuthContext {
  serverUrl: string;
  username: string;
  authHeader: string;
  /**
   * The account the credential belongs to, when it differs from the login
   * name the client claimed (see ResolvedJmapIdentity.accountName). Per-user
   * data such as synced settings is keyed on this.
   */
  accountName?: string;
  /**
   * The account's address as the mail server reported it at sign-in, for the
   * organisation's domain rules (StoredLogin in lib/auth/policy-address.ts).
   */
  address?: string;
  /** The user the mail server named at sign-in, empty when it named none (StoredLogin in lib/auth/policy-address.ts). */
  sessionName?: string;
  /**
   * When the session this credential belongs to signed in (ms), for the
   * organisation's maximum session length (lib/auth/session-age.ts). The
   * writer works it out from the slot's other cookies; whatever a caller
   * passes here is not used. Absent in contexts written before it was
   * recorded, and for a sign-in that has no recorded time itself: those
   * count from limitsEnforcedSince(), like the other cookies.
   */
  signedInAt?: number;
}

type CookieStore = Awaited<ReturnType<typeof cookies>>;

const BASE_PATH = (process.env.NEXT_PUBLIC_BASE_PATH ?? '').trim().replace(/\/+$/, '');

/**
 * The server acts with the access token, so the context holds it. A provider's
 * token can be too long for that: browsers drop a cookie over 4096 bytes, name
 * and value, and nginx's default buffers refuse an answer of that size. The
 * slot's cached token (accessTokenCookieName) is there already, so such a
 * context is sealed without the token but with its hash. It counts only beside
 * exactly that token, and ends when a renewal or a sign-in puts another there.
 * With several accounts the header fills up earlier, and shorter tokens are
 * left out as well.
 */
interface ContextBesideToken extends Omit<StalwartAuthContext, 'authHeader'> {
  tokenHash: string;
  /** The token wasn't cached, for its length, until the context needed it (makeRoom). */
  cachedForThis?: true;
}

const BROWSER_COOKIE_BYTES = 4096;

/** nginx refuses a header line over 8 KB on every request, the page itself included. */
const NGINX_HEADER_BYTES = 8192;
const COOKIE_HEADER_BYTES = 8000;

/**
 * Most bytes the header may take with contexts without their tokens. The rest
 * is for what the route that counts doesn't see: the id tokens, which only the
 * token route gets, and what other requests write at the same moment.
 */
const COOKIE_HEADER_BYTES_WITH_CONTEXT = 7000;

/** The same where the request has shown that the proxy takes more: the next usual limit is 16 KB, Node's own too. */
const LARGE_COOKIE_HEADER_BYTES_WITH_CONTEXT = 14500;

/** A cookie's size as sent: Next writes the value percent-encoded. */
const cookieBytes = (name: string, value: string) => name.length + 1 + encodeURIComponent(value).length;

/** The Cookie header's size as far as this route sees it, with the cookies in `written` in place of what they replace. */
function headerBytes(cookieStore: CookieStore, written: Record<string, string> = {}): number {
  const kept = cookieStore.getAll().filter(({ name, value }) => value && !(name in written));
  return [...kept, ...Object.entries(written).flatMap(([name, value]) => (value ? [{ name, value }] : []))]
    .reduce((sum, { name, value }) => sum + cookieBytes(name, value) + 2, 0);
}

/** Of the token in this slot: with the account's name sealed beside it, it fits no other slot and no other account. */
const hashOf = (slot: number, token: string) => createHash('sha256').update(`${slot} ${token}`).digest('base64url');

const bearerToken = (authHeader: string) => /^Bearer (\S+)$/.exec(authHeader)?.[1];

/** The slot's cached access token, however much time it has left. */
function cachedToken(cookieStore: CookieStore, slot: number): string | null {
  const value = cookieStore.get(accessTokenCookieName(slot))?.value;
  return value && cachedAccessTokenExpiry(value) ? value.slice(value.indexOf('.') + 1) : null;
}

/** When a token expires (seconds) by its own word; 0 when it is no JWT or doesn't say. */
function expiryIn(token: string): number {
  try {
    const { exp } = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString()) as { exp?: unknown };
    return typeof exp === 'number' && Number.isSafeInteger(exp) && exp > 0 ? exp : 0;
  } catch {
    return 0;
  }
}

const otherSlots = (slot: number) => Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, i) => i).filter((i) => i !== slot);

/** The other slots with an account that is signed in in this browser. */
const otherSignIns = (cookieStore: CookieStore, slot: number) => otherSlots(slot).filter((other) => [
  sessionCookieName, asideSessionCookieName, refreshTokenCookieName, signInStampCookieName, stalwartAuthContextCookieName,
].some((nameOf) => !!cookieStore.get(nameOf(other))?.value));

/** What the slot's context cookie holds when it was sealed without its token. */
function contextBesideToken(cookieStore: CookieStore, slot: number): ContextBesideToken | null {
  const sealed = cookieStore.get(stalwartAuthContextCookieName(slot))?.value;
  const payload = sealed ? decryptPayload(sealed, 'session-context') as Partial<ContextBesideToken & StalwartAuthContext> | null : null;
  return payload && payload.authHeader === undefined && typeof payload.tokenHash === 'string' ? payload as ContextBesideToken : null;
}

/**
 * To be called once an answer has written the tokens of `slot`. When the
 * browser's header has no room for them, the other slots' contexts are sealed
 * without their tokens. Without room even then, these go, with the tokens
 * cached for such a context alone, unless it is too large without them as
 * well. The page writes them anew with the next token.
 * `tokens` are the values this answer sets beside the id token: one that
 * would grow past a proxy's buffer (lib/oauth/set-cookie-budget.ts) changes
 * nothing, since the tokens would be lost with it.
 */
export function makeRoomForTokens(cookieStore: CookieStore, slot: number, tokens: ReadonlyArray<string | null | undefined>): void {
  const idToken = cookieStore.get(idTokenCookieName(slot))?.value;
  makeRoom(cookieStore, slot, (values) => fitsSetCookieBudget([...tokens, idToken, ...values]));
}

/**
 * With `answerHasRoom` left out, for the answer that brings the slot's
 * context, a token cached for a context alone goes in any case: it is for one
 * account, and the id tokens aren't seen there. `large`: the request has shown
 * that the proxy takes more than usual.
 */
function makeRoom(cookieStore: CookieStore, slot: number, answerHasRoom?: (values: string[]) => boolean, large = false): void {
  const spare: string[] = [];
  const shorter: string[] = [];
  const comfortable = large ? LARGE_COOKIE_HEADER_BYTES_WITH_CONTEXT : COOKIE_HEADER_BYTES_WITH_CONTEXT;
  const refused = large ? LARGE_COOKIE_HEADER_BYTES_WITH_CONTEXT : COOKIE_HEADER_BYTES;
  // A context without its token is small: it goes only where the header would be refused, a token cached for one goes before.
  let most = refused;
  for (const other of otherSlots(slot)) {
    if (!cookieStore.get(stalwartAuthContextCookieName(other))?.value) continue;
    if (headerBytes(cookieStore) > comfortable) {
      const sealed = withoutToken(cookieStore, other);
      if (sealed && (!answerHasRoom || answerHasRoom([...shorter, sealed.value]))) {
        cookieStore.set(stalwartAuthContextCookieName(other), sealed.value, sealed.options);
        shorter.push(sealed.value);
      }
    }
    const context = contextBesideToken(cookieStore, other);
    if (!context) continue;
    const token = cachedToken(cookieStore, other);
    const names = [stalwartAuthContextCookieName(other)];
    if (context.cachedForThis && token && hashOf(other, token) === context.tokenHash) {
      names.push(accessTokenCookieName(other));
      most = comfortable;
      if (!answerHasRoom) {
        for (const name of names) deleteCookie(cookieStore, name);
        continue;
      }
    }
    spare.push(...names);
  }
  if (!spare.length || headerBytes(cookieStore) <= most) return;
  if (headerBytes(cookieStore, Object.fromEntries(spare.map((name) => [name, '']))) > refused) return;
  if (answerHasRoom && !answerHasRoom([...shorter, ...spare])) return;
  for (const name of spare) deleteCookie(cookieStore, name);
}

/**
 * The context in the slot sealed anew without the token it holds; null when it
 * holds none, or another one is cached beside it. The answer for one slot may
 * write another slot's context only in this form: a sign-out can have cleared
 * that slot meanwhile, and without its token the context opens nothing.
 */
function withoutToken(cookieStore: CookieStore, slot: number): SealedBesideToken | null {
  if (contextBesideToken(cookieStore, slot)) return null;
  const context = readStalwartAuthContextFromStore(cookieStore, slot);
  const token = context && bearerToken(context.authHeader);
  if (!token || cachedToken(cookieStore, slot) !== token) return null;
  const { authHeader: _token, ...rest } = context;
  return sealBesideToken(cookieStore, slot, rest, token, cachedAccessTokenExpiry(cookieStore.get(accessTokenCookieName(slot))?.value));
}

/** How long a cookie with a token, or for one, lives: `seconds` in a sign-in that is remembered, else as long as the browser session. */
function lasting(cookieStore: CookieStore, slot: number, seconds: number) {
  const remember = readSignInStamp(cookieStore, slot, cookieStore.get(refreshTokenCookieName(slot))?.value ?? '')?.remember === true;
  return remember ? { ...getCookieOptions(), maxAge: seconds } : getSignInCookieOptions(false);
}

interface SealedBesideToken { value: string; options: ReturnType<typeof lasting> }

/** Seal a context without its token, for as long as that one lasts; null when it is over. */
function sealBesideToken(cookieStore: CookieStore, slot: number, context: Omit<StalwartAuthContext, 'authHeader'>, token: string, expiresAt: number, cachedForThis = false): SealedBesideToken | null {
  const left = expiresAt - Math.floor(Date.now() / 1000);
  if (left <= 0) return null;
  const payload = { ...context, tokenHash: hashOf(slot, token), ...(cachedForThis ? { cachedForThis } : {}) } satisfies ContextBesideToken;
  return { value: encryptPayload(payload, 'session-context'), options: lasting(cookieStore, slot, left) };
}

/**
 * The header's size with `written`, counting that the other accounts' contexts
 * may be written at the same moment: after a restart the page writes all of
 * them at once, and no request sees the others'.
 */
function headerBytesWithContext(cookieStore: CookieStore, slot: number, written: Record<string, string>): number {
  const name = stalwartAuthContextCookieName(slot);
  const waiting = otherSignIns(cookieStore, slot).filter((other) => !cookieStore.get(stalwartAuthContextCookieName(other))?.value).length;
  return headerBytes(cookieStore, written) + waiting * (cookieBytes(name, written[name]) + 2);
}

/**
 * Write the context without its token, beside the cached one. False when there
 * is no room, or another token in its place. `anyway`: it is written over the
 * limit as well, since the context with its token would be otherwise, and
 * takes more.
 */
function writeContextBesideToken(cookieStore: CookieStore, slot: number, context: Omit<StalwartAuthContext, 'authHeader'>, token: string, anyway: boolean): boolean {
  const name = stalwartAuthContextCookieName(slot);
  const cacheName = accessTokenCookieName(slot);
  let expiresAt = cachedAccessTokenExpiry(cookieStore.get(cacheName)?.value);
  let cache: string | null = null;
  if (cachedToken(cookieStore, slot) !== token) {
    // Not cached for its length. Alone in the browser there is room for it.
    if (expiresAt * 1000 > Date.now()) return false;
    if (otherSignIns(cookieStore, slot).length || !cookieStore.get(refreshTokenCookieName(slot))?.value) return false;
    expiresAt = expiryIn(token);
    cache = `${expiresAt}.${token}`;
    if (cookieBytes(cacheName, cache) > BROWSER_COOKIE_BYTES) return false;
  }
  const before = contextBesideToken(cookieStore, slot);
  const cachedForThis = !!cache || (before?.cachedForThis === true && before.tokenHash === hashOf(slot, token));
  const sealed = sealBesideToken(cookieStore, slot, context, token, expiresAt, cachedForThis);
  if (!sealed) return false;
  const written = { [name]: sealed.value, ...(cache ? { [cacheName]: cache } : {}) };
  const most = !cache && headerBytes(cookieStore) > NGINX_HEADER_BYTES ? LARGE_COOKIE_HEADER_BYTES_WITH_CONTEXT : COOKIE_HEADER_BYTES_WITH_CONTEXT;
  if ((cache || !anyway) && headerBytesWithContext(cookieStore, slot, written) > most) return false;

  cookieStore.set(name, sealed.value, sealed.options);
  if (cache) {
    cookieStore.set(cacheName, cache, lasting(cookieStore, slot, expiresAt - Math.floor(Date.now() / 1000)));
    // The browser sends the id token to the token route only, where it would be too much beside this one.
    clearIdToken(cookieStore, slot, BASE_PATH);
  }
  return true;
}

function isValidContext(payload: unknown): payload is StalwartAuthContext {
  if (!payload || typeof payload !== 'object') {
    return false;
  }

  const candidate = payload as Record<string, unknown>;
  // A session context is exactly these three strings. The envelope purpose
  // already keeps blobs minted elsewhere out; rejecting the markers those
  // blobs carry is the second lock, so an office editor token or a pairing
  // proof cannot be read back as a signed-in session even if it reaches this
  // function by some other route (GHSA-cqqx-mjcf-mh55).
  if (candidate.t !== undefined || candidate.purpose !== undefined) {
    return false;
  }
  return typeof candidate.serverUrl === 'string'
    && typeof candidate.username === 'string'
    && typeof candidate.authHeader === 'string'
    && (candidate.accountName === undefined || typeof candidate.accountName === 'string')
    && (candidate.address === undefined || typeof candidate.address === 'string')
    && (candidate.sessionName === undefined || typeof candidate.sessionName === 'string')
    && (candidate.signedInAt === undefined || (typeof candidate.signedInAt === 'number' && Number.isFinite(candidate.signedInAt)));
}

export function readStalwartAuthContextFromStore(
  cookieStore: CookieStore,
  slot: number,
): StalwartAuthContext | null {
  const sealed = cookieStore.get(stalwartAuthContextCookieName(slot))?.value;
  if (!sealed) return null;

  const beside = contextBesideToken(cookieStore, slot);
  // An expired token can still be in the cookie of a sign-in that isn't remembered.
  const token = beside && cachedAccessTokenExpiry(cookieStore.get(accessTokenCookieName(slot))?.value) * 1000 > Date.now()
    ? cachedToken(cookieStore, slot) : null;
  const payload = beside
    ? { ...beside, authHeader: token && hashOf(slot, token) === beside.tokenHash ? `Bearer ${token}` : undefined }
    : decryptPayload(sealed, 'session-context');
  if (!isValidContext(payload)) return null;

  // Hand back exactly the declared shape: the envelope's own bookkeeping
  // stays in the envelope rather than riding along into the credentials.
  const { serverUrl, username, authHeader, accountName, address, sessionName, signedInAt } = payload;
  return {
    serverUrl,
    username,
    authHeader,
    ...(accountName ? { accountName } : {}),
    ...(address !== undefined ? { address } : {}),
    ...(sessionName !== undefined ? { sessionName } : {}),
    ...(signedInAt !== undefined ? { signedInAt } : {}),
  };
}

/**
 * The slot's context, or null when there is none or its session has
 * outlived the organisation's maximum session length. A context past the
 * maximum is cleared, and the office editors that session opened stop
 * working with it. Every route that acts with the stored credential reads it
 * through this; without a maximum it is the plain read. `request` is the
 * browser's, for policyAddress.
 */
export async function readCurrentStalwartAuthContext(
  cookieStore: CookieStore,
  slot: number,
  request?: Request,
): Promise<StalwartAuthContext | null> {
  const context = readStalwartAuthContextFromStore(cookieStore, slot);
  if (!context) return null;
  const maxHours = await maxSessionHoursOf(context, request);
  if (!maxHours) return context;
  const signedInAt = context.signedInAt ?? await limitsEnforcedSince();
  if (!isPastMaxAge(signedInAt, maxHours)) return context;
  await revokeWopiTokens(cookieStore, slot, [{ username: context.username, signedInAt }]);
  clearStalwartAuthContextInStore(cookieStore, slot);
  return null;
}

/**
 * Whether a remembered session (the slot's session cookie) has outlived the
 * organisation's maximum session length, for routes that take it as the
 * signed-in identity. One without a sign-in time counts from
 * limitsEnforcedSince(), as its restore does.
 */
export async function rememberedSessionPastMaxAge(session: SessionCredentials, request?: Request): Promise<boolean> {
  const maxHours = await maxSessionHoursOf({ ...session, authHeader: sessionAuthHeader(session) }, request);
  if (!maxHours) return false;
  return isPastMaxAge(session.signedInAt ?? await limitsEnforcedSince(), maxHours);
}

/**
 * Whose sign-in the slot's context was written for, also when the token it
 * was sealed beside is gone. Only for ending that sign-in: it says nothing
 * about who is signed in now.
 */
function sealedSignIn(cookieStore: CookieStore, slot: number): Pick<StalwartAuthContext, 'username' | 'signedInAt'> | null {
  const beside = contextBesideToken(cookieStore, slot);
  const context = beside ? { ...beside, authHeader: '' } : readStalwartAuthContextFromStore(cookieStore, slot);
  return isValidContext(context) ? { username: context.username, signedInAt: context.signedInAt } : null;
}

/**
 * The sign-in a slot's office editor tokens belong to, as the editor launch
 * records it: the context's login and sign-in time, which counts from when
 * the limits were first enforced when the context has none. Null without a
 * context.
 */
export async function wopiSignInOf(cookieStore: CookieStore, slot: number): Promise<WopiSignIn | null> {
  const signIn = sealedSignIn(cookieStore, slot);
  if (!signIn) return null;
  return { username: signIn.username, signedInAt: signIn.signedInAt ?? await limitsEnforcedSince() };
}

/**
 * When the session a context is written for signed in, from the slot's
 * other cookies:
 * - a remembered sign-in (the slot's session cookie holds this credential):
 *   its sign-in time, so restoring it never starts a new session;
 * - a provider sign-in (a bearer credential beside the slot's refresh
 *   token): the time of the stamp that travels with that token;
 * - otherwise the credential was checked with the mail server just now
 *   (POST /api/auth/stalwart-context): a sign-in that starts now.
 * Undefined where that source has no time either (a cookie or token from
 * before sign-in times were recorded): the context then counts from
 * limitsEnforcedSince(), as the source does.
 */
function signedInAtFor(cookieStore: CookieStore, slot: number, context: StalwartAuthContext): number | undefined {
  const remembered = cookieStore.get(sessionCookieName(slot))?.value;
  const session = remembered ? decryptSession(remembered) : null;
  if (session && sessionAuthHeader(session) === context.authHeader) return session.signedInAt;
  if (context.authHeader.startsWith('Bearer ')) {
    const refreshToken = cookieStore.get(refreshTokenCookieName(slot))?.value;
    if (refreshToken) return readSignInStamp(cookieStore, slot, refreshToken)?.signedInAt;
  }
  return Date.now();
}

/** False when it is too large for the cookies: the slot then has no context. */
export function setStalwartAuthContextInStore(
  cookieStore: CookieStore,
  slot: number,
  context: StalwartAuthContext,
): boolean {
  const { signedInAt: _given, ...credential } = context;
  const signedInAt = signedInAtFor(cookieStore, slot, credential);
  const name = stalwartAuthContextCookieName(slot);
  const large = otherSignIns(cookieStore, slot).length > 0 && headerBytes(cookieStore) > NGINX_HEADER_BYTES;
  const sealed = encryptPayload({ ...credential, ...(signedInAt !== undefined ? { signedInAt } : {}) }, 'session-context');
  const fits = cookieBytes(name, sealed) <= BROWSER_COOKIE_BYTES;
  const token = bearerToken(context.authHeader);
  const { authHeader: _token, ...rest } = credential;
  // The same answer can bring the slot's stamp.
  const small = fitsSetCookieBudget([sealed, cookieStore.get(signInStampCookieName(slot))?.value]);
  const full = () => otherSignIns(cookieStore, slot).length > 0
    && headerBytesWithContext(cookieStore, slot, { [name]: sealed }) > COOKIE_HEADER_BYTES_WITH_CONTEXT;
  const beside = !!token && (!small || full())
    && writeContextBesideToken(cookieStore, slot, { ...rest, ...(signedInAt !== undefined ? { signedInAt } : {}) }, token, fitsSetCookieBudget([sealed]));
  // Another window has renewed since: what it wrote beside its token stays where there is no room for this one's.
  const theirs = !beside && (!fits || full()) && contextBesideToken(cookieStore, slot) ? readStalwartAuthContextFromStore(cookieStore, slot) : null;
  // The same account by the mail server's word, not only by the name the page gave.
  const kept = !!theirs && (['serverUrl', 'username', 'accountName', 'address', 'sessionName'] as const).every((key) => theirs[key] === context[key]);
  if (!beside && !kept && fits) cookieStore.set(name, sealed, getSignInCookieOptions(false));
  makeRoom(cookieStore, slot, undefined, large);
  if (beside || kept || fits) return true;
  logger.warn('Sign-in context not kept: the access token is too long for the cookies, or other accounts take the room', { slot });
  clearStalwartAuthContextInStore(cookieStore, slot);
  return false;
}

export async function setStalwartAuthContext(slot: number, context: StalwartAuthContext): Promise<boolean> {
  const cookieStore = await cookies();
  return setStalwartAuthContextInStore(cookieStore, slot, context);
}

export function clearStalwartAuthContextInStore(cookieStore: CookieStore, slot: number): void {
  const name = stalwartAuthContextCookieName(slot);
  if (cookieStore.get(name)?.value) deleteCookie(cookieStore, name);
}
