import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { fetchConfig, getCachedConfig } from '@/hooks/use-config';
import { debug } from '@/lib/debug';
import { setServerAuthIssue } from '@/lib/server-auth-status';
import { generateAccountId, MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { apiFetch } from '@/lib/browser-navigation';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { onConnectionsReset } from '@/lib/desktop/connections-reset';
import { readDesktopClientId } from '@/lib/auth/parked-sign-in';
import { isEmbedded } from '@/lib/iframe-bridge';
import { clearSessionEnd, rememberSessionEnd } from '@/lib/session-policy/sign-out-reason';
import { OTHER_SIGN_IN, SESSION_TOO_OLD, SIGNED_IN_AT_HEADER } from '@/lib/session-policy/constants';
import { IS_LITE } from '@/lib/lite';
import { withTokenLock } from '@/lib/auth/token-lock';
import { LiteLoginError, getLiteClientId, liteExchangeAuthorizationCode, liteRefreshTokens, liteSlotSignIn, liteTokenLogin, readLiteAccessToken, readLiteBasicSession, replaceLiteRefreshToken, retireLiteRefreshToken, retireLiteSlot, revokeAllLiteSessions, revokeLiteSlot, saveLiteAccessToken, saveLiteBasicSession } from '@/lib/auth/lite-tokens';
import { clearLiteOAuthFlow, readLiteOAuthFlow } from '@/lib/auth/lite-oauth';
import { adoptSignInOf, signedInAtOtherServer, signInElsewhere, storedSlotOwner } from './session-ownership';

/** The per-slot credential endpoints: remembered passwords, tokens and their cookies, and the order sign-out clears them in. */

/** config.json `oauthRevokeOnSignOut`: whether Lite revokes refresh tokens it lets go of. */
export const liteRevokesTokens = () => getCachedConfig()?.oauthRevokeOnSignOut !== false;

/*
 * Sign-out ordering (#905).
 *
 * A token renewal or Stalwart context sync still in flight when the user signs
 * out would write its cookies back after sign-out cleared them, reviving the
 * session. Such requests are tracked per slot. Sign-out marks the slot closing
 * (no new ones start), lets the pending ones settle - aborting any that take
 * too long, which drops their response and its cookies - and only then clears
 * the slot's credentials. That cleanup is awaited with a timeout, so its
 * result (the provider's logout URL) is known before the page navigates, and
 * failures are reported instead of dropped.
 */

/** How long sign-out waits for a token renewal already in flight. */
const SESSION_WRITE_SETTLE_TIMEOUT_MS = 3000;

/** How long sign-out waits for the server to revoke and clear a slot's credentials. */
const CREDENTIAL_CLEANUP_TIMEOUT_MS = 8000;

interface SessionWrite {
  slot: number;
  settled: Promise<unknown>;
  abort: () => void;
}

const sessionWrites = new Set<SessionWrite>();

// Slots being signed out: nothing may write their session cookies anymore.
export const closingSlots = new Set<number>();

/** Run a request that may write `slot`'s session cookies, so sign-out can wait for it. */
function trackSessionWrite<T>(slot: number, run: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const request = run(controller.signal);
  const entry: SessionWrite = { slot, settled: request.catch(() => {}), abort: () => controller.abort() };
  sessionWrites.add(entry);
  void entry.settled.then(() => sessionWrites.delete(entry));
  return request;
}

/** It holds the token lock, for every window: a request that never answers can't be left to hold it. */
const TOKEN_RENEWAL_TIMEOUT_MS = 30_000;

function renewalSignal(outer: AbortSignal): { signal: AbortSignal; done: () => void } {
  const controller = new AbortController();
  const stop = () => controller.abort();
  if (outer.aborted) stop();
  else outer.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(stop, TOKEN_RENEWAL_TIMEOUT_MS);
  const stopWatching = onConnectionsReset(stop);
  return {
    signal: controller.signal,
    done: () => {
      clearTimeout(timer);
      outer.removeEventListener('abort', stop);
      stopWatching?.();
    },
  };
}

const TIMED_OUT = Symbol('timed out');

// A sign-out may stop waiting, but a new sign-in must wait for its actual DELETEs.
const credentialCleanups = new Map<number, Promise<string | null>>();

export async function waitForCredentialCleanup(slot: number): Promise<void> {
  while (credentialCleanups.has(slot)) {
    await credentialCleanups.get(slot);
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | typeof TIMED_OUT> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<typeof TIMED_OUT>((resolve) => {
    timer = setTimeout(() => resolve(TIMED_OUT), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Wait for the session writes of closing `slots` to finish, aborting stragglers. */
async function settleSessionWrites(slots: ReadonlySet<number>): Promise<void> {
  const pending = [...sessionWrites].filter((write) => slots.has(write.slot));
  if (pending.length === 0) return;
  const result = await withTimeout(Promise.all(pending.map((write) => write.settled)), SESSION_WRITE_SETTLE_TIMEOUT_MS);
  if (result === TIMED_OUT) {
    debug.warn('auth', 'A token renewal was still running at sign-out; cancelling it');
    for (const write of pending) write.abort();
  }
}

/**
 * Store the slot's sign-in context on the server. `newSignIn`: a password or
 * pasted token was just signed in with, so whatever the slot still has is an
 * earlier account's, and goes. `sessionKept`: persistSession keeps that
 * sign-in, and its cookie must stay whichever answer comes first.
 * `tokenSignIn`: a sign-in whose tokens a route wrote to the slot is up now,
 * and the remembered session of an earlier one goes.
 */
export async function syncStalwartAuthContext(
  serverUrl: string,
  username: string,
  authHeader: string,
  slot: number,
  { newSignIn = false, sessionKept = false, tokenSignIn = false }: { newSignIn?: boolean; sessionKept?: boolean; tokenSignIn?: boolean } = {},
): Promise<void> {
  // The passthrough context lives on the server; Lite has none. A slot being
  // signed out must not get its context back.
  if (IS_LITE || closingSlots.has(slot)) return;
  try {
    const response = await trackSessionWrite(slot, (signal) => apiFetch('/api/auth/stalwart-context', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ serverUrl, username, authHeader, slot, ...(newSignIn ? { newSignIn, ...(sessionKept ? { sessionKept } : {}) } : {}), ...(tokenSignIn ? { tokenSignIn } : {}) }),
      signal,
    }));

    const data = await response.json().catch(() => ({})) as { error?: string; hint?: string; warning?: string };
    if (!response.ok) {
      // Not debug-gated: without the context every server-side helper
      // answers 401, and this is the only place the browser learns why (#1073).
      const reason = data.hint || data.error || `HTTP ${response.status}`;
      setServerAuthIssue(reason);
      console.warn(`[auth] The server could not store the sign-in context (${response.status}): ${reason}`);
    } else {
      setServerAuthIssue(data.warning ?? null);
      if (data.warning) console.warn(`[auth] ${data.warning}`);
    }
  } catch (error) {
    debug.warn('auth', 'Failed to sync Stalwart auth context:', error);
  }
}

/*
 * Per-slot credential endpoints.
 *
 * The regular build keeps refresh tokens and remembered passwords in encrypted
 * per-slot cookies behind /api/auth/*. The static Lite build has no server and
 * keeps them in web storage instead (lib/auth/lite-tokens.ts). The Lite
 * variants below answer with the same Response shapes the routes do, so every
 * caller's status handling (401 = rejected, 5xx/network = outage) is shared.
 */
function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', ...headers } });
}

function liteErrorStatus(err: LiteLoginError): number {
  switch (err.code) {
    case 'endpoint_missing':
      return 404;
    case 'totp_required':
    case 'invalid_credentials':
    case 'refresh_rejected':
      return 401;
    case 'server_too_old':
      return 409;
    default:
      return err.status && (err.status >= 500 || err.status === 429) ? err.status : 502;
  }
}

/** POST /api/auth/totp-token-exchange - password (+ optional TOTP) to bearer tokens for `slot`. */
export async function exchangePasswordForTokens(params: {
  serverUrl: string;
  username: string;
  password: string;
  totp?: string;
  slot: number;
  redirectUri: string;
  rememberMe: boolean;
}): Promise<Response> {
  const { serverUrl, username, password, totp, slot, redirectUri, rememberMe } = params;
  if (!IS_LITE) {
    return apiFetch('/api/auth/totp-token-exchange', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // server_id isn't passed - the route looks up the server entry by
      // serverUrl, so per-server OAuth still applies for password+TOTP.
      body: JSON.stringify({ serverUrl, username, password, totp, slot, redirectUri, rememberMe }),
    }).then((res) => noteSessionAnswer(res, slot));
  }
  try {
    const tokens = await liteTokenLogin({ serverUrl, username, password, totp, redirectUri });
    // "Remember me" keeps the refresh token across browser restarts
    // (localStorage); otherwise it lives with the tab (sessionStorage).
    // Signing in again to an account replaces its slot's token: that one is revoked (#1571).
    if (tokens.refreshToken) {
      void replaceLiteRefreshToken(slot, { serverUrl, username, refreshToken: tokens.refreshToken, clientId: tokens.clientId ?? getLiteClientId() }, rememberMe, liteRevokesTokens());
    } else {
      void retireLiteRefreshToken(slot, liteRevokesTokens());
    }
    saveLiteAccessToken(slot, tokens.accessToken, tokens.expiresIn, rememberMe);
    return jsonResponse({ access_token: tokens.accessToken, expires_in: tokens.expiresIn, has_refresh_token: !!tokens.refreshToken });
  } catch (err) {
    if (err instanceof LiteLoginError) return jsonResponse({ error: err.code }, liteErrorStatus(err), err.retryAfter ? { 'Retry-After': err.retryAfter } : undefined);
    throw err;
  }
}

/** POST /api/auth/token?slot=N - redeem an OAuth authorization code for `slot`. */
export async function exchangeOAuthCode(params: {
  serverUrl: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  slot: number;
  serverId?: string;
  remember: boolean;
  iss?: string;
}): Promise<Response> {
  const { serverUrl, code, codeVerifier, redirectUri, slot, serverId, remember, iss } = params;
  if (!IS_LITE) {
    return apiFetch(`/api/auth/token?slot=${slot}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        slot,
        ...(serverId ? { server_id: serverId } : {}),
        ...(iss ? { iss } : {}),
        remember,
        // The desktop app signs in to a server only it knows about.
        ...(IS_DESKTOP_BUILD ? { custom_server_url: serverUrl, client_id: readDesktopClientId() } : {}),
      }),
    }).then((res) => noteSessionAnswer(res, slot));
  }
  // The login page parked where and as whom to redeem the code
  // (lib/auth/lite-oauth.ts); without it this is not a flow we started. A
  // code is good for one attempt, so the flow goes either way.
  const flow = readLiteOAuthFlow();
  clearLiteOAuthFlow();
  if (!flow) return jsonResponse({ error: 'missing_flow' }, 400);
  try {
    const tokens = await liteExchangeAuthorizationCode({
      tokenEndpoint: flow.tokenEndpoint,
      code,
      codeVerifier,
      redirectUri: flow.redirectUri,
      clientId: flow.clientId,
    });
    // The username is filled in once the session names the account
    // (nameLiteRefreshToken in loginWithOAuth).
    if (tokens.refreshToken) {
      void replaceLiteRefreshToken(slot, {
        serverUrl,
        username: '',
        refreshToken: tokens.refreshToken,
        clientId: flow.clientId,
        tokenEndpoint: flow.tokenEndpoint,
        revocationEndpoint: flow.revocationEndpoint,
      }, flow.persistent, liteRevokesTokens());
    } else {
      void retireLiteRefreshToken(slot, liteRevokesTokens());
    }
    saveLiteAccessToken(slot, tokens.accessToken, tokens.expiresIn, flow.persistent);
    return jsonResponse({ access_token: tokens.accessToken, expires_in: tokens.expiresIn });
  } catch (err) {
    if (err instanceof LiteLoginError) return jsonResponse({ error: err.code }, liteErrorStatus(err));
    throw err;
  }
}

/**
 * Credentials a remembered session signs back in with: the password (Basic
 * auth), or the access token of a token login (Bearer auth).
 */
type RememberedSession = (
  | { serverUrl: string; username: string; password: string; token?: undefined }
  | { serverUrl: string; username: string; token: string; password?: undefined }
) & {
  /** The session an impersonation handoff opened (set by the server). */
  impersonated?: boolean;
};

/** A client for remembered credentials. */
export function clientForSession(session: RememberedSession): JMAPClient {
  return session.token !== undefined
    ? JMAPClient.withBearer(session.serverUrl, session.token, session.username)
    : new JMAPClient(session.serverUrl, session.username, session.password);
}

/**
 * Whether a sign-in made with "Remember me" unticked lasts until the browser
 * closes (BROWSER_SESSION_SIGN_IN; the server turns it on only with a
 * SESSION_SECRET). Its cookies then have no expiry, and a reload or a new tab
 * restores it from them. Lite keeps such a sign-in with the tab instead.
 * For a sign-in, which happens on a page that has the config already.
 */
export function keepsUntickedSignInNow(): boolean {
  return !IS_LITE && getCachedConfig()?.browserSessionSignIn === true;
}

/** {@link keepsUntickedSignInNow} at start-up, when the config may still be on its way. */
export async function keepsUntickedSignIn(): Promise<boolean> {
  if (IS_LITE) return false;
  if (getCachedConfig()) return keepsUntickedSignInNow();
  try {
    return (await fetchConfig()).browserSessionSignIn === true;
  } catch {
    return false;
  }
}

/**
 * A restore the server refused because the slot has no cookie at all. For a
 * sign-in kept until the browser closes, that means the browser was closed:
 * the sign-in ended as the user chose, not because anything went wrong.
 */
export async function slotCookieGone(res: Response): Promise<boolean> {
  if (res.status !== 401) return false;
  try {
    const { error } = await res.clone().json() as { error?: unknown };
    return error === 'No session' || error === 'No refresh token';
  } catch {
    return false;
  }
}

/**
 * POST /api/auth/session?slot=N - keep a password or access token for `slot`:
 * for 30 days when `remember`, until the browser closes otherwise. Resolves to
 * whether it was kept. When it wasn't, the slot may still hold the session of
 * an earlier account, which a new sign-in then has to clear.
 */
export async function persistSession(slot: number, session: RememberedSession, remember = true): Promise<boolean> {
  if (IS_LITE) {
    // Only reached for a password when the server has no token login: keep
    // the credentials with this tab so a reload does not sign the user out.
    await saveLiteBasicSession(slot, session);
    return true;
  }
  // A slot being signed out must not get its cookie back; sign-out waits for
  // a write still running (login doesn't wait for it, see there).
  if (closingSlots.has(slot)) return false;
  try {
    const res = await trackSessionWrite(slot, (signal) => apiFetch(`/api/auth/session?slot=${slot}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...session, slot, ...(remember ? {} : { remember: false }) }),
      signal,
    })).then((answer) => noteSessionAnswer(answer, slot));
    if (!res.ok) debug.error('Failed to store session: server returned', res.status);
    return res.ok;
  } catch (err) {
    debug.error('Failed to store session:', err);
    return false;
  }
}

/**
 * When the server says each cookie slot signed in, from the sign-in and
 * restore answers. The organisation's maximum session length counts from
 * the server's time in the browser too, so the server never refuses a
 * session before the browser warned (lib/auth/session-age.ts).
 */
const serverSignedInAt = new Map<number, { at: number; newUntil: number }>();

/** How long an answer counts as the sign-in's that just happened. */
const NEW_SIGN_IN_MS = 10 * 60 * 1000;

/**
 * The server's sign-in time for a sign-in to `slot` that just happened, or
 * the browser's clock. An older answer belongs to an earlier sign-in.
 */
export function signedInAtForSlot(slot: number | undefined): number {
  const now = Date.now();
  const server = slot !== undefined ? serverSignedInAt.get(slot) : undefined;
  // By this computer's clock, or, when that is wrong, because the time was news a moment ago.
  return server && (Math.abs(now - server.at) < NEW_SIGN_IN_MS || now < server.newUntil) ? server.at : now;
}

/**
 * Reads what a sign-in, restore or renewal answer says about the session:
 * the server's sign-in time, or that it refused the session because it
 * reached the organisation's maximum length. The login page says so only
 * when no other account stays signed in here; a later successful restore
 * takes the reason back. `accountId`: whose answer it is, when that is known.
 */
export async function noteSessionAnswer(res: Response, slot: number | undefined, accountId?: string): Promise<Response> {
  if (!res.ok && res.status !== 401) return res;
  try {
    const data = await res.clone().json() as { error?: unknown; maxHours?: unknown; signedInAt?: unknown; signed_in_at?: unknown };
    if (res.ok) {
      clearSessionEnd();
      const at = typeof data?.signedInAt === 'number' ? data.signedInAt : data?.signed_in_at;
      if (typeof at === 'number' && Number.isFinite(at) && slot !== undefined) {
        const account = useAccountStore.getState().accounts.find((a) => (accountId ? a.id === accountId : a.cookieSlot === slot));
        const before = serverSignedInAt.get(slot);
        if (before?.at !== at) serverSignedInAt.set(slot, { at, newUntil: account?.signedInAt === at ? 0 : Date.now() + NEW_SIGN_IN_MS });
        if (account && account.signedInAt !== at) useAccountStore.getState().updateAccount(account.id, { signedInAt: at });
      }
    } else if (data?.error === SESSION_TOO_OLD && typeof data.maxHours === 'number') {
      const othersSignedIn = useAccountStore.getState().accounts.some((a) => a.cookieSlot !== slot && a.isConnected);
      if (!othersSignedIn) rememberSessionEnd({ kind: 'max', hours: data.maxHours });
    }
  } catch {
    /* not JSON */
  }
  return res;
}

/** `error` of an answer for an account whose slot now holds another account's sign-in. */
export const SLOT_OF_OTHER_ACCOUNT = 'slot_of_other_account';

function hostOf(url: string): string | null {
  try {
    return new URL(url, window.location.origin).host;
  } catch {
    return null;
  }
}

/** What an answer, or Lite's record, says about the sign-in a slot holds. */
interface SlotSignIn {
  at?: number;
  serverUrl?: string;
  /** The account's name: none while the sign-in is still under way, null when it never got one. */
  name?: string | null;
}

async function signInOf(res: Response): Promise<SlotSignIn & { error?: unknown }> {
  const data = await res.clone().json().catch(() => null) as Record<string, unknown> | null;
  const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);
  const at = data?.signed_in_at ?? data?.signedInAt;
  return {
    at: typeof at === 'number' && data?.unstamped !== true ? at : undefined,
    serverUrl: text(data?.server_url) ?? text(data?.serverUrl),
    name: data?.account === null ? null : text(data?.account) ?? text(data?.username),
    error: data?.error,
  };
}

/**
 * Whose the sign-in a slot holds is, asked for `account`. Another tab can
 * sign the account out and somebody else in to its slot, while this tab goes
 * on with the list it loaded: that account's token must not reach this one's
 * client or server. The same sign-in time settles it. A later sign-in is the
 * account's own when it names the account on its server, and unknown while it
 * has no name yet. Only where the times can't be compared the stored list decides:
 * a tab of an older version writes all of it, its own old view included.
 */
function ownerOf(account: AccountEntry, signIn: SlotSignIn, { lite = false } = {}): 'own' | 'other' | 'unknown' {
  if (signIn.at !== undefined && signIn.at === account.signedInAt) return 'own';
  const otherServer = signIn.serverUrl !== undefined && hostOf(signIn.serverUrl) !== hostOf(account.serverUrl);
  const names = [account.id, ...[account.username, account.email].map((name) => generateAccountId(name, account.serverUrl)), ...(account.serverIdentifiers ?? [])];
  const id = typeof signIn.name === 'string' ? generateAccountId(signIn.name, account.serverUrl).toLowerCase() : null;
  const named = signIn.name === undefined ? null : names.some((name) => name.toLowerCase() === id);
  const listed = storedSlotOwner(account.cookieSlot, account.id);
  if (lite || (signIn.at !== undefined && account.signedInAt !== undefined)) {
    if (otherServer || named === false) return 'other';
    return named || (lite && listed === 'own') ? 'own' : 'unknown';
  }
  if (named && !otherServer) return 'own';
  return listed === 'other' || (named === false && otherServer) ? 'other' : 'own';
}

/** The answer instead of a sign-in that isn't the account's: 409 for another account's, 503 (try again) for one without a name yet. */
function refusal(owner: ReturnType<typeof ownerOf>): Response | null {
  if (owner === 'own') return null;
  return owner === 'other' ? jsonResponse({ error: SLOT_OF_OTHER_ACCOUNT }, 409) : jsonResponse({ error: 'sign_in_under_way' }, 503);
}

/** Runs a request for `entry`'s slot, and hands out no other account's sign-in. */
async function onlyFor(entry: AccountEntry | null | undefined, request: (headers: Record<string, string>) => Promise<Response>): Promise<Response> {
  if (!entry) return request({});
  const account = useAccountStore.getState().getAccountById(entry.id) ?? entry;
  let res = await request(account.signedInAt !== undefined ? { [SIGNED_IN_AT_HEADER]: String(account.signedInAt) } : {});
  if (res.status === 409) {
    const signIn = await signInOf(res);
    if (signIn.error !== OTHER_SIGN_IN) return res;
    const refused = refusal(ownerOf(account, signIn));
    if (refused) return refused;
    res = await request({});
  }
  return (res.ok && refusal(ownerOf(account, await signInOf(res)))) || res;
}

/** The same for Lite, whose record of the slot names the server and login in the clear. */
function refusalInLite(account: AccountEntry | null | undefined, slot: number): Response | null {
  const signIn = account ? liteSlotSignIn(slot) : null;
  return account && signIn ? refusal(ownerOf(account, { serverUrl: signIn.serverUrl, name: signIn.username || undefined }, { lite: true })) : null;
}

/**
 * PUT /api/auth/token?slot=N - renew (or, unless `force`, reuse) the slot's
 * access token. `remember: false` keeps a rotated refresh token in a cookie
 * that ends with the browser session. `account` is whose token it has to be:
 * another account's is answered with 409 {@link SLOT_OF_OTHER_ACCOUNT}.
 */
export function fetchSlotAccessToken(slot: number, opts: { force?: boolean; remember?: boolean; account?: AccountEntry | null } = {}): Promise<Response> {
  // Renewing would write the tokens of a slot being signed out back.
  if (closingSlots.has(slot)) return Promise.resolve(jsonResponse({ error: 'signed_out' }, 401));
  // Tracked from before the wait, so a sign-out can call off a renewal still
  // queued on the lock.
  return trackSessionWrite(slot, (signal) => withTokenLock(slot, async ({ contended }) => {
    // The slot may have started closing during the wait.
    if (closingSlots.has(slot)) return jsonResponse({ error: 'signed_out' }, 401);
    // One at a time across windows: each must send the refresh token the last
    // answer wrote (lib/auth/token-lock.ts). After waiting for another window,
    // what it renewed is what this one wanted: forcing a second renewal this
    // soon can be refused (Rauthy `nbf`, #552).
    const force = opts.force && !contended;
    if (!IS_LITE) {
      const query = `${force ? '&force=true' : ''}${opts.remember === false ? '&remember=false' : ''}`;
      const renewal = renewalSignal(signal);
      return onlyFor(opts.account, (headers) => apiFetch(`/api/auth/token?slot=${slot}${query}`, { method: 'PUT', headers, signal: renewal.signal }))
        .then((res) => noteSessionAnswer(res, slot, opts.account?.id))
        .finally(renewal.done);
    }
    const refused = refusalInLite(opts.account, slot);
    if (refused) return refused;
    // Like the route's cookie cache: a restore resumes with the token it had,
    // since a renewal before the refresh token's `nbf` is refused (#552).
    if (!force) {
      const cached = readLiteAccessToken(slot);
      if (cached) return jsonResponse({ access_token: cached.accessToken, expires_in: cached.expiresIn });
    }
    try {
      const tokens = await liteRefreshTokens(slot);
      // Another tab may have signed somebody else in to the slot meanwhile.
      const refusedNow = refusalInLite(opts.account, slot);
      if (refusedNow) return refusedNow;
      return jsonResponse({ access_token: tokens.accessToken, expires_in: tokens.expiresIn });
    } catch (err) {
      if (err instanceof LiteLoginError) return jsonResponse({ error: err.code }, liteErrorStatus(err));
      throw err; // network failure - callers treat it as an outage, not a rejection
    }
  }, { signal }));
}

/** PUT /api/auth/session[?slot=N] - the slot's remembered password or access token, `account`'s when one is given. */
export async function fetchSlotSession(slot?: number, account?: AccountEntry): Promise<Response> {
  if (!IS_LITE) {
    return onlyFor(account, () => apiFetch(slot === undefined ? '/api/auth/session' : `/api/auth/session?slot=${slot}`, { method: 'PUT' }))
      .then((res) => noteSessionAnswer(res, slot ?? 0, account?.id));
  }
  const stored = await readLiteBasicSession(slot ?? 0);
  return stored ? jsonResponse(stored) : jsonResponse({ error: 'no_session' }, 401);
}

/**
 * After a renewal of `account` was refused because its slot has no refresh
 * token: the answer with the password or pasted token the slot holds for it
 * instead. Another tab may have signed it in again with one, and this tab may
 * have written its own view of the account list over that. Null when the slot
 * holds none; an answer that isn't ok says nothing against the sign-in.
 */
export async function sessionInsteadOfTokens(account: AccountEntry, refused: Response): Promise<Response | null> {
  if (IS_LITE || refused.status !== 401 || (await signInOf(refused)).error !== 'No refresh token') return null;
  const answer = await fetchSlotSession(account.cookieSlot, account);
  if (!answer.ok) return answer.status === 401 ? null : answer;
  return (await sessionMode(answer)) ? answer : null;
}

async function sessionMode(answer: Response): Promise<'basic' | 'token' | null> {
  const session = await answer.clone().json().catch(() => null) as Partial<RememberedSession> | null;
  if (session?.token) return 'token';
  return session?.password ? 'basic' : null;
}

/** The account goes on with what {@link sessionInsteadOfTokens} found. */
export async function goOnWithSession(account: AccountEntry, answer: Response): Promise<void> {
  const authMode = await sessionMode(answer);
  if (authMode) useAccountStore.getState().updateAccount(account.id, { authMode, providerSession: false });
}

/**
 * A sign-in with a code wrote its tokens to the slot of `account` and then
 * broke off, while the account is still open through `client`: the server has
 * set its remembered session aside and dropped its context. The session's
 * answer puts both back; without a session the context is stored again.
 */
export async function restoreSlotSignIn(account: AccountEntry, client: JMAPClient): Promise<void> {
  if (IS_LITE || closingSlots.has(account.cookieSlot)) return;
  try {
    const answer = await fetchSlotSession(account.cookieSlot, account);
    if (await slotCookieGone(answer)) {
      await syncStalwartAuthContext(account.serverUrl, account.username, client.getAuthHeader(), account.cookieSlot);
    } else if (!answer.ok) {
      console.warn(`[auth] The server could not restore the account's sign-in: HTTP ${answer.status}`);
    }
  } catch (error) {
    console.warn('[auth] Could not reach the server to restore the account\'s sign-in:', error);
  }
}

/**
 * DELETE one of the credential endpoints. Resolves to the JSON body, or null
 * when the server could not clear it - reported, since those credentials may
 * then still resume the session. keepalive lets a request that outlives the
 * cleanup timeout finish after the page has navigated away.
 */
async function deleteCredentials(path: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await apiFetch(path, { method: 'DELETE', keepalive: true });
    if (!res.ok) {
      console.warn(`[auth] Sign-out could not clear ${path}: HTTP ${res.status}`);
      return null;
    }
    return await res.json().catch(() => ({}));
  } catch (err) {
    console.warn(`[auth] Sign-out could not reach ${path}:`, err);
    return null;
  }
}

/** The provider logout URL from a token DELETE answer, when it is one a browser may be sent to. */
function readEndSessionUrl(body: Record<string, unknown> | null): string | null {
  const url = body?.end_session_url;
  if (typeof url !== 'string') return null;
  try {
    return new URL(url).protocol === 'https:' ? url : null;
  } catch {
    return null;
  }
}

/**
 * Clear credentials for the closing `slots` once their in-flight session
 * writes have settled, then reopen the slots. `requests` issues the DELETEs
 * and picks the provider logout URL out of the answers.
 */
async function clearClosingSlots(
  slots: ReadonlySet<number>,
  requests: () => Promise<string | null>,
): Promise<string | null> {
  const previous = [...new Set([...slots].map((slot) => credentialCleanups.get(slot)).filter((work) => work !== undefined))];
  const settled = settleSessionWrites(slots);
  const currentCleanup = settled.then(requests);
  const cleanup = Promise.all([...previous, currentCleanup]).then((answers) => answers[answers.length - 1]);
  for (const slot of slots) credentialCleanups.set(slot, cleanup);
  void cleanup.finally(() => {
    for (const slot of slots) if (credentialCleanups.get(slot) === cleanup) credentialCleanups.delete(slot);
  }).catch(() => {});
  try {
    await settled;
    const result = await withTimeout(currentCleanup, CREDENTIAL_CLEANUP_TIMEOUT_MS);
    if (result === TIMED_OUT) {
      console.warn('[auth] Sign-out cleanup is taking long; finishing it in the background');
      return null;
    }
    return result;
  } finally {
    for (const slot of slots) closingSlots.delete(slot);
  }
}

/**
 * Revoke and clear a slot's credentials: the remembered session and the
 * tokens. An account on its password can have tokens there too, from a sign-in
 * with a code that broke off. With `endSession`, resolves to the URL that ends
 * the identity provider's session, when there is one. `accountMoved`: the
 * account signed in again to another slot. A provider may tie the tokens it
 * left here to the new ones and end both, so they are dropped and not revoked
 * (Lite revokes the ones Stalwart itself issued, retireLiteSlot).
 */
export function clearSlotCredentials(slot: number, { endSession = false, accountMoved = false }: { endSession?: boolean; accountMoved?: boolean } = {}): Promise<string | null> {
  closingSlots.add(slot);
  return clearClosingSlots(new Set([slot]), async () => {
    if (IS_LITE) {
      await (accountMoved ? retireLiteSlot : revokeLiteSlot)(slot, liteRevokesTokens());
      return null;
    }
    const [, token] = await Promise.all([
      deleteCredentials(`/api/auth/session?slot=${slot}`),
      deleteCredentials(`/api/auth/token?slot=${slot}${endSession ? '&end_session=true' : ''}${accountMoved ? '&revoke=false' : ''}`),
    ]);
    return readEndSessionUrl(token);
  });
}

/**
 * Clears what releaseSlots said goes with a signed-out account, and opens the
 * slot its entry named again when that is not among them.
 */
export async function clearReleasedSlots(account: AccountEntry, released: number[]): Promise<void> {
  if (!released.includes(account.cookieSlot)) closingSlots.delete(account.cookieSlot);
  await Promise.all(released.map((slot) => clearSlotCredentials(slot)));
}

/**
 * Revoke and clear every slot's credentials. With `endSessionSlot`, resolves
 * to the URL that ends that slot's identity provider session, when there is one.
 */
export function clearAllCredentials(endSessionSlot: number | null): Promise<string | null> {
  const slots = new Set(Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, i) => i));
  for (const slot of slots) closingSlots.add(slot);
  return clearClosingSlots(slots, async () => {
    if (IS_LITE) {
      await revokeAllLiteSessions(liteRevokesTokens());
      return null;
    }
    const endSession = endSessionSlot === null ? '' : `&end_session_slot=${endSessionSlot}`;
    const [, token] = await Promise.all([
      deleteCredentials('/api/auth/session?all=true'),
      deleteCredentials(`/api/auth/token?all=true${endSession}`),
    ]);
    return readEndSessionUrl(token);
  });
}

/**
 * Whether signing `account` out should also end its identity provider
 * session: only for a sign-in through the provider's own login (OAuth code or
 * SSO flow - a password login leaves no provider session to end), only when
 * the page can navigate the whole window (an embedding portal owns SSO and is
 * told through the iframe bridge instead), and not in Lite, which has no
 * server to build the logout request.
 */
export function shouldEndProviderSession(account: AccountEntry | null | undefined): boolean {
  return !!account?.providerSession && !IS_LITE && !isEmbedded();
}

/**
 * The account whose provider session "Sign out of all accounts" ends. A page
 * can make one top-level navigation, so one provider can be visited: the
 * active account's, when it signed in through one, else the first such account
 * in the list. Accounts on that same provider share its browser session and
 * are signed out of it together. Accounts on other providers are signed out of
 * Bulwark and their tokens revoked, but those providers' sessions stay open.
 */
export function pickEndSessionSlot(accounts: AccountEntry[], activeAccountId: string | null): number | null {
  const eligible = accounts.filter((account) => shouldEndProviderSession(account));
  const target = eligible.find((account) => account.id === activeAccountId) ?? eligible[0];
  return target ? target.cookieSlot : null;
}

/** What a slot's cookies give back for a login left signed in. */
export type SlotCredential =
  | { accessToken: string; expiresIn: number; session?: undefined }
  | { session: RememberedSession; accessToken?: undefined; expiresIn?: undefined };

/**
 * The slot's credential: an access token for an OAuth login (the cached one
 * while it lasts), the remembered password or token otherwise. Without one,
 * the server's answer, for the caller to tell an outage from a refusal. When
 * another tab signed the account in again elsewhere, its entry and the
 * credential are that sign-in's.
 */
export async function readSlotCredential(entry: AccountEntry): Promise<SlotRead> {
  const serverUrl = signedInAtOtherServer(entry.id, entry.serverUrl);
  if (serverUrl) useAccountStore.getState().updateAccount(entry.id, { serverUrl });
  const account = serverUrl ? { ...entry, serverUrl } : entry;
  const adoptSignIn = adoptSignInOf(account);
  const read = await readCredentialOf(account);
  if (read.credential) adoptSignIn();
  if (read.credential || (read.answer.status !== 401 && read.answer.status !== 409)) return read;
  const elsewhere = signInElsewhere(account);
  if (!elsewhere) return read;
  useAccountStore.getState().updateAccount(account.id, elsewhere);
  return readSlotCredential({ ...account, ...elsewhere });
}

type SlotRead = { credential: SlotCredential } | { credential: null; answer: Response };

async function readCredentialOf(account: AccountEntry): Promise<SlotRead> {
  if (account.authMode === 'oauth') {
    const answer = await fetchSlotAccessToken(account.cookieSlot, { remember: account.rememberMe, account });
    if (!answer.ok) {
      const instead = await sessionInsteadOfTokens(account, answer);
      if (!instead?.ok) return { credential: null, answer: instead ?? answer };
      await goOnWithSession(account, instead);
      return { credential: { session: await instead.json() } };
    }
    const { access_token, expires_in } = await answer.json();
    return { credential: { accessToken: access_token, expiresIn: expires_in } };
  }
  const answer = await fetchSlotSession(account.cookieSlot, account);
  if (!answer.ok) return { credential: null, answer };
  return { credential: { session: await answer.json() } };
}
