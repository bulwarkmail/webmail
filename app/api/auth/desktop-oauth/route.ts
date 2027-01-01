import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { discoverOAuth } from '@/lib/oauth/discovery';
import { DEFAULT_OAUTH_SCOPES, withProviderDataScopes } from '@/lib/oauth/scopes';
import { getDiscoveryValidator } from '@/lib/oauth/token-exchange';
import { discoveryBase, signInIssuerRule } from '@/lib/oauth/sign-in-servers';
import { loggableError } from '@/lib/oauth/answer-summary';
import { parseOAuthClientId } from '@/lib/auth/stalwart-login-request';
import { resolveCustomUpstream, type CustomUpstream } from '@/lib/oauth/custom-upstream';
import { discoveryFetch, fetchProviderEndpoint } from '@/lib/oauth/provider-fetch';
import { OAUTH_ANSWER_MAX_BYTES, readJsonCapped } from '@/lib/security/capped-body';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { readJsonBody } from '@/lib/api/json-body';
import { invalidJsonBody } from '@/lib/api/responses';

/** The client id on a server that won't register one. */
const FALLBACK_CLIENT_ID = 'bulwark-desktop';
const REGISTERED_REDIRECT = 'http://127.0.0.1/bulwark-desktop/callback';
/** Only tried when the server says no to loopback. Stalwart doesn't take this one. */
const SCHEME_REDIRECT = 'bulwark://sign-in/callback';
const REGISTER_TIMEOUT_MS = 5000;

function isLoopbackRedirect(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === 'http:' && url.hostname === '127.0.0.1' && url.pathname === '/bulwark-desktop/callback';
  } catch {
    return false;
  }
}

/**
 * Registers the desktop app as a public client. Stalwart 1.0 needs this: its
 * ids are stateless, so the same metadata gives the same id and nothing is
 * stored. It accepts a loopback redirect and ignores the port when matching.
 */
async function postRegistration(upstream: CustomUpstream, endpoint: string, redirectUri: string, scope: string): Promise<Response> {
  return fetchProviderEndpoint(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      client_name: 'Bulwark',
      redirect_uris: [redirectUri],
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      scope,
    }),
    redirect: 'error',
    signal: AbortSignal.timeout(REGISTER_TIMEOUT_MS),
  }, { discoveryUrl: upstream.serverUrl, upstream });
}

async function clientIdOf(response: Response): Promise<string | null> {
  const body = await readJsonCapped<{ client_id?: unknown } | null>(response, OAUTH_ANSWER_MAX_BYTES).catch(() => null);
  return parseOAuthClientId(body?.client_id);
}

async function registerClient(upstream: CustomUpstream, endpoint: string, scope: string): Promise<{ clientId: string; useScheme: boolean }> {
  try {
    const response = await postRegistration(upstream, endpoint, REGISTERED_REDIRECT, scope);
    if (response.ok) return { clientId: (await clientIdOf(response)) ?? FALLBACK_CLIENT_ID, useScheme: false };
    const refusal = await readJsonCapped<{ error?: unknown } | null>(response, OAUTH_ANSWER_MAX_BYTES).catch(() => null);
    if (refusal?.error === 'invalid_redirect_uri') {
      const second = await postRegistration(upstream, endpoint, SCHEME_REDIRECT, scope);
      const clientId = second.ok ? await clientIdOf(second) : null;
      if (clientId) return { clientId, useScheme: true };
    }
  } catch (error) {
    logger.warn('Desktop OAuth: client registration failed', { error: loggableError(error) });
  }
  return { clientId: FALLBACK_CLIENT_ID, useScheme: false };
}

/**
 * What the desktop app needs to send the user to a server's own sign-in page:
 * the authorize endpoint and a client id. Only in the desktop build. Discovery
 * runs here rather than in the page, for the same reason as on the login page:
 * the documents often have no CORS headers.
 */
export async function POST(request: NextRequest) {
  if (!IS_DESKTOP_BUILD) return NextResponse.json({ error: 'Not found' }, { status: 404 });
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { serverUrl, redirectUri } = json;
    if (!isLoopbackRedirect(redirectUri)) {
      return NextResponse.json({ error: 'invalid_redirect' }, { status: 400 });
    }
    const upstream = await resolveCustomUpstream(serverUrl, FALLBACK_CLIENT_ID);
    if (!upstream) return NextResponse.json({ error: 'invalid_server_url' }, { status: 400 });

    // The app checks the callback's `iss` against the issuer named here, so
    // the metadata must pass the sign-in rule (signInIssuerRule; the desktop
    // build's typed servers make it the strict one). Discovery runs against
    // the same base as the code exchange for this server (getRequiredConfig).
    const metadata = await discoverOAuth(discoveryBase(upstream.serverUrl), {
      validateEndpoint: getDiscoveryValidator(upstream.serverUrl),
      request: discoveryFetch(upstream),
      issuerRule: signInIssuerRule(),
    });
    if (!metadata) return NextResponse.json({ error: 'no_oauth' }, { status: 404 });

    const scope = withProviderDataScopes(DEFAULT_OAUTH_SCOPES, metadata.scopes_supported);
    // RFC 8414 says where. Without it, Stalwart's path.
    const validate = getDiscoveryValidator(upstream.serverUrl);
    const named = metadata.registration_endpoint;
    const endpoint = named && (!validate || (await validate(named))) ? named : `${upstream.serverUrl}/auth/register`;
    const { clientId, useScheme } = await registerClient(upstream, endpoint, scope);
    return NextResponse.json({
      authorization_endpoint: metadata.authorization_endpoint,
      client_id: clientId,
      scope,
      issuer: metadata.issuer,
      ...(useScheme ? { use_scheme: true } : {}),
    });
  } catch (error) {
    logger.error('Desktop OAuth discovery failed', { error: loggableError(error) });
    return NextResponse.json({ error: 'discovery_failed' }, { status: 503 });
  }
}
