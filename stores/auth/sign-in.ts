import { JMAPClient } from '@/lib/jmap/client';
import { NAME_IN_USE, useAccountStore, type AccountEntry } from '@/stores/account-store';
import { fetchConfig } from '@/hooks/use-config';
import { debug } from '@/lib/debug';
import { accountNamed, generateAccountId, getMaxAccounts, MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { getPathPrefix, getLocaleFromPath, apiFetch } from '@/lib/browser-navigation';
import { notifyParent } from '@/lib/iframe-bridge';
import { mailServerKey } from '@/lib/offline/state';
import { IS_LITE, IS_LITE_STALWART } from '@/lib/lite';
import { checkStoreOwner, clearEvicted, dropEvictedOwner } from '@/lib/offline/state';
import { toAsciiEmail } from '@/lib/idn';
import { generateUUID } from '@/lib/uuid';
import { LoginCancelledError, endsLiteLogin, nameLiteRefreshToken, retireLiteRefreshToken } from '@/lib/auth/lite-tokens';
import { readLiteOAuthFlow } from '@/lib/auth/lite-oauth';
import { releaseHeldSlots } from '@/lib/auth/unfinished-sign-out';
import { whileSigningIn } from '@/lib/auth/sign-in-lock';
import { clearParkedSlotAndRemember, clearSignInTarget, readParkedCookieSlot, readParkedRemember, readSignInTarget } from '@/lib/auth/parked-sign-in';
import type { AuthState, AuthSet, AuthGet } from './types';
import { TokenLoginAnswer, TooManyAttemptsError, signInRetryAt, classifyLoginError, precheckCredentials, signInFailureKey } from './login-errors';
import { STALWART_TOO_OLD } from '@/lib/jmap/core/server-floor';
import { liteRevokesTokens, waitForCredentialCleanup, syncStalwartAuthContext, exchangePasswordForTokens, exchangeOAuthCode, keepsUntickedSignInNow, persistSession, restoreSlotSignIn, clearSlotCredentials, signedInAtForSlot, noteSessionAnswer } from './slot-credentials';
import { holdClient, clients } from './connected-clients';
import { bindClientStatusHandlers } from './client-events';
import { scheduleRefresh } from './refresh-schedule';
import { syncAccountDisplayName, orderIdentities } from './identities';
import { accountIdForSignIn, isOthersSignIn, lastSignInTo, NOT_WAITING, noteSlotSignIn, OTHER_ACCOUNT, ownName, trackSignInTarget, signedInMeanwhile, signInTarget, slotHolder, slotSignedInSince, slotTakenFrom, providerUsername, targetUsername, verifyJoinedSignIn, verifySignInTarget } from './session-ownership';
import { adoptProviderSession, startEmailStoreLoad, activateSession } from './session-activation';

/** The sign-in entry points: password, token, OAuth, server-side SSO and the hand-offs. */

interface PasswordSignIn {
  serverUrl: string;
  username: string;
  password: string;
  totp: string | undefined;
  rememberMe: boolean;
  cookieSlot: number;
  /** Null until it is certain whose sign-in this is: a renewal would be that account's. */
  accountId: () => string | null;
  /** Asked right before the request that writes tokens to the slot; throws when that is somebody else's by now. */
  claimSlot?: () => void;
  /** Told once tokens for the sign-in are in the slot. */
  onTokens: () => void;
}

type TokenExchange = { accessToken: string; expiresIn: number } | { accessToken: null; unavailable: boolean };

/**
 * Stalwart takes the MFA code only through the structured login endpoint
 * (handled server-side), which exchanges it for tokens. Answers that end
 * the sign-in are thrown, and so is every failure of a sign-in with a
 * code: there is no other way to send one. The rest say whether the
 * server has no token login (`unavailable`), for the Basic fallback of a
 * password-only sign-in.
 */
async function exchangePassword({ serverUrl, username, password, totp, rememberMe, cookieSlot, claimSlot }: PasswordSignIn): Promise<TokenExchange> {
  try {
    // The callback URL the OAuth client already registers; the route
    // needs an identical redirect URI for the login + token-exchange
    // steps (and registered when require_client_registration is on).
    // Lite on Stalwart uses the mount root instead: one locale-free
    // URI per Application for the admin to register.
    const redirectUri = typeof window === 'undefined'
      ? ''
      : IS_LITE_STALWART
        ? `${window.location.origin}${getPathPrefix()}/`
        : `${window.location.origin}${getPathPrefix()}/${getLocaleFromPath()}/auth/callback`;
    const tokenRes = await whileSigningIn(async () => {
      claimSlot?.();
      return exchangePasswordForTokens({ serverUrl, username, password, totp, slot: cookieSlot, redirectUri, rememberMe });
    });
    if (tokenRes.ok) {
      const { access_token, expires_in, has_refresh_token } = await tokenRes.json();
      debug.log('auth', 'TOTP login exchanged for token-based auth (has_refresh_token=' + has_refresh_token + ')');
      return { accessToken: access_token, expiresIn: expires_in };
    }
    if (tokenRes.status === 429) throw new TooManyAttemptsError(tokenRes.headers.get('Retry-After'));
    const errorBody = await tokenRes.json().catch(() => ({ error: 'unknown' }));
    if (errorBody?.error === 'server_too_old') throw new Error(STALWART_TOO_OLD);
    // A correct password with a missing/invalid MFA token surfaces as
    // a TOTP prompt rather than a generic failure.
    if (errorBody?.error === 'totp_required') {
      throw new Error('TOTP_REQUIRED');
    }
    // The server took the password and code but would not issue
    // tokens (in Lite: an OAuth client with a secret, which a
    // browser cannot send).
    if (totp && errorBody?.error === 'token_exchange_failed') {
      throw new Error('TOKEN_EXCHANGE_FAILED');
    }
    // Any other answer to a sign-in with a code is the server's
    // verdict: a refused authorization request (OAuth client, redirect
    // URI or scope) would otherwise end as "This code is wrong" for a
    // right code (#1750). A server without the endpoint (404) cannot
    // take a code at all.
    if (totp) {
      debug.warn('auth', 'TOTP login refused by the server:', tokenRes.status, errorBody);
      throw new TokenLoginAnswer(
        errorBody?.error === 'invalid_credentials' ? 'Invalid username or password'
          : errorBody?.error === 'login_failed' || tokenRes.status === 404 ? 'LOGIN_REFUSED'
            : `Token login failed: ${tokenRes.status}`,
      );
    }
    debug.warn('auth', 'Token login exchange failed, trying basic auth:', tokenRes.status, errorBody);
    return { accessToken: null, unavailable: tokenRes.status === 404 };
  } catch (err) {
    if (err instanceof TokenLoginAnswer || err instanceof TooManyAttemptsError || endsLiteLogin(err)) throw err;
    if (err instanceof Error && (err.message === 'TOTP_REQUIRED' || err.message === 'TOKEN_EXCHANGE_FAILED' || err.message === STALWART_TOO_OLD || err.message === NOT_WAITING)) throw err;
    if (err instanceof SlotGivenAwayError) throw err;
    if (totp) throw err;
    // Unreachable (a server without /api/auth rarely answers CORS).
    debug.warn('auth', 'Token login exchange error, trying basic auth:', err);
    return { accessToken: null, unavailable: true };
  }
}

/**
 * A connected client for a typed password (and code): on tokens when the
 * server hands them out for it, over Basic auth otherwise.
 */
async function connectWithPassword(get: AuthGet, signIn: PasswordSignIn): Promise<{
  client: JMAPClient;
  /** The access token of a sign-in that went over to tokens. */
  token: { accessToken: string; expiresIn: number } | null;
  /**
   * Lite keeps a Basic password for the tab only when the server has
   * no token login to use instead; a token login that failed for
   * another reason must not leave the password in web storage.
   */
  tokenLoginUnavailable: boolean;
}> {
  const { serverUrl, username, password, totp } = signIn;
  // Lite has no session cookie to remember a password in, so every
  // password login goes through Stalwart's token flow and only a
  // refresh token is kept: localStorage with "remember me", the tab's
  // sessionStorage without it (lib/auth/lite-tokens.ts). Servers
  // without the endpoint fall back to Basic auth below.
  if (!totp && !IS_LITE) {
    if (await precheckCredentials(serverUrl, { username, password })) {
      throw new Error('Invalid username or password');
    }
    const client = new JMAPClient(serverUrl, username, password);
    await client.connect();
    return { client, token: null, tokenLoginUnavailable: false };
  }

  const exchange = await exchangePassword(signIn);
  if (exchange.accessToken !== null) {
    signIn.onTokens();
    const client = JMAPClient.withBearer(serverUrl, exchange.accessToken, username, async () => {
      const accountId = signIn.accountId();
      return accountId ? get().refreshAccessToken({ accountId }) : null;
    }, exchange.expiresIn);
    await client.connect();
    return { client, token: exchange, tokenLoginUnavailable: false };
  }
  // Lite on a server without token login (or one that blocks the
  // browser's /api/auth call): plain Basic auth; the session is
  // then kept with the tab only, see persistSession.
  const client = new JMAPClient(serverUrl, username, password);
  await client.connect();
  return { client, token: null, tokenLoginUnavailable: exchange.unavailable };
}

/**
 * A new account the full account list would turn away at the end, refused
 * before the sign-in writes anything to a slot.
 */
function refuseNewAccountPastLimit(username: string, serverUrl: string): void {
  const accountStore = useAccountStore.getState();
  const max = getMaxAccounts();
  if (accountStore.accounts.length >= max && !accountStore.hasAccount(username, serverUrl)) {
    throw new Error(`Maximum of ${max} accounts reached`);
  }
}

/**
 * With every slot in use the next number is past the last one, which the
 * routes would take as slot 0, someone else's: refused before anything is
 * written. A provider sign-in learns its account only once it is redeemed,
 * and in a support session the accounts set aside hold slots too.
 */
function refuseSlotPastLast(slot: number): void {
  if (slot >= MAX_ACCOUNT_SLOTS) throw new Error(`Maximum of ${MAX_ACCOUNT_SLOTS} accounts reached`);
}

/**
 * What a failed sign-in leaves. A sign-out during the attempt (its slot went
 * to the account on screen) may already have put another account up, with
 * its client held: that one stays as it is.
 */
function failedSignIn(get: AuthGet, error: string | null, reason: unknown): Partial<AuthState> {
  releaseHeldSlots();
  const { activeAccountId, client } = get();
  const failure = { isLoading: false, error, signInRetryAt: signInRetryAt(reason) ?? null };
  if (activeAccountId && client && clients.get(activeAccountId) === client) return failure;
  return { ...failure, isAuthenticated: false, isRateLimited: false, rateLimitUntil: null, client: null };
}

/** A slot whose cookies a sign-in wrote, and whose sign-in was there right before that request (lastSignInTo). */
interface WrittenSlot { slot: number; before: string | undefined }

class SlotGivenAwayError extends Error {}

/** Another window signed in to the slot this one had picked for a new account. */
const slotGivenAway = (picked: string | undefined, before: string | undefined) => !!before && before !== picked;

/**
 * Sends the request whose answer writes a sign-in, once no sign-out and no other sign-in is in the
 * way. Only then is it asked whether the slot is still `target`'s; a new account whose slot another
 * window took meanwhile gets the next free one.
 */
async function writeSlot(picked: number, target: AccountEntry | undefined, request: (slot: number) => Promise<Response>): Promise<{ res: Response; written: WrittenSlot }> {
  for (let slot = picked; ;) {
    refuseSlotPastLast(slot);
    const whenPicked = lastSignInTo(slot);
    await waitForCredentialCleanup(slot);
    const done = await whileSigningIn(async () => {
      if (slotTakenFrom(target, slot)) throw new Error(NOT_WAITING);
      const before = lastSignInTo(slot);
      if (!target && slotGivenAway(whenPicked, before)) return null;
      return { res: await request(slot), written: { slot, before } };
    });
    if (done) return done;
    slot = useAccountStore.getState().getNextCookieSlot();
  }
}

/**
 * A sign-in that failed after its tokens went to a slot leaves none there. A slot whose account is
 * signed in, here or by another tab meanwhile, is left alone. Another tab whose own sign-in to the
 * same free slot isn't listed yet isn't seen: that account has to sign in again.
 */
function clearFailedSignIn({ slot, before }: WrittenSlot): void {
  if (!slotSignedInSince(slot, before)) void clearSlotCredentials(slot);
}

/** The server the account's client is signed in at, for what its page changes there. The list can name another one on that host. */
function usedServer(account: AccountEntry): string {
  const url = clients.get(account.id)?.getServerUrl?.();
  return url && mailServerKey(url) !== mailServerKey(account.serverUrl) ? url : account.serverUrl;
}

export function signInActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'login' | 'loginWithToken' | 'loginWithOAuth' | 'loginWithServerSso' | 'loginWithDesktopHandoff' | 'loginWithWebAppHandoff' | 'updateBasicPassword' | 'moveBasicSessionToTokens' | 'signInRestoredAccount'> {
  return {
    login: async (serverUrl, typedUsername, password, totp, rememberMe, targetId) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      const emailStore = startEmailStoreLoad();

      // Sign in with the ASCII (punycode) form of an IDN domain, the form
      // Stalwart stores and reports back in the session and identities, so
      // `user@bücher.de` and `user@xn--bcher-kva.de` are one account (#1100).
      const username = toAsciiEmail(typedUsername);
      const accountIdTyped = generateAccountId(username, serverUrl);
      let accountId = accountIdTyped;
      let slotWritten = false;
      let used: WrittenSlot | null = null;
      // The slot of a sign-in under a name its account doesn't have here.
      let ownSlot: number | null = null;

      try {
        // Resolve account/slot info up front so the TOTP exchange can target
        // the right per-account refresh-token cookie slot.
        const accountStore = useAccountStore.getState();
        const waiting = signInTarget(serverUrl, targetId);
        // Signed in by another tab meanwhile, it waits no longer. The mail
        // server checks this password all the same: it is one more sign-in to
        // the account, as from the plain form.
        const joined = waiting && signedInMeanwhile(waiting);
        const already = joined && ownName(joined) === accountIdTyped ? joined : undefined;
        const target = already ? undefined : waiting;
        const named = already ?? accountNamed(accountStore.accounts, username, serverUrl);
        // Without a target, one renamed on the server still has the id made from this name.
        const account = target ?? named ?? accountStore.getAccountById(accountId);
        accountId = account?.id ?? accountId;
        // Then only the server can tell whose name it is. Until it did,
        // nothing goes to the account's slot.
        const otherName = !!account && (account !== named || (!target && !already && account.id !== accountIdTyped));
        if (!account) refuseNewAccountPastLimit(username, serverUrl);
        const cookieSlot = account && !otherName ? account.cookieSlot : accountStore.getNextCookieSlot();
        refuseSlotPastLast(cookieSlot);
        if (otherName) ownSlot = cookieSlot;
        let verified = !otherName && !already;
        const whenPicked = lastSignInTo(cookieSlot);
        const claimSlot = () => {
          if (slotTakenFrom(target, cookieSlot)) throw new Error(NOT_WAITING);
          if (already && signedInMeanwhile(already)?.cookieSlot !== cookieSlot) throw new Error(NOT_WAITING);
          const before = lastSignInTo(cookieSlot);
          if ((!account || otherName) && slotGivenAway(whenPicked, before)) throw new SlotGivenAwayError();
          used = { slot: cookieSlot, before };
        };
        await waitForCredentialCleanup(cookieSlot);
        claimSlot();
        const { client, token, tokenLoginUnavailable } = await connectWithPassword(get, {
          serverUrl, username, password, totp, rememberMe: !!rememberMe, cookieSlot,
          accountId: () => (verified ? accountId : null),
          claimSlot,
          onTokens: () => { slotWritten = true; },
        });
        const upgradedToOAuth = token !== null;

        if (target) {
          try {
            if (named && named !== target) {
              client.disconnect();
              throw new Error(OTHER_ACCOUNT);
            }
            await verifySignInTarget(get, client, target, { ownSlot: otherName });
          } catch (error) {
            // Whether it could be a new account: not under a name an entry here goes by for somebody else.
            const free = named && named !== target ? !isOthersSignIn(client, named) : !accountStore.getAccountById(accountIdTyped);
            throw error instanceof Error && error.message === OTHER_ACCOUNT && !free ? new Error(NAME_IN_USE) : error;
          }
        } else {
          if (already) await verifyJoinedSignIn(get, client, already, slotWritten);
          const id = await accountIdForSignIn(client, username, serverUrl);
          if (!already) accountId = id;
        }
        verified = true;
        if (otherName) slotWritten = true;

        // The remembered session only matters for the next visit, so the
        // sign-in doesn't wait for it (sign-out waits for its write). In
        // Lite a Basic session is kept for the tab (sessionStorage) on a
        // server without token login, so a reload does not sign the user
        // out; the regular build only writes the cookie when the user asked
        // to be remembered, or, unticked, when the admin keeps such a
        // sign-in until the browser closes.
        const sessionWrite = (IS_LITE ? tokenLoginUnavailable : rememberMe || keepsUntickedSignInNow()) && !upgradedToOAuth
          ? persistSession(cookieSlot, { serverUrl, username, password }, !!rememberMe)
          : null;

        await activateSession(set, get, {
          client,
          serverUrl,
          username,
          accountId,
          cookieSlot,
          authMode: upgradedToOAuth ? 'oauth' : 'basic',
          rememberMe: !!rememberMe,
          providerSession: false,
          target,
          identities: client.getIdentities(),
          token,
          emailStore,
          sessionWrite,
        });
        return true;
      } catch (error) {
        // Nothing was sent yet, a code is still good.
        if (error instanceof SlotGivenAwayError) return get().login(serverUrl, typedUsername, password, totp, rememberMe, targetId);
        debug.error('Login error:', error);
        if (slotWritten && used) {
          const open = ownSlot === null ? useAccountStore.getState().getAccountById(accountId) : undefined;
          const openClient = clients.get(accountId);
          if (open && openClient) void restoreSlotSignIn(open, openClient);
          else clearFailedSignIn(used);
        }
        set(failedSignIn(get, error instanceof LoginCancelledError ? null : classifyLoginError(error), error));
        return false;
      }
    },

    loginWithToken: async (serverUrl, typedToken, rememberMe, targetId) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      const emailStore = startEmailStoreLoad();

      // Pasted tokens often come with the scheme or surrounding whitespace.
      const token = typedToken.trim().replace(/^Bearer\s+/i, '');

      try {
        const target = signInTarget(serverUrl, targetId);
        if (!token || /\s/.test(token) || await precheckCredentials(serverUrl, { token })) {
          throw new Error('INVALID_TOKEN');
        }

        // No refresh callback: a pasted token cannot be renewed.
        const client = JMAPClient.withBearer(serverUrl, token, '');
        try {
          await client.connect();
        } catch (err) {
          if (err instanceof Error && /^Authentication failed|: 40[13]$/.test(err.message)) {
            throw new Error('INVALID_TOKEN', { cause: err });
          }
          throw err;
        }

        await verifySignInTarget(get, client, target);
        const sessionName = client.getSessionUsername() || client.getUsername();
        const username = target ? await targetUsername(client, target, sessionName) : sessionName;
        if (!username) throw new Error('The server did not name the account');

        const accountStore = useAccountStore.getState();
        const accountId = target?.id ?? await accountIdForSignIn(client, username, serverUrl);
        if (!accountStore.getAccountById(accountId)) refuseNewAccountPastLimit(username, serverUrl);
        const cookieSlot = accountStore.getAccountById(accountId)?.cookieSlot ?? accountStore.getNextCookieSlot();
        refuseSlotPastLast(cookieSlot);
        await waitForCredentialCleanup(cookieSlot);
        if (slotTakenFrom(target, cookieSlot)) throw new Error(NOT_WAITING);

        // Lite keeps the token with the tab either way, like its Basic
        // sessions; the regular build only when asked to remember it, or
        // until the browser closes when the admin allows that.
        const sessionWrite = IS_LITE || rememberMe || keepsUntickedSignInNow()
          ? persistSession(cookieSlot, { serverUrl, username, token }, !!rememberMe)
          : null;

        await activateSession(set, get, {
          client,
          serverUrl,
          username,
          accountId,
          cookieSlot,
          authMode: 'token',
          rememberMe: !!rememberMe,
          providerSession: false,
          target,
          identities: client.getIdentities(),
          // A pasted token is never renewed: the user signs in again once
          // the server stops accepting it.
          token: null,
          emailStore,
          sessionWrite,
        });
        return true;
      } catch (error) {
        debug.error('Token login error:', error);
        set(failedSignIn(get, error instanceof Error && error.message === 'INVALID_TOKEN' ? 'invalid_token' : classifyLoginError(error), error));
        return false;
      }
    },

    loginWithOAuth: async (serverUrl, code, codeVerifier, redirectUri, serverId, iss) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      const emailStore = startEmailStoreLoad();

      // Lite: the slot whose refresh token this attempt wrote, until the
      // session has named its account.
      let unnamedLiteSlot: number | null = null;
      let written: WrittenSlot | null = null;

      try {
        // The slot the login page parked before leaving for the provider,
        // or the next free one. Another tab may have given the parked slot
        // to an account of its own by the time the provider sends us back.
        const accountStore = useAccountStore.getState();
        const target = signInTarget(serverUrl, readSignInTarget());
        const parkedSlot = readParkedCookieSlot(MAX_ACCOUNT_SLOTS);
        const picked = target?.cookieSlot
          ?? (parkedSlot !== null && !slotHolder(parkedSlot) ? parkedSlot : accountStore.getNextCookieSlot());
        // The login page parks "Remember me" when the box is offered. Lite
        // parks it with its own flow, whose tokens follow it.
        const remember = IS_LITE ? readLiteOAuthFlow()?.persistent ?? true : readParkedRemember();
        const { res: tokenRes, written: toSlot } = await writeSlot(picked, target, (slot) => exchangeOAuthCode({ serverUrl, code, codeVerifier, redirectUri, slot, serverId, remember, iss }));
        const { slot } = toSlot;

        if (!tokenRes.ok) {
          throw tokenRes.status === 429 ? new TooManyAttemptsError(tokenRes.headers.get('Retry-After')) : new Error('token_exchange_failed');
        }
        written = toSlot;
        if (IS_LITE) unnamedLiteSlot = slot;

        const { access_token, expires_in } = await tokenRes.json();

        // The account id comes from the session, so the refresh hook reads
        // it once it is known below. A renewal without it would be the
        // active account's.
        let boundAccountId: string | undefined;
        const client = JMAPClient.withBearer(serverUrl, access_token, '', async () => (boundAccountId ? get().refreshAccessToken({ accountId: boundAccountId }) : null), expires_in);
        await client.connect();

        const jmapUsername = client.getUsername();
        await verifySignInTarget(get, client, target);
        const ordered = orderIdentities(await client.getIdentities(), jmapUsername);
        // For OAuth/OIDC, the JMAP session account name may be the
        // preferred_username claim rather than the real email address.
        // Prefer the email from the primary identity when available.
        const name = providerUsername(client, ordered.primaryIdentity?.email, serverUrl);
        const username = target ? await targetUsername(client, target, name) : name;
        const accountId = target?.id ?? await accountIdForSignIn(client, username, serverUrl, slot);
        if (IS_LITE) {
          nameLiteRefreshToken(slot, username);
          unnamedLiteSlot = null;
        }

        boundAccountId = accountId;

        await activateSession(set, get, {
          client,
          serverUrl,
          username,
          accountId,
          // The refresh-token cookie was written to `slot`.
          cookieSlot: slot,
          authMode: 'oauth',
          rememberMe: remember,
          providerSession: true,
          target,
          identities: ordered,
          token: { accessToken: access_token, expiresIn: expires_in },
          emailStore,
        });
        notifyParent('sso:auth-success', { username });

        clearParkedSlotAndRemember();

        return true;
      } catch (error) {
        debug.error('OAuth login error:', error);
        // The code was redeemed but the session never came up: nothing owns
        // the refresh token the exchange stored.
        if (unnamedLiteSlot !== null) void retireLiteRefreshToken(unnamedLiteSlot, liteRevokesTokens());
        else if (written) clearFailedSignIn(written);
        const errorMsg = signInFailureKey(error);
        notifyParent('sso:auth-failure', { error: errorMsg });
        set(failedSignIn(get, errorMsg, error));
        return false;
      } finally {
        clearSignInTarget();
      }
    },

    loginWithServerSso: async (code, state, iss) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      let written: WrittenSlot | null = null;

      try {
        // Server-side SSO: the server holds the PKCE verifier in an encrypted cookie.
        // Pass the next-free cookie slot so /api/auth/sso/complete writes the refresh
        // token to the correct per-account jmap_rt_<slot> cookie. Without this the
        // route hardcoded slot 0, which broke "+ Add Account" by overwriting the
        // first account's refresh-token cookie.
        const accountStore = useAccountStore.getState();
        const targetId = readSignInTarget();
        const target = targetId ? accountStore.getAccountById(targetId) : undefined;
        if (targetId && !target?.awaitingSignIn) throw new Error(NOT_WAITING);
        // Both at once. A config that fails is looked at once the exchange has
        // answered: its tokens have to go then.
        const configured = fetchConfig();
        configured.catch(() => {});
        const { res: ssoRes, written: toSlot } = await writeSlot(target?.cookieSlot ?? accountStore.getNextCookieSlot(), target, (slot) => apiFetch('/api/auth/sso/complete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          credentials: 'include',
          body: JSON.stringify({ code, state, slot, ...(iss ? { iss } : {}) }),
        }).then((res) => noteSessionAnswer(res, slot)));

        if (ssoRes.status === 429) throw new TooManyAttemptsError(ssoRes.headers.get('Retry-After'));
        if (!ssoRes.ok) {
          const errorData = await ssoRes.json().catch(() => ({ error: 'token_exchange_failed' }));
          throw new Error(errorData.error || 'token_exchange_failed');
        }
        written = toSlot;
        const config = await configured;

        // `remember` is what the login page chose when the flow started.
        const { access_token, expires_in, remember, server_url } = await ssoRes.json();

        // The server the sign-in was for: with a server list it isn't the global one.
        const ssoServerUrl = typeof server_url === 'string' && server_url ? server_url : config.jmapServerUrl;

        if (!ssoServerUrl) {
          throw new Error('Server URL not configured');
        }

        await adoptProviderSession(set, get, { serverUrl: ssoServerUrl, accessToken: access_token, expiresIn: expires_in, remember, slot: toSlot.slot });
        return true;
      } catch (error) {
        debug.error('Server SSO login error:', error);
        if (written) clearFailedSignIn(written);
        const errorMsg = signInFailureKey(error);
        notifyParent('sso:auth-failure', { error: errorMsg });
        set(failedSignIn(get, errorMsg, error));
        return false;
      } finally {
        clearSignInTarget();
      }
    },

    loginWithDesktopHandoff: async (code, verifier, { remember, rememberPassword, allowedServers, customServersAllowed }) => {
      if (IS_LITE) return 'failed';
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      let written: WrittenSlot | null = null;
      try {
        const targetId = readSignInTarget();
        const target = targetId ? useAccountStore.getState().getAccountById(targetId) : undefined;
        if (targetId && !target?.awaitingSignIn) throw new Error(NOT_WAITING);
        const { res, written: toSlot } = await writeSlot(target?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot(), target, (slot) => apiFetch('/api/auth/desktop-handoff/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, code_verifier: verifier, slot, remember, allowed_servers: allowedServers, custom_servers_allowed: customServersAllowed }),
        }).then((answer) => noteSessionAnswer(answer, slot)));
        if (!res.ok) {
          const refusal = (await res.json().catch(() => null)) as { error?: string } | null;
          set({ isLoading: false, error: null });
          return refusal?.error === 'blocked_by_policy' ? 'blocked' : 'failed';
        }
        const parked = await res.json();
        if (parked.flow === 'password') {
          // A password the browser checked a moment ago, down the same path as a typed one.
          return (await get().login(parked.server_url, parked.username, parked.password, undefined, rememberPassword, ...(targetId ? [targetId] as const : []))) ? 'ok' : 'failed';
        }
        written = toSlot;
        await adoptProviderSession(set, get, {
          serverUrl: parked.server_url,
          accessToken: parked.access_token,
          expiresIn: parked.expires_in,
          remember: parked.remember,
          slot: toSlot.slot,
          ...(parked.password_login ? { typedUsername: parked.username } : {}),
        });
        return 'ok';
      } catch (error) {
        debug.error('Desktop hand-off login error:', error);
        if (written) clearFailedSignIn(written);
        set(failedSignIn(get, signInFailureKey(error), error));
        return 'failed';
      } finally {
        clearSignInTarget();
      }
    },

    loginWithWebAppHandoff: async (state, code, verifier) => {
      if (IS_LITE) return { kind: 'failed' };
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      let written: WrittenSlot | null = null;
      try {
        const targetId = readSignInTarget();
        const target = targetId ? useAccountStore.getState().getAccountById(targetId) : undefined;
        if (targetId && !target?.awaitingSignIn) throw new Error(NOT_WAITING);
        const picked = target?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot();
        if (picked >= MAX_ACCOUNT_SLOTS) {
          set({ isLoading: false, error: null });
          return { kind: 'failed' };
        }
        const { res, written: toSlot } = await writeSlot(picked, target, (slot) => apiFetch('/api/auth/handoff/web-app', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state, code, code_verifier: verifier, slot }),
        }).then((answer) => noteSessionAnswer(answer, slot)));
        if (!res.ok) {
          const refusal = (await res.json().catch(() => null)) as { error?: string; tries_left?: number } | null;
          set({ isLoading: false, error: null });
          if (refusal?.error === 'wrong_code' && typeof refusal.tries_left === 'number') return { kind: 'wrong_code', triesLeft: refusal.tries_left };
          if (refusal?.error === 'not_ready') return { kind: 'not_ready' };
          if (refusal?.error === 'invalid_code') return { kind: 'expired' };
          return { kind: 'failed' };
        }
        written = toSlot;
        const signedIn = await res.json();
        await adoptProviderSession(set, get, {
          serverUrl: signedIn.server_url,
          accessToken: signedIn.access_token,
          expiresIn: signedIn.expires_in,
          remember: signedIn.remember,
          slot: toSlot.slot,
        });
        return { kind: 'ok' };
      } catch (error) {
        debug.error('Web app hand-off login error:', error);
        if (written) clearFailedSignIn(written);
        const key = signInFailureKey(error);
        set(failedSignIn(get, key, error));
        return key === 'server_too_old' ? { kind: 'failed', reason: 'server_too_old' } : { kind: 'failed' };
      } finally {
        clearSignInTarget();
      }
    },

    updateBasicPassword: async (newPassword) => {
      const { client, activeAccountId } = get();
      const account = activeAccountId ? useAccountStore.getState().getAccountById(activeAccountId) : undefined;
      if (!client || !account || account.authMode !== 'basic') return;
      client.updateBasicAuth(newPassword);
      const serverUrl = usedServer(account);
      await syncStalwartAuthContext(serverUrl, account.username, client.getAuthHeader(), account.cookieSlot);
      if (account.rememberMe || IS_LITE || keepsUntickedSignInNow()) {
        await persistSession(account.cookieSlot, { serverUrl, username: account.username, password: newPassword }, account.rememberMe);
      }
      useAccountStore.getState().updateAccount(account.id, { serverUrl, signInId: generateUUID() });
      noteSlotSignIn(account.id);
    },

    moveBasicSessionToTokens: async (password, code) => {
      const { client, activeAccountId, isDemoMode } = get();
      const account = activeAccountId ? useAccountStore.getState().getAccountById(activeAccountId) : undefined;
      if (!client || !account || account.authMode !== 'basic' || isDemoMode || IS_LITE) return;
      // A session on an app password goes on working, with its right to the settings.
      if (client.getBasicPassword() !== password) return;
      const { id: accountId, username, cookieSlot, rememberMe } = account;
      const serverUrl = usedServer(account);
      const exchange = await exchangePassword({
        serverUrl, username, password, totp: code, rememberMe, cookieSlot, accountId: () => accountId, onTokens: () => {},
      });
      if (exchange.accessToken === null) throw new Error('TOKEN_EXCHANGE_FAILED');
      // Signed out meanwhile: the tokens just written to the slot go too, unless an account owns it.
      if (clients.get(accountId) !== client) {
        if (!slotHolder(cookieSlot)) void clearSlotCredentials(cookieSlot);
        return;
      }
      const { accessToken, expiresIn } = exchange;
      const renew = () => get().refreshAccessToken({ accountId });
      client.upgradeToBearer(accessToken, renew);
      client.updateAccessToken(accessToken, expiresIn);
      useAccountStore.getState().updateAccount(accountId, { serverUrl, authMode: 'oauth', providerSession: false, signInId: generateUUID() });
      if (get().activeAccountId === accountId) {
        set({ authMode: 'oauth', accessToken, tokenExpiresAt: Date.now() + expiresIn * 1000 });
      }
      noteSlotSignIn(accountId);
      scheduleRefresh(expiresIn, renew, accountId);
      await syncStalwartAuthContext(serverUrl, username, client.getAuthHeader(), cookieSlot, { tokenSignIn: true });
    },

    signInRestoredAccount: async (accountId, password, rememberMe) => {
      const accountStore = useAccountStore.getState();
      const account = accountStore.getAccountById(accountId);
      if (!account || account.authMode !== 'basic' || clients.has(accountId)) return false;
      trackSignInTarget(account);
      const { serverUrl, username, cookieSlot } = account;
      await waitForCredentialCleanup(cookieSlot);
      if (slotTakenFrom(account, cookieSlot)) return false;
      try {
        if (await precheckCredentials(serverUrl, { username, password })) return false;
      } catch (err) {
        if (err instanceof TooManyAttemptsError) return false;
        throw err;
      }
      const client = new JMAPClient(serverUrl, username, password);
      try {
        await client.connect();
        await verifySignInTarget(get, client, account);
        await checkStoreOwner(accountId, client, serverUrl);
        await verifySignInTarget(get, client, account);
      } catch (err) {
        debug.error(`Failed to sign in to restored account ${accountId}:`, err);
        client.disconnect();
        return err instanceof Error && err.message === STALWART_TOO_OLD ? 'server_too_old' : false;
      }
      // Without a remembered session the next reload would drop the account
      // again, like any sign-in made without "Remember me" (unless the admin
      // keeps those until the browser closes).
      const [kept, contextStored] = await Promise.all([
        rememberMe || IS_LITE || keepsUntickedSignInNow() ? persistSession(cookieSlot, { serverUrl, username, password }, rememberMe) : null,
        syncStalwartAuthContext(serverUrl, username, client.getAuthHeader(), cookieSlot, {
          newSignIn: true,
          sessionKept: rememberMe || keepsUntickedSignInNow(),
        }),
      ]);
      // An earlier account's session is still in the slot, for a reload to open.
      const earlierGone = kept === false
        ? await syncStalwartAuthContext(serverUrl, username, client.getAuthHeader(), cookieSlot, { newSignIn: true })
        : kept ?? contextStored;
      // As every sign-in ends: an account gone or a slot taken meanwhile
      // keeps nothing of this one.
      try {
        await verifySignInTarget(get, client, account);
      } catch {
        return false;
      }
      clearEvicted(accountId);
      dropEvictedOwner(accountId);
      holdClient(accountId, client);
      bindClientStatusHandlers(client, set, get, accountId);
      accountStore.updateAccount(accountId, {
        awaitingSignIn: false, isConnected: true, hasError: false, errorMessage: undefined,
        rememberMe, lastLoginAt: Date.now(), signedInAt: signedInAtForSlot(cookieSlot),
        signInId: generateUUID(),
      });
      noteSlotSignIn(accountId, { earlierGone });
      void syncAccountDisplayName(accountId, client);
      set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
      return true;
    },
  };
}
