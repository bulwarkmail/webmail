/**
 * Request and answer of Stalwart's structured login endpoint (POST /api/auth),
 * shared by the server-side password+TOTP login and the Lite build. Kept free
 * of server imports so the browser bundle can use it.
 *
 * Stalwart takes the authorization request as a query string (`query`), wants
 * `consent: true` for any client it doesn't host itself, and answers
 * `{ type: "authenticated", location }`, the redirect URI carrying the code.
 * It refuses a body without `query` ("JSON deserialization failed").
 */

/**
 * The data scopes Stalwart grants per client. A token issued to a client
 * Stalwart doesn't treat as first-party reaches only what these name (no
 * scope: nothing but the session).
 */
export const STALWART_LOGIN_SCOPE = [
  'openid',
  'offline_access',
  'urn:ietf:params:oauth:scope:mail',
  'urn:ietf:params:oauth:scope:contacts',
  'urn:ietf:params:oauth:scope:calendars',
  'urn:ietf:params:oauth:scope:files',
].join(' ');

/**
 * The one scope of a sign-in that only changes how the account signs in
 * (password, two-step sign-in). Never asked for a session.
 */
export const STALWART_SECURITY_SCOPE = 'urn:stalwart:oauth:scope:security';

export interface StalwartLoginRequest {
  username: string;
  password: string;
  totp?: string;
  clientId: string;
  redirectUri: string;
  /** S256 PKCE challenge. */
  codeChallenge: string;
  /** Echoed back in the redirect location. */
  state: string;
  /** Defaults to STALWART_LOGIN_SCOPE. */
  scope?: string;
}

export function stalwartLoginBody(req: StalwartLoginRequest): Record<string, unknown> {
  const query = new URLSearchParams({
    response_type: 'code',
    client_id: req.clientId,
    redirect_uri: req.redirectUri,
    state: req.state,
    scope: req.scope || STALWART_LOGIN_SCOPE,
    code_challenge: req.codeChallenge,
    code_challenge_method: 'S256',
  });
  return {
    type: 'authCode',
    accountName: req.username,
    accountSecret: req.password,
    ...(req.totp ? { mfaToken: req.totp } : {}),
    // The user typed their password into this client's own sign-in form,
    // which is the consent the server would otherwise ask for.
    query: query.toString(),
    consent: true,
  };
}

export type StalwartLoginOutcome =
  | { kind: 'code'; code: string }
  | { kind: 'mfa_required' }
  | { kind: 'invalid_credentials' }
  /**
   * The server refused the authorization request itself (unknown client,
   * redirect URI not registered, scope not allowed), before looking at the
   * credentials. `preAuth` marks `type: "invalid"` refusals, which Stalwart
   * sends when client or redirect validation fails before checking credentials.
   */
  | { kind: 'rejected'; error: string; description?: string; reason?: string; preAuth?: boolean };

function locationParams(location: string): URLSearchParams | null {
  try {
    return new URL(location).searchParams;
  } catch {
    return null;
  }
}

/** Reads the JSON answer of POST /api/auth (HTTP 200). */
export function readStalwartLoginResponse(body: unknown, state: string): StalwartLoginOutcome {
  const res = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  switch (res.type) {
    case 'authenticated': {
      const params = typeof res.location === 'string' ? locationParams(res.location) : null;
      const code = params?.get('code');
      if (!code) return { kind: 'rejected', error: 'missing_code' };
      if (params?.get('state') !== state) return { kind: 'rejected', error: 'state_mismatch' };
      return { kind: 'code', code };
    }
    case 'mfaRequired':
      return { kind: 'mfa_required' };
    case 'invalid': {
      const description = typeof res.description === 'string'
        ? res.description
        : typeof res.detail === 'string'
          ? res.detail
          : undefined;
      return {
        kind: 'rejected',
        error: typeof res.error === 'string' ? res.error : 'invalid_request',
        ...(description ? { description } : {}),
        ...(typeof res.reason === 'string' ? { reason: res.reason } : {}),
        preAuth: true,
      };
    }
    case 'redirect': {
      // Errors the server may show the client go to the redirect URI.
      const params = typeof res.location === 'string' ? locationParams(res.location) : null;
      const description = params?.get('error_description');
      return {
        kind: 'rejected',
        error: params?.get('error') || 'access_denied',
        ...(description ? { description } : {}),
      };
    }
    default:
      return { kind: 'invalid_credentials' };
  }
}

/**
 * Why Stalwart refused the built-in default client before checking credentials:
 * - `unknown_client`: the server knows no client by that id (`invalid_client`).
 * - `redirect_mismatch`: the client exists for another install's redirect URIs
 *   (1.3+/1.4+: `reason: "redirectUriMismatch"`; 1.0: `description` naming
 *   `redirect_uri`).
 * Null for any other refusal, including `type: "redirect"` errors where the
 * client and redirect already matched.
 */
export function defaultClientFallbackReason(outcome: StalwartLoginOutcome): 'unknown_client' | 'redirect_mismatch' | null {
  if (outcome.kind !== 'rejected' || !outcome.preAuth) return null;
  if (outcome.error === 'invalid_client') return 'unknown_client';
  if (outcome.error !== 'invalid_request') return null;
  if (outcome.reason === 'redirectUriMismatch') return 'redirect_mismatch';
  if (!outcome.reason && typeof outcome.description === 'string' && outcome.description.includes('redirect_uri')) {
    return 'redirect_mismatch';
  }
  return null;
}

/**
 * Redirect URI of the client Bulwark registers at a Stalwart that knows none
 * of its own (see {@link stalwartClientRegistration}). No browser is ever
 * sent there: /api/auth hands the redirect location back in its answer and
 * the code is read from it. Stalwart lets a public client register only a
 * loopback or private-use redirect URI.
 */
export const STALWART_LOOPBACK_REDIRECT_URI = 'http://127.0.0.1/bulwark-webmail/callback';

/** Maximum length accepted for a `client_id` handed out by a server. */
export const MAX_OAUTH_CLIENT_ID_LENGTH = 512;

// RFC 6749 Appendix A.1: client-id = *VSCHAR, VSCHAR = %x20-7E.
// Require 1 to 512 characters and at least one non-space character so a
// server cannot blow cookie or store limits or inject control characters.
const OAUTH_CLIENT_ID_RE = /^[\x20-\x7e]{1,512}$/;

/** The `client_id` if it matches RFC 6749 Appendix A.1 within the 512-character limit, else null. */
export function parseOAuthClientId(value: unknown): string | null {
  return typeof value === 'string' && OAUTH_CLIENT_ID_RE.test(value) && value.trim().length > 0
    ? value
    : null;
}

/**
 * Body of the RFC 7591 registration (POST /auth/register) of Bulwark as a
 * public client, which Stalwart accepts without credentials. Its client
 * ids are stateless, sealed with the server's key: the same metadata registers
 * to the same id again, so nothing has to be stored or cleaned up. Tokens for
 * it reach what the registered scope names: mail, contacts, calendars and files
 * for a session, not the account's Stalwart settings (password, TOTP, app
 * passwords).
 */
export function stalwartClientRegistration(scope = STALWART_LOGIN_SCOPE): Record<string, unknown> {
  return {
    client_name: 'Bulwark Webmail',
    redirect_uris: [STALWART_LOOPBACK_REDIRECT_URI],
    token_endpoint_auth_method: 'none',
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    scope,
  };
}
