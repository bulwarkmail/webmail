import { configManager } from '@/lib/admin/config-manager';
import { fetchPublicUrl } from '@/lib/security/url-guard';
import type { CustomUpstream } from '@/lib/oauth/custom-upstream';
import { httpOrigin } from '@/lib/http-url';

/**
 * The server's own requests to an OAuth provider: discovery, and the token,
 * revocation, registration and userinfo endpoints it names.
 *
 * Whether an address may be reached is decided when the request connects, not
 * only when discovery read it: the name can resolve differently by then, and
 * metadata is cached for minutes. An address goes out over the plain fetch
 * only when the admin's configuration vouches for it, or in the desktop app
 * the user's approval of the server. Every other one goes through
 * fetchPublicUrl, which connects to public addresses only.
 */

/** Deadline of a provider request, body included, when the caller sets none. */
const PROVIDER_TIMEOUT_MS = 30_000;

export interface ProviderRequestInit {
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
  /** `manual` hands a redirect back to the caller; otherwise one is an error. */
  redirect?: 'manual' | 'error';
}

export type ProviderFetch = (url: string, init: ProviderRequestInit) => Promise<Response>;

/** fetchPublicUrl with the redirect modes of fetch. */
const fetchPublicProvider: ProviderFetch = async (url, { redirect = 'error', ...init }) => {
  const response = await fetchPublicUrl(url, init);
  if (redirect === 'error' && response.status >= 300 && response.status < 400) {
    await response.body?.cancel().catch(() => {});
    throw new Error('The provider answered with a redirect');
  }
  return response as unknown as Response;
};

/** A server the user typed that nobody approved: nothing vouches for its addresses. */
function isTyped(upstream: Pick<CustomUpstream, 'trusted'> | null | undefined): boolean {
  return !!upstream && !upstream.trusted;
}

/** How discovery reads the documents of `upstream`; undefined for the plain fetch of a configured server. */
export function discoveryFetch(upstream: Pick<CustomUpstream, 'trusted'> | null | undefined): ProviderFetch | undefined {
  return isTyped(upstream) ? fetchPublicProvider : undefined;
}

/**
 * Ask an endpoint that discovery at `discoveryUrl` named. The provider's own
 * origin is as reachable as the configured address itself, any extra origin in
 * `trustedUrls` was also admin-configured for this server (such as its
 * configured issuer when discovery runs on the mail server), and
 * `oauthAllowPrivateEndpoints` vouches for its other hosts; none of these hold
 * for a server the user typed.
 */
export function fetchProviderEndpoint(
  endpoint: string,
  init: ProviderRequestInit,
  provider: {
    discoveryUrl: string;
    upstream?: Pick<CustomUpstream, 'trusted'> | null;
    trustedUrls?: ReadonlyArray<string | null | undefined>;
  },
): Promise<Response> {
  const request = { ...init, signal: init.signal ?? AbortSignal.timeout(PROVIDER_TIMEOUT_MS) };
  const origin = httpOrigin(endpoint);
  const trustedOrigin = origin !== null && (
    origin === httpOrigin(provider.discoveryUrl)
    || (provider.trustedUrls?.some((url) => Boolean(url) && origin === httpOrigin(url!)) ?? false)
  );
  const plain = !isTyped(provider.upstream) && (
    configManager.get<boolean>('oauthAllowPrivateEndpoints', false)
    || trustedOrigin
  );
  return plain ? fetch(endpoint, { ...request, redirect: init.redirect ?? 'error' }) : fetchPublicProvider(endpoint, request);
}
