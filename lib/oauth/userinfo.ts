import { logger } from '@/lib/logger';
import { observeUpstream } from '@/lib/metrics/upstream';
import { fetchDiscoveryDocument } from '@/lib/oauth/discovery';
import { fetchProviderEndpoint } from '@/lib/oauth/provider-fetch';
import { OAUTH_ANSWER_MAX_BYTES, readJsonCapped, readTextCapped, UpstreamBodyTooLargeError } from '@/lib/security/capped-body';
import { discoverSignIn, getDiscoveryValidator, getRequiredConfig } from '@/lib/oauth/token-exchange';

/*
 * What the identity provider says about a sign-in's token: its userinfo
 * endpoint (OpenID Connect Core 5.3), asked with the token itself. The admin
 * dashboard reads group membership from it (lib/admin/admin-groups.ts).
 *
 * The id token would carry the same claims, but it is kept only for the
 * sign-out and only for the token route, and it tells what was true when the
 * user signed in. Userinfo answers for now: someone taken out of a group, or
 * whose session the provider ended, stops counting on the next question.
 *
 * The endpoint comes from the provider's OpenID discovery document, which is
 * read from the address the sign-in's own discovery ran against and has to
 * name the same issuer, so the token only ever goes to the provider it was
 * issued by.
 */

const DOCUMENT_TTL_MS = 10 * 60 * 1000;
const DOCUMENT_FAILURE_TTL_MS = 15 * 1000;
const DOCUMENT_CACHE_MAX = 64;
const USERINFO_TIMEOUT_MS = 5000;
/** A userinfo answer is a handful of claims; one with a long group list still fits. */
const USERINFO_MAX_BYTES = 256 * 1024;

const endpointCache = new Map<string, { endpoint: string | null; expiresAt: number }>();

const trimSlashes = (value: string) => value.replace(/\/+$/, '');

function rememberEndpoint(base: string, endpoint: string | null): string | null {
  if (endpointCache.size >= DOCUMENT_CACHE_MAX) {
    const oldest = endpointCache.keys().next().value;
    if (oldest !== undefined) endpointCache.delete(oldest);
  }
  endpointCache.set(base, { endpoint, expiresAt: Date.now() + (endpoint ? DOCUMENT_TTL_MS : DOCUMENT_FAILURE_TTL_MS) });
  return endpoint;
}

/**
 * The userinfo endpoint of the provider `serverId` signs in at (the
 * configured server's without one), or null when it has none that may be
 * used: no OpenID discovery document, one that names another issuer than the
 * sign-in's metadata, or an endpoint the discovery guard refuses.
 */
export async function userinfoEndpoint(serverId?: string | null): Promise<string | null> {
  let discoveryUrl: string;
  try {
    ({ discoveryUrl } = getRequiredConfig(serverId));
  } catch {
    // No OAuth client or no server configured: nobody signed in through a provider here.
    return null;
  }
  const cached = endpointCache.get(discoveryUrl);
  if (cached && cached.expiresAt > Date.now()) return cached.endpoint;

  try {
    const signIn = await discoverSignIn(serverId);
    if (!signIn.metadata) return rememberEndpoint(discoveryUrl, null);

    const response = await fetchDiscoveryDocument(`${discoveryUrl}/.well-known/openid-configuration`);
    if (!response.ok) return rememberEndpoint(discoveryUrl, null);
    const document = await readJsonCapped<{ issuer?: unknown; userinfo_endpoint?: unknown }>(response, OAUTH_ANSWER_MAX_BYTES);
    const endpoint = document.userinfo_endpoint;
    if (typeof endpoint !== 'string' || !endpoint) return rememberEndpoint(discoveryUrl, null);
    if (typeof document.issuer !== 'string' || trimSlashes(document.issuer) !== trimSlashes(signIn.metadata.issuer)) {
      logger.warn('Userinfo: the OpenID discovery document names another issuer than the sign-in metadata', { discoveryUrl });
      return rememberEndpoint(discoveryUrl, null);
    }
    // The token travels there: https, unless the provider itself is reached over http (a test rig).
    const protocol = new URL(endpoint).protocol;
    if (protocol !== 'https:' && protocol !== new URL(discoveryUrl).protocol) {
      logger.warn('Userinfo: the endpoint is not https', { discoveryUrl });
      return rememberEndpoint(discoveryUrl, null);
    }
    const validate = getDiscoveryValidator(discoveryUrl);
    if (validate && !(await validate(endpoint))) {
      logger.warn('Userinfo: the endpoint resolves to a non-public address (set OAUTH_ALLOW_PRIVATE_ENDPOINTS=true if that host is internal on purpose)', { discoveryUrl });
      return rememberEndpoint(discoveryUrl, null);
    }
    return rememberEndpoint(discoveryUrl, endpoint);
  } catch (error) {
    logger.debug('Userinfo: discovery failed', { discoveryUrl, error: error instanceof Error ? error.message : 'Unknown error' });
    return rememberEndpoint(discoveryUrl, null);
  }
}

/**
 * The provider's claims about the token in `authHeader`, or null: no bearer
 * token, no usable endpoint, a token the provider refuses, or an answer that
 * isn't a JSON object naming a subject. A provider set up to sign its
 * userinfo answers (application/jwt) is not read.
 */
export async function fetchUserinfo(
  serverId: string | null | undefined,
  authHeader: string,
): Promise<Record<string, unknown> | null> {
  if (!/^Bearer \S+$/.test(authHeader)) return null;
  const endpoint = await userinfoEndpoint(serverId);
  if (!endpoint) return null;

  try {
    // No redirect is followed: it would hand the token to a host discovery did not name.
    const response = await observeUpstream('oauth', () => fetchProviderEndpoint(endpoint, {
      method: 'GET',
      headers: { Authorization: authHeader, Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(USERINFO_TIMEOUT_MS),
    }, { discoveryUrl: getRequiredConfig(serverId).discoveryUrl }));
    if (!response.ok) {
      logger.debug('Userinfo: refused', { status: response.status });
      return null;
    }
    const type = response.headers.get('content-type') ?? '';
    if (!/^application\/(?:[\w.-]+\+)?json\b/i.test(type)) {
      logger.warn('Userinfo: the answer is not JSON, so it is not read', { contentType: type.slice(0, 80) });
      return null;
    }
    const text = await readTextCapped(response, USERINFO_MAX_BYTES);
    const claims: unknown = JSON.parse(text);
    if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return null;
    const sub = (claims as Record<string, unknown>).sub;
    if (typeof sub !== 'string' || !sub) return null;
    return claims as Record<string, unknown>;
  } catch (error) {
    if (error instanceof UpstreamBodyTooLargeError) logger.warn('Userinfo: the answer is too large to read', { maxBytes: error.maxBytes });
    else logger.debug('Userinfo: request failed', { error: error instanceof Error ? error.message : 'Unknown error' });
    return null;
  }
}
