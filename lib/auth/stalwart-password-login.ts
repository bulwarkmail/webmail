import { logger } from '@/lib/logger';
import { DisallowedUrlError, fetchPublicUrl } from '@/lib/security/url-guard';
import { serverSideJmapUrl } from '@/lib/stalwart/internal-url';
import { generateCodeVerifierServer, generateCodeChallengeServer, generateStateServer } from '@/lib/oauth/pkce-server';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { discoveredStalwartFloor } from '@/lib/oauth/stalwart-floor';
import { forwardedClientHeaders } from '@/lib/auth/client-address';
import { loggableError } from '@/lib/oauth/answer-summary';
import {
  STALWART_LOOPBACK_REDIRECT_URI,
  STALWART_SECURITY_SCOPE,
  readStalwartLoginResponse,
  stalwartClientRegistration,
  stalwartLoginBody,
} from '@/lib/auth/stalwart-login-request';
import { errorMessage } from '@/lib/error-message';
import { OAUTH_ANSWER_MAX_BYTES, TYPED_SERVER_DOCUMENT_MAX_BYTES, readJsonCapped, readTextCapped } from '@/lib/security/capped-body';
import { setBounded } from '@/lib/bounded-map';

export { STALWART_LOOPBACK_REDIRECT_URI };

/**
 * Exchange a password + (optional) TOTP code for OAuth tokens at Stalwart,
 * which takes the TOTP code only as a field of its structured login:
 *   1. POST {serverUrl}/api/auth  -> authenticate with a separate `mfaToken`,
 *      receiving the redirect location with a short-lived authorization code
 *      (see lib/auth/stalwart-login-request.ts).
 *   2. POST {serverUrl}/auth/token (grant_type=authorization_code) -> exchange
 *      the code (with PKCE) for access/refresh tokens.
 *
 * Used by the password+TOTP login (/api/auth/totp-token-exchange) and by the
 * password step-up that mints a paired phone's own grant (/api/auth/pair).
 */

export interface StalwartPasswordLoginOptions {
  serverUrl: string;
  username: string;
  password: string;
  totp?: string;
  clientId: string;
  /** Sent at the token endpoint when set; harmless for public clients. */
  clientSecret?: string;
  redirectUri: string;
  /**
   * Whether `serverUrl` is admin-configured. A user-supplied endpoint
   * (allowCustomJmapEndpoint) must connect through the rebinding-safe fetch;
   * admin-configured servers may live on private addresses.
   */
  trusted: boolean;
  /**
   * Address of the signing-in client, forwarded as `X-Forwarded-For` so a
   * mail server that trusts this host counts a wrong password against that
   * client rather than against the webmail (see lib/auth/client-address.ts).
   */
  clientIp?: string;
  /**
   * `clientId` is the built-in default, not one the admin registered. Stalwart
   * knows no such client, so the login registers its own (see
   * {@link stalwartDefaultClient}) and signs in with that.
   */
  registerUnknownClient?: boolean;
  /**
   * Scope to ask for with `clientId` when the admin registered it (see
   * getPasswordLoginScope). A client this login registers itself is allowed
   * STALWART_LOGIN_SCOPE only, so it always gets that.
   */
  scope?: string;
  /**
   * More headers for the request that checks the password, for a trusted
   * server only: the login grant of an extra-only server (lib/auth/extra-account.ts).
   */
  extraHeaders?: Record<string, string>;
}

export interface StalwartTokens {
  access_token: string;
  expires_in?: number;
  refresh_token?: string;
}

export type StalwartPasswordLoginResult =
  /** `clientId`: the client the tokens belong to; refreshes must present it. */
  | { ok: true; tokens: StalwartTokens; tokenEndpoint: string; clientId: string }
  | {
      ok: false;
      /**
       * - `login_endpoint_missing`: no structured login (404): not a Stalwart.
       * - `login_rejected`: /api/auth refused the request itself: an
       *   unregistered client or redirect, a scope the client may not have,
       *   bad PKCE.
       * - `server_too_old`: refused, by a Stalwart older than Bulwark supports
       *   (see discoveredStalwartFloor).
       * - `totp_required` / `invalid_credentials`: the credential verdict.
       */
      error:
        | 'login_endpoint_missing'
        | 'login_rejected'
        | 'server_too_old'
        | 'login_unreachable'
        | 'invalid_server_url'
        | 'totp_required'
        | 'invalid_credentials'
        | 'login_failed'
        | 'token_exchange_failed';
      /** Upstream HTTP status of the failing step, when there was one. */
      status?: number;
      /** Retry-After of a 429, as sent. */
      retryAfter?: string | null;
      /** Start of the upstream error body - only from a trusted server. */
      detail?: string;
    };

/**
 * The start of an upstream error body, for the login screen. Only from a
 * server the admin configured: a user-chosen server URL makes this a way to
 * read what any public address answers, and together with a gap in the
 * address guard, internal ones too.
 */
async function upstreamDetail(response: Response, trusted: boolean): Promise<string | undefined> {
  if (!trusted) return undefined;
  return (await readTextCapped(response, OAUTH_ANSWER_MAX_BYTES)).substring(0, 500);
}

/** A redirect that stays on the same origin, or upgrades the same host to https. */
export function isAllowedLoginRedirect(from: string, to: string): boolean {
  const a = new URL(from);
  const b = new URL(to);
  if (a.origin === b.origin) return true;
  return a.hostname === b.hostname && a.protocol === 'http:' && b.protocol === 'https:';
}

/**
 * fetch for an admin-configured server. The requests carry the password, the
 * authorization code, the PKCE verifier and the client secret, so a redirect
 * is followed once and only within the same host; anywhere else is an error.
 */
async function fetchConfiguredServer(input: string, init: RequestInit): Promise<Response> {
  // The server's internal address for Bulwark, when the admin set one (#1294).
  const target = serverSideJmapUrl(input);
  const first = await fetch(target, { ...init, redirect: 'manual' });
  if (first.status < 300 || first.status >= 400) return first;
  const location = first.headers.get('location');
  const next = location ? serverSideJmapUrl(new URL(location, target).toString()) : null;
  if (!next || !isAllowedLoginRedirect(target, next)) {
    throw new Error(`${input} redirects to another host`);
  }
  return fetch(next, { ...init, redirect: 'error' });
}

function upstreamFetchFor(trusted: boolean): typeof fetch {
  return trusted
    ? ((input, init) => fetchConfiguredServer(String(input), init ?? {}))
    : ((input, init) => fetchPublicUrl(String(input), init as Parameters<typeof fetchPublicUrl>[1]) as unknown as Promise<Response>);
}

interface LoginClient {
  clientId: string;
  /** Set for the registered client, which may only use this one. */
  redirectUri?: string;
}

const DEFAULT_CLIENT_TTL_MS = 10 * 60 * 1000;
// Sign-out waits for the client check, so it must not hang.
const CLIENT_CHECK_TIMEOUT_MS = 5000;
/** For the login and the token request each, body included. */
const LOGIN_TIMEOUT_MS = 30_000;
const DEFAULT_CLIENT_CACHE_MAX = 64;
const defaultClients = new Map<string, { client: LoginClient; expiresAt: number }>();

function cachedDefaultClient(base: string): LoginClient | null {
  const entry = defaultClients.get(base);
  if (!entry) return null;
  if (entry.expiresAt > Date.now()) return entry.client;
  defaultClients.delete(base);
  return null;
}

function rememberDefaultClient(base: string, client: LoginClient): void {
  setBounded(defaultClients, base, { client, expiresAt: Date.now() + DEFAULT_CLIENT_TTL_MS }, DEFAULT_CLIENT_CACHE_MAX);
}

/** Test hook. */
export function resetStalwartDefaultClients(): void {
  defaultClients.clear();
}

/**
 * Registers Bulwark as a public client at Stalwart (see stalwartClientRegistration).
 * With a `scope` of its own it is a client for one sign-in, not the default one.
 */
async function registerPublicClient(base: string, upstreamFetch: typeof fetch, scope?: string): Promise<LoginClient | null> {
  try {
    const response = await upstreamFetch(`${base}/auth/register`, {
      method: 'POST',
      signal: AbortSignal.timeout(CLIENT_CHECK_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(stalwartClientRegistration(scope)),
    });
    if (!response.ok) {
      logger.warn('Stalwart password login: client registration refused', { status: response.status });
      return null;
    }
    const body = await readJsonCapped<{ client_id?: unknown }>(response, OAUTH_ANSWER_MAX_BYTES);
    if (typeof body.client_id !== 'string' || !body.client_id) return null;
    const client = { clientId: body.client_id, redirectUri: STALWART_LOOPBACK_REDIRECT_URI };
    if (scope === undefined) rememberDefaultClient(base, client);
    return client;
  } catch (err) {
    logger.warn('Stalwart password login: client registration failed', { error: errorMessage(err) });
    return null;
  }
}

/**
 * The client that tokens from a login with the built-in default client id
 * belong to. Stalwart accepts only a client id it knows, so the login
 * registers its own when it doesn't know the default (see
 * {@link stalwartPasswordLogin}). Refreshing and revoking those tokens must
 * present the same id: this asks the client check (GET /api/auth/client)
 * whether the server knows `defaultClientId`, and registers when it doesn't.
 */
export async function stalwartDefaultClientId(
  serverUrl: string,
  defaultClientId: string,
  trusted: boolean,
): Promise<string> {
  const base = withoutTrailingSlashes(serverUrl);
  const cached = cachedDefaultClient(base);
  if (cached) return cached.clientId;
  const upstreamFetch = upstreamFetchFor(trusted);
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: defaultClientId,
    redirect_uri: STALWART_LOOPBACK_REDIRECT_URI,
    state: 'probe',
    code_challenge: 'A'.repeat(43),
    code_challenge_method: 'S256',
  });
  let unknown: boolean;
  try {
    const response = await upstreamFetch(`${base}/api/auth/client?${query}`, {
      method: 'GET',
      signal: AbortSignal.timeout(CLIENT_CHECK_TIMEOUT_MS),
    });
    const body = response.ok ? await readJsonCapped<{ error?: unknown } | null>(response, OAUTH_ANSWER_MAX_BYTES).catch(() => null) : null;
    unknown = body?.error === 'invalid_client';
  } catch {
    // Unreachable: the request that asked fails on its own.
    return defaultClientId;
  }
  if (unknown) {
    const registered = await registerPublicClient(base, upstreamFetch);
    return registered?.clientId ?? defaultClientId;
  }
  rememberDefaultClient(base, { clientId: defaultClientId });
  return defaultClientId;
}

/** Whether the server's own discovery document shows a Stalwart older than 1.0.3. */
async function serverTooOld(base: string, upstreamFetch: typeof fetch, trusted: boolean): Promise<boolean> {
  try {
    const response = await upstreamFetch(`${base}/.well-known/oauth-authorization-server`, {
      method: 'GET',
      signal: AbortSignal.timeout(CLIENT_CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return false;
    return discoveredStalwartFloor(await readJsonCapped(response, trusted ? OAUTH_ANSWER_MAX_BYTES : TYPED_SERVER_DOCUMENT_MAX_BYTES)) === 'too_old';
  } catch {
    return false;
  }
}

type LoginStep =
  | { ok: true; code: string }
  | (Extract<StalwartPasswordLoginResult, { ok: false }> & { rejection?: string });

/** POST /api/auth: the credentials for an authorization code. */
async function requestLoginCode(
  base: string,
  upstreamFetch: typeof fetch,
  opts: StalwartPasswordLoginOptions,
  client: LoginClient,
  challenge: string,
): Promise<LoginStep> {
  const state = generateStateServer();
  let body: unknown;
  try {
    const loginResponse = await upstreamFetch(`${base}/api/auth`, {
      method: 'POST',
      signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
      headers: {
        'Content-Type': 'application/json',
        ...forwardedClientHeaders(opts.clientIp),
        ...(opts.trusted ? opts.extraHeaders : undefined),
      },
      body: JSON.stringify(stalwartLoginBody({
        username: opts.username,
        password: opts.password,
        totp: opts.totp,
        clientId: client.clientId,
        redirectUri: client.redirectUri ?? opts.redirectUri,
        codeChallenge: challenge,
        state,
        scope: client.redirectUri ? undefined : opts.scope,
      })),
    });

    if (!loginResponse.ok) {
      const detail = await upstreamDetail(loginResponse, opts.trusted);
      logger.warn('Stalwart password login: /api/auth rejected request', { status: loginResponse.status });
      return {
        ok: false,
        error: loginResponse.status === 404 ? 'login_endpoint_missing' : 'login_rejected',
        status: loginResponse.status,
        ...(loginResponse.status === 429 ? { retryAfter: loginResponse.headers.get('Retry-After') } : {}),
        detail,
      };
    }

    body = await readJsonCapped(loginResponse, OAUTH_ANSWER_MAX_BYTES);
  } catch (err) {
    if (err instanceof DisallowedUrlError) {
      logger.warn('Stalwart password login: rejected non-public server URL at connect time');
      return { ok: false, error: 'invalid_server_url' };
    }
    // The answer carries the authorization code; a parse error would quote it.
    logger.warn('Stalwart password login: /api/auth request failed', { error: loggableError(err) });
    return { ok: false, error: 'login_unreachable' };
  }

  const outcome = readStalwartLoginResponse(body, state);
  switch (outcome.kind) {
    case 'code':
      return { ok: true, code: outcome.code };
    case 'mfa_required':
      return { ok: false, error: 'totp_required' };
    case 'invalid_credentials':
      return { ok: false, error: 'invalid_credentials' };
    case 'rejected':
      logger.warn('Stalwart password login: authorization refused', { error: outcome.error });
      return {
        ok: false,
        error: 'login_rejected',
        rejection: outcome.error,
        ...(opts.trusted ? { detail: [outcome.error, outcome.description].filter(Boolean).join(': ') } : {}),
      };
    default:
      // An answer without its own case is no code.
      return { ok: false, error: 'login_failed' };
  }
}

export async function stalwartPasswordLogin(
  opts: StalwartPasswordLoginOptions,
): Promise<StalwartPasswordLoginResult> {
  const base = withoutTrailingSlashes(opts.serverUrl);
  const upstreamFetch = upstreamFetchFor(opts.trusted);

  // PKCE proves the token exchange originates from the same client that
  // initiated the login, so no client secret is required for public clients.
  const verifier = generateCodeVerifierServer();
  const challenge = generateCodeChallengeServer(verifier);

  let client: LoginClient = (opts.registerUnknownClient && cachedDefaultClient(base)) || { clientId: opts.clientId };
  let login = await requestLoginCode(base, upstreamFetch, opts, client, challenge);
  // Stalwart checks the client before the credentials, so the first
  // attempt costs no failed sign-in.
  if (!login.ok && login.rejection === 'invalid_client' && opts.registerUnknownClient && !client.redirectUri) {
    const registered = await registerPublicClient(base, upstreamFetch);
    if (registered) {
      client = registered;
      login = await requestLoginCode(base, upstreamFetch, opts, client, challenge);
    }
  }
  // Stalwart 0.16 refuses the query-form login outright (it wants the
  // client id as a field): say why instead of blaming the OAuth client.
  if (!login.ok && login.error === 'login_rejected' && await serverTooOld(base, upstreamFetch, opts.trusted)) {
    return { ok: false, error: 'server_too_old' };
  }
  if (!login.ok) {
    const { rejection: _rejection, ...failure } = login;
    return failure;
  }

  return redeemLoginCode(base, upstreamFetch, opts, client, login.code, verifier);
}

/** POST /auth/token: the authorization code for tokens. */
async function redeemLoginCode(
  base: string,
  upstreamFetch: typeof fetch,
  opts: StalwartPasswordLoginOptions,
  client: LoginClient,
  code: string,
  verifier: string,
): Promise<StalwartPasswordLoginResult> {
  const tokenEndpoint = `${base}/auth/token`;
  const tokenParams = new URLSearchParams({
    grant_type: 'authorization_code',
    code,
    client_id: client.clientId,
    redirect_uri: client.redirectUri ?? opts.redirectUri,
    code_verifier: verifier,
  });
  // Confidential clients still send their secret; harmless for public clients.
  // The secret is the admin's, for the admin's server: a user-chosen server
  // (allowCustomJmapEndpoint) never receives it. The client registered above
  // has none.
  if (opts.clientSecret && opts.trusted && !client.redirectUri) tokenParams.set('client_secret', opts.clientSecret);

  let tokens: { access_token?: string; expires_in?: number; refresh_token?: string };
  try {
    const tokenResponse = await upstreamFetch(tokenEndpoint, {
      method: 'POST',
      signal: AbortSignal.timeout(LOGIN_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...forwardedClientHeaders(opts.clientIp) },
      body: tokenParams.toString(),
    });

    if (!tokenResponse.ok) {
      const detail = await upstreamDetail(tokenResponse, opts.trusted);
      // The status only: the body can repeat what was sent.
      logger.warn('Stalwart password login: token exchange failed', { status: tokenResponse.status });
      return { ok: false, error: 'token_exchange_failed', status: tokenResponse.status, detail };
    }

    tokens = await readJsonCapped(tokenResponse, OAUTH_ANSWER_MAX_BYTES);
  } catch (err) {
    if (err instanceof DisallowedUrlError) {
      logger.warn('Stalwart password login: rejected non-public server URL at connect time');
      return { ok: false, error: 'invalid_server_url' };
    }
    logger.warn('Stalwart password login: token endpoint failed', { error: loggableError(err) });
    return { ok: false, error: 'token_exchange_failed' };
  }

  if (!tokens.access_token) {
    return { ok: false, error: 'token_exchange_failed', detail: 'Response missing access_token' };
  }

  return {
    ok: true,
    tokens: { access_token: tokens.access_token, expires_in: tokens.expires_in, refresh_token: tokens.refresh_token },
    tokenEndpoint,
    clientId: client.clientId,
  };
}

export type StalwartSecurityLoginResult =
  /** `revoke` ends the sign-in, access token included. It never throws. */
  | { ok: true; accessToken: string; revoke: () => Promise<void> }
  | Extract<StalwartPasswordLoginResult, { ok: false }>;

/**
 * A sign-in for one change to how the account signs in, with the password and
 * code the user just typed. It gets a client and a token of its own that reach
 * nothing but those settings, so the session's token needs no right to them.
 * The caller revokes it once the change is made and stores nothing of it.
 */
export async function stalwartSecurityLogin(
  login: Pick<StalwartPasswordLoginOptions, 'serverUrl' | 'username' | 'password' | 'totp' | 'trusted' | 'clientIp' | 'extraHeaders'>,
): Promise<StalwartSecurityLoginResult> {
  const base = withoutTrailingSlashes(login.serverUrl);
  const upstreamFetch = upstreamFetchFor(login.trusted);
  const client = await registerPublicClient(base, upstreamFetch, STALWART_SECURITY_SCOPE);
  if (!client) return { ok: false, error: 'login_rejected' };

  const opts = { ...login, clientId: client.clientId, redirectUri: STALWART_LOOPBACK_REDIRECT_URI, scope: STALWART_SECURITY_SCOPE };
  // No `redirectUri` on the client: that marks the default one, which always asks for the session's scope.
  const oneOff: LoginClient = { clientId: client.clientId };
  const verifier = generateCodeVerifierServer();
  const step = await requestLoginCode(base, upstreamFetch, opts, oneOff, generateCodeChallengeServer(verifier));
  if (!step.ok) {
    const { rejection: _rejection, ...failure } = step;
    return failure;
  }
  const result = await redeemLoginCode(base, upstreamFetch, opts, oneOff, step.code, verifier);
  if (!result.ok) return result;
  const { access_token: accessToken, refresh_token: refreshToken } = result.tokens;
  return {
    ok: true,
    accessToken,
    revoke: async () => {
      try {
        const response = await upstreamFetch(`${base}/auth/revoke`, {
          method: 'POST',
          signal: AbortSignal.timeout(CLIENT_CHECK_TIMEOUT_MS),
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...forwardedClientHeaders(login.clientIp) },
          // Stalwart ends the access token together with its refresh token.
          body: new URLSearchParams({ token: refreshToken ?? accessToken, client_id: client.clientId }).toString(),
        });
        if (!response.ok) logger.warn('One-off sign-in was not revoked', { status: response.status });
      } catch (err) {
        logger.warn('One-off sign-in was not revoked', { error: loggableError(err) });
      }
    },
  };
}
