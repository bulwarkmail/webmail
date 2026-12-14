import { JMAPClient } from '@/lib/jmap/client';
import { useAccountStore } from '@/stores/account-store';
import { fetchConfig } from '@/hooks/use-config';
import { debug } from '@/lib/debug';
import { generateAccountId, getMaxAccounts, MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { getPathPrefix, getLocaleFromPath, apiFetch } from '@/lib/browser-navigation';
import { notifyParent } from '@/lib/iframe-bridge';
import { IS_LITE, IS_LITE_STALWART } from '@/lib/lite';
import { checkStoreOwner, clearEvicted, dropEvictedOwner } from '@/lib/offline/state';
import { toAsciiEmail } from '@/lib/idn';
import { nameLiteRefreshToken, retireLiteRefreshToken, retireLiteSlot } from '@/lib/auth/lite-tokens';
import { readLiteOAuthFlow } from '@/lib/auth/lite-oauth';
import { clearParkedSlotAndRemember, clearSignInTarget, readParkedCookieSlot, readParkedRemember, readSignInTarget } from '@/lib/auth/parked-sign-in';
import type { AuthState, AuthSet, AuthGet } from './types';
import { TokenLoginAnswer, classifyLoginError, precheckCredentials } from './login-errors';
import { liteRevokesTokens, waitForCredentialCleanup, syncStalwartAuthContext, exchangePasswordForTokens, exchangeOAuthCode, keepsUntickedSignInNow, persistSession, signedInAtForSlot, noteSessionAnswer } from './slot-credentials';
import { holdClient, clients } from './connected-clients';
import { bindClientStatusHandlers } from './client-events';
import { syncAccountDisplayName, orderIdentities } from './identities';
import { trackSignInTarget, signInTarget, slotHolder, slotTakenFrom, verifySignInTarget } from './session-ownership';
import { adoptProviderSession, startEmailStoreLoad, activateSession } from './session-activation';

/** The sign-in entry points: password, token, OAuth, server-side SSO and the hand-offs. */

interface PasswordSignIn {
  serverUrl: string;
  username: string;
  password: string;
  totp: string | undefined;
  rememberMe: boolean;
  cookieSlot: number;
  accountId: string;
}

type TokenExchange = { accessToken: string; expiresIn: number } | { accessToken: null; unavailable: boolean };

/**
 * Stalwart 0.16+ dropped the `password$totp` basic-auth convention;
 * the MFA code must be exchanged for tokens via the structured login
 * endpoint (handled server-side). Token auth also survives TOTP
 * rotation, unlike basic auth which embeds the ~30s code per request.
 * Answers that end the sign-in are thrown; the rest say whether the
 * server has no token login (`unavailable`), for the Basic fallback.
 */
async function exchangePassword({ serverUrl, username, password, totp, rememberMe, cookieSlot }: PasswordSignIn): Promise<TokenExchange> {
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
    const tokenRes = await exchangePasswordForTokens({
      serverUrl, username, password, totp, slot: cookieSlot, redirectUri, rememberMe,
    });
    if (tokenRes.ok) {
      const { access_token, expires_in, has_refresh_token } = await tokenRes.json();
      debug.log('auth', 'TOTP login exchanged for token-based auth (has_refresh_token=' + has_refresh_token + ')');
      return { accessToken: access_token, expiresIn: expires_in };
    }
    const errorBody = await tokenRes.json().catch(() => ({ error: 'unknown' }));
    // A correct password with a missing/invalid MFA token surfaces as
    // a TOTP prompt rather than a generic failure.
    if (errorBody?.error === 'totp_required') {
      throw new Error('TOTP_REQUIRED');
    }
    // The server took the password and code but would not issue
    // tokens (in Lite: an OAuth client with a secret, which a
    // browser cannot send). A server with the structured login
    // endpoint is 0.16+ and refuses `password$totp` over Basic,
    // so the legacy fallback would only pop the browser's
    // Basic-auth dialog and then report a wrong code.
    if (totp && errorBody?.error === 'token_exchange_failed') {
      throw new Error('TOKEN_EXCHANGE_FAILED');
    }
    // For the same reason, only a server without that endpoint
    // (404) gets the code over Basic. Any other answer is the
    // server's verdict: a refused authorization request (OAuth
    // client, redirect URI or scope) would otherwise end as "This
    // code is wrong" for a right code (#1750).
    if (totp && tokenRes.status !== 404) {
      debug.warn('auth', 'TOTP login refused by the server:', tokenRes.status, errorBody);
      throw new TokenLoginAnswer(
        errorBody?.error === 'invalid_credentials' ? 'Invalid username or password'
          : errorBody?.error === 'login_failed' ? 'LOGIN_REFUSED'
            : `Token login failed: ${tokenRes.status}`,
      );
    }
    debug.warn('auth', 'TOTP login exchange failed, trying legacy basic auth:', tokenRes.status, errorBody);
    return { accessToken: null, unavailable: tokenRes.status === 404 };
  } catch (err) {
    if (err instanceof TokenLoginAnswer) throw err;
    if (err instanceof Error && (err.message === 'TOTP_REQUIRED' || err.message === 'TOKEN_EXCHANGE_FAILED')) throw err;
    // Unreachable (a server without /api/auth rarely answers CORS).
    debug.warn('auth', 'TOTP login exchange error, trying legacy basic auth:', err);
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
  const { serverUrl, username, password, totp, accountId } = signIn;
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
    const client = JMAPClient.withBearer(serverUrl, exchange.accessToken, username, () => get().refreshAccessToken({ accountId }), exchange.expiresIn);
    await client.connect();
    return { client, token: exchange, tokenLoginUnavailable: false };
  }
  if (totp) {
    // Legacy fallback for pre-0.16 Stalwart, which accepts the TOTP
    // appended to the password over basic auth.
    if (await precheckCredentials(serverUrl, { username, password: `${password}$${totp}` })) {
      throw new Error('Invalid username or password');
    }
    const client = new JMAPClient(serverUrl, username, `${password}$${totp}`);
    await client.connect();
    const { useTotpReauthStore } = await import('@/stores/totp-reauth-store');
    client.enableTotpReauth(password, () => useTotpReauthStore.getState().requestTotp());
    debug.log('auth', 'TOTP re-auth enabled (legacy basic-auth path)');
    return { client, token: null, tokenLoginUnavailable: exchange.unavailable };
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
 * A provider sign-in learns its account only once it is redeemed. With every
 * slot in use the next number is past the last one, which the routes would
 * take as slot 0, someone else's: refused before anything is written.
 */
function refuseSlotPastLast(slot: number): void {
  if (slot >= MAX_ACCOUNT_SLOTS) throw new Error(`Maximum of ${MAX_ACCOUNT_SLOTS} accounts reached`);
}

/**
 * What a failed sign-in leaves. A sign-out during the attempt (its slot went
 * to the account on screen) may already have put another account up, with
 * its client held: that one stays as it is.
 */
function failedSignIn(get: AuthGet, error: string): Partial<AuthState> {
  const { activeAccountId, client } = get();
  if (activeAccountId && client && clients.get(activeAccountId) === client) return { isLoading: false, error };
  return { isLoading: false, error, isAuthenticated: false, isRateLimited: false, rateLimitUntil: null, client: null };
}

export function signInActions(set: AuthSet, get: AuthGet): Pick<AuthState, 'login' | 'loginWithToken' | 'loginWithOAuth' | 'loginWithServerSso' | 'loginWithDesktopHandoff' | 'loginWithWebAppHandoff' | 'updateBasicPassword' | 'signInRestoredAccount'> {
  return {
    login: async (serverUrl, typedUsername, password, totp, rememberMe, targetId) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      const emailStore = startEmailStoreLoad();

      // Sign in with the ASCII (punycode) form of an IDN domain, the form
      // Stalwart stores and reports back in the session and identities, so
      // `user@bücher.de` and `user@xn--bcher-kva.de` are one account (#1100).
      const username = toAsciiEmail(typedUsername);

      try {
        // Resolve account/slot info up front so the TOTP exchange can target
        // the right per-account refresh-token cookie slot.
        const accountStore = useAccountStore.getState();
        const target = signInTarget(serverUrl, targetId);
        const accountId = generateAccountId(username, serverUrl);
        if (target && accountId !== target.id) throw new Error('Invalid username or password');
        if (!target) refuseNewAccountPastLimit(username, serverUrl);
        const cookieSlot = accountStore.hasAccount(username, serverUrl)
          ? (accountStore.getAccountById(accountId)?.cookieSlot ?? accountStore.getNextCookieSlot())
          : accountStore.getNextCookieSlot();
        await waitForCredentialCleanup(cookieSlot);
        if (slotTakenFrom(target, cookieSlot)) throw new Error('Invalid username or password');

        const { client, token, tokenLoginUnavailable } = await connectWithPassword(get, {
          serverUrl, username, password, totp, rememberMe: !!rememberMe, cookieSlot, accountId,
        });
        const upgradedToOAuth = token !== null;

        await verifySignInTarget(get, client, target);

        // The remembered session only matters for the next visit, so the
        // sign-in doesn't wait for it (sign-out waits for its write). In
        // Lite a Basic session is kept for the tab (sessionStorage) on a
        // server without token login, so a reload does not sign the user
        // out; the regular build only writes the cookie when the user asked
        // to be remembered, or, unticked, when the admin keeps such a
        // sign-in until the browser closes.
        if ((IS_LITE ? tokenLoginUnavailable : rememberMe || keepsUntickedSignInNow()) && !upgradedToOAuth) {
          void persistSession(cookieSlot, { serverUrl, username, password }, !!rememberMe);
        }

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
        });
        return true;
      } catch (error) {
        debug.error('Login error:', error);
        set(failedSignIn(get, classifyLoginError(error)));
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
            throw new Error('INVALID_TOKEN');
          }
          throw err;
        }

        await verifySignInTarget(get, client, target);
        const username = target?.username || client.getSessionUsername() || client.getUsername();
        if (!username) throw new Error('The server did not name the account');

        const accountStore = useAccountStore.getState();
        const accountId = generateAccountId(username, serverUrl);
        if (!target) refuseNewAccountPastLimit(username, serverUrl);
        const cookieSlot = accountStore.getAccountById(accountId)?.cookieSlot ?? accountStore.getNextCookieSlot();
        await waitForCredentialCleanup(cookieSlot);
        if (slotTakenFrom(target, cookieSlot)) throw new Error('Invalid username or password');

        // Lite keeps the token with the tab either way, like its Basic
        // sessions; the regular build only when asked to remember it, or
        // until the browser closes when the admin allows that.
        if (IS_LITE || rememberMe || keepsUntickedSignInNow()) {
          void persistSession(cookieSlot, { serverUrl, username, token }, !!rememberMe);
        }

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
        });
        return true;
      } catch (error) {
        debug.error('Token login error:', error);
        set(failedSignIn(get, error instanceof Error && error.message === 'INVALID_TOKEN' ? 'invalid_token' : classifyLoginError(error)));
        return false;
      }
    },

    loginWithOAuth: async (serverUrl, code, codeVerifier, redirectUri, serverId, iss) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      const emailStore = startEmailStoreLoad();

      // Lite: the slot whose refresh token this attempt wrote, until the
      // session has named its account.
      let unnamedLiteSlot: number | null = null;

      try {
        // The slot the login page parked before leaving for the provider,
        // or the next free one. Another tab may have given the parked slot
        // to an account of its own by the time the provider sends us back.
        const accountStore = useAccountStore.getState();
        const target = signInTarget(serverUrl, readSignInTarget());
        const parkedSlot = readParkedCookieSlot(MAX_ACCOUNT_SLOTS);
        const slot = target?.cookieSlot
          ?? (parkedSlot !== null && !slotHolder(parkedSlot) ? parkedSlot : accountStore.getNextCookieSlot());
        refuseSlotPastLast(slot);
        // The login page parks "Remember me" when the box is offered. Lite
        // parks it with its own flow, whose tokens follow it.
        const remember = IS_LITE ? readLiteOAuthFlow()?.persistent ?? true : readParkedRemember();
        await waitForCredentialCleanup(slot);
        if (slotTakenFrom(target, slot)) throw new Error('Invalid username or password');

        const tokenRes = await exchangeOAuthCode({ serverUrl, code, codeVerifier, redirectUri, slot, serverId, remember, iss });

        if (!tokenRes.ok) {
          throw new Error('token_exchange_failed');
        }
        if (IS_LITE) unnamedLiteSlot = slot;

        const { access_token, expires_in } = await tokenRes.json();

        // The account id comes from the session, so the refresh hook reads
        // it once it is known below.
        let boundAccountId: string | undefined;
        const client = JMAPClient.withBearer(serverUrl, access_token, '', () => get().refreshAccessToken({ accountId: boundAccountId }), expires_in);
        await client.connect();

        const jmapUsername = client.getUsername();
        await verifySignInTarget(get, client, target);
        const ordered = orderIdentities(await client.getIdentities(), jmapUsername);
        // For OAuth/OIDC, the JMAP session account name may be the
        // preferred_username claim rather than the real email address.
        // Prefer the email from the primary identity when available.
        const username = target?.username || ordered.primaryIdentity?.email || jmapUsername;
        if (IS_LITE) {
          nameLiteRefreshToken(slot, username);
          unnamedLiteSlot = null;
        }

        const accountId = generateAccountId(username, serverUrl);
        boundAccountId = accountId;
        // The slot of an account Lite already had, before it moves to `slot`.
        const priorSlot = accountStore.hasAccount(username, serverUrl)
          ? accountStore.getAccountById(accountId)?.cookieSlot
          : undefined;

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
        // Signed in again to an account Lite already had: its old slot is
        // no one's now, so its refresh token is revoked rather than left
        // behind as one more grant on the server (#1571).
        if (IS_LITE && priorSlot !== undefined && priorSlot !== slot
          && !useAccountStore.getState().accounts.some((a) => a.cookieSlot === priorSlot)) {
          void retireLiteSlot(priorSlot, liteRevokesTokens());
        }
        notifyParent('sso:auth-success', { username });

        clearParkedSlotAndRemember();

        return true;
      } catch (error) {
        debug.error('OAuth login error:', error);
        // The code was redeemed but the session never came up: nothing owns
        // the refresh token the exchange stored.
        if (unnamedLiteSlot !== null) void retireLiteRefreshToken(unnamedLiteSlot, liteRevokesTokens());
        const errorMsg = error instanceof Error ? error.message : 'generic';
        notifyParent('sso:auth-failure', { error: errorMsg });
        set(failedSignIn(get, errorMsg));
        return false;
      } finally {
        clearSignInTarget();
      }
    },

    loginWithServerSso: async (code, state, iss) => {
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });

      try {
        // Server-side SSO: the server holds the PKCE verifier in an encrypted cookie.
        // Pass the next-free cookie slot so /api/auth/sso/complete writes the refresh
        // token to the correct per-account jmap_rt_<slot> cookie. Without this the
        // route hardcoded slot 0, which broke "+ Add Account" by overwriting the
        // first account's refresh-token cookie.
        const accountStore = useAccountStore.getState();
        const targetId = readSignInTarget();
        const target = targetId ? accountStore.getAccountById(targetId) : undefined;
        if (targetId && !target?.awaitingSignIn) throw new Error('Invalid username or password');
        const slot = target?.cookieSlot ?? accountStore.getNextCookieSlot();
        refuseSlotPastLast(slot);
        await waitForCredentialCleanup(slot);
        if (slotTakenFrom(target, slot)) throw new Error('Invalid username or password');

        // SSO token exchange and config fetch are independent - fire both
        // up front and let them resolve in parallel.
        const [ssoRes, config] = await Promise.all([
          apiFetch('/api/auth/sso/complete', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: 'include',
            body: JSON.stringify({ code, state, slot, ...(iss ? { iss } : {}) }),
          }).then((res) => noteSessionAnswer(res, slot)),
          fetchConfig(),
        ]);

        if (!ssoRes.ok) {
          const errorData = await ssoRes.json().catch(() => ({ error: 'token_exchange_failed' }));
          throw new Error(errorData.error || 'token_exchange_failed');
        }

        // `remember` is what the login page chose when the flow started.
        const { access_token, expires_in, remember } = await ssoRes.json();

        const ssoServerUrl = config.jmapServerUrl;

        if (!ssoServerUrl) {
          throw new Error('Server URL not configured');
        }

        await adoptProviderSession(set, get, { serverUrl: ssoServerUrl, accessToken: access_token, expiresIn: expires_in, remember, slot });
        return true;
      } catch (error) {
        debug.error('Server SSO login error:', error);
        const errorMsg = error instanceof Error ? error.message : 'generic';
        notifyParent('sso:auth-failure', { error: errorMsg });
        set(failedSignIn(get, errorMsg));
        return false;
      } finally {
        clearSignInTarget();
      }
    },

    loginWithDesktopHandoff: async (code, verifier, { remember, rememberPassword, allowedServers, customServersAllowed }) => {
      if (IS_LITE) return 'failed';
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      try {
        const targetId = readSignInTarget();
        const target = targetId ? useAccountStore.getState().getAccountById(targetId) : undefined;
        if (targetId && !target?.awaitingSignIn) throw new Error('Invalid username or password');
        const slot = target?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot();
        refuseSlotPastLast(slot);
        await waitForCredentialCleanup(slot);
        if (slotTakenFrom(target, slot)) throw new Error('Invalid username or password');
        const res = await apiFetch('/api/auth/desktop-handoff/redeem', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ code, code_verifier: verifier, slot, remember, allowed_servers: allowedServers, custom_servers_allowed: customServersAllowed }),
        }).then((answer) => noteSessionAnswer(answer, slot));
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
        await adoptProviderSession(set, get, {
          serverUrl: parked.server_url,
          accessToken: parked.access_token,
          expiresIn: parked.expires_in,
          remember: parked.remember,
          slot,
          ...(parked.password_login ? { typedUsername: parked.username } : {}),
        });
        return 'ok';
      } catch (error) {
        debug.error('Desktop hand-off login error:', error);
        set(failedSignIn(get, error instanceof Error ? error.message : 'generic'));
        return 'failed';
      } finally {
        clearSignInTarget();
      }
    },

    loginWithWebAppHandoff: async (state, code, verifier) => {
      if (IS_LITE) return { kind: 'failed' };
      set({ isLoading: true, error: null, isRateLimited: false, rateLimitUntil: null });
      try {
        const targetId = readSignInTarget();
        const target = targetId ? useAccountStore.getState().getAccountById(targetId) : undefined;
        if (targetId && !target?.awaitingSignIn) throw new Error('Invalid username or password');
        const slot = target?.cookieSlot ?? useAccountStore.getState().getNextCookieSlot();
        if (slot >= MAX_ACCOUNT_SLOTS) {
          set({ isLoading: false, error: null });
          return { kind: 'failed' };
        }
        await waitForCredentialCleanup(slot);
        if (slotTakenFrom(target, slot)) throw new Error('Invalid username or password');
        const res = await apiFetch('/api/auth/handoff/web-app', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ state, code, code_verifier: verifier, slot }),
        }).then((answer) => noteSessionAnswer(answer, slot));
        if (!res.ok) {
          const refusal = (await res.json().catch(() => null)) as { error?: string; tries_left?: number } | null;
          set({ isLoading: false, error: null });
          if (refusal?.error === 'wrong_code' && typeof refusal.tries_left === 'number') return { kind: 'wrong_code', triesLeft: refusal.tries_left };
          if (refusal?.error === 'not_ready') return { kind: 'not_ready' };
          if (refusal?.error === 'invalid_code') return { kind: 'expired' };
          return { kind: 'failed' };
        }
        const signedIn = await res.json();
        await adoptProviderSession(set, get, {
          serverUrl: signedIn.server_url,
          accessToken: signedIn.access_token,
          expiresIn: signedIn.expires_in,
          remember: signedIn.remember,
          slot,
        });
        return { kind: 'ok' };
      } catch (error) {
        debug.error('Web app hand-off login error:', error);
        set(failedSignIn(get, error instanceof Error ? error.message : 'generic'));
        return { kind: 'failed' };
      } finally {
        clearSignInTarget();
      }
    },

    updateBasicPassword: async (newPassword) => {
      const { client, activeAccountId } = get();
      const account = activeAccountId ? useAccountStore.getState().getAccountById(activeAccountId) : undefined;
      if (!client || !account || account.authMode !== 'basic') return;
      client.updateBasicAuth(newPassword);
      await syncStalwartAuthContext(account.serverUrl, account.username, client.getAuthHeader(), account.cookieSlot);
      if (account.rememberMe || IS_LITE || keepsUntickedSignInNow()) {
        await persistSession(account.cookieSlot, { serverUrl: account.serverUrl, username: account.username, password: newPassword }, account.rememberMe);
      }
    },

    signInRestoredAccount: async (accountId, password, rememberMe) => {
      const accountStore = useAccountStore.getState();
      const account = accountStore.getAccountById(accountId);
      if (!account || account.authMode !== 'basic' || clients.has(accountId)) return false;
      trackSignInTarget(account);
      const { serverUrl, username, cookieSlot } = account;
      await waitForCredentialCleanup(cookieSlot);
      if (slotTakenFrom(account, cookieSlot)) return false;
      if (await precheckCredentials(serverUrl, { username, password })) return false;
      const client = new JMAPClient(serverUrl, username, password);
      try {
        await client.connect();
        await verifySignInTarget(get, client, account);
        await checkStoreOwner(accountId, client.getAccountId(), serverUrl);
        await verifySignInTarget(get, client, account);
      } catch (err) {
        debug.error(`Failed to sign in to restored account ${accountId}:`, err);
        client.disconnect();
        return false;
      }
      // Without a remembered session the next reload would drop the account
      // again, like any sign-in made without "Remember me" (unless the admin
      // keeps those until the browser closes).
      await Promise.all([
        rememberMe || IS_LITE || keepsUntickedSignInNow() ? persistSession(cookieSlot, { serverUrl, username, password }, rememberMe) : null,
        syncStalwartAuthContext(serverUrl, username, client.getAuthHeader(), cookieSlot),
      ]);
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
      });
      void syncAccountDisplayName(accountId, client);
      set((state) => ({ connectedAccountsRevision: state.connectedAccountsRevision + 1 }));
      return true;
    },
  };
}
