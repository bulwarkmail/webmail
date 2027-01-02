import { logger } from '@/lib/logger';
import { configManager } from '@/lib/admin/config-manager';
import { findServerById, parseJmapServers } from '@/lib/admin/jmap-servers';
import type { ParkedHandoff } from '@/lib/auth/handoff-store';
import { stalwartDefaultClientId } from '@/lib/auth/stalwart-password-login';
import { resolveCustomUpstream, type CustomUpstream } from '@/lib/oauth/custom-upstream';
import { discoverOAuth } from '@/lib/oauth/discovery';
import { discoveryFetch, fetchProviderEndpoint } from '@/lib/oauth/provider-fetch';
import { readRefusal } from '@/lib/oauth/answer-summary';
import { buildOAuthRequest, DEFAULT_CLIENT_ID, defaultClientOptions, getDiscoveryValidator, getRequiredConfig } from '@/lib/oauth/token-exchange';

const REVOCATION_TIMEOUT_MS = 3000;

/**
 * A server the user typed, for a token it issued: its address and the client the token was
 * issued to, as the park route signed in.
 */
export async function typedServerClient(serverUrl: string): Promise<{ serverUrl: string; clientId: string }> {
  const clientId = configManager.get<string>('oauthClientId', '') || process.env.OAUTH_CLIENT_ID || DEFAULT_CLIENT_ID;
  return { serverUrl: serverUrl.replace(/\/+$/, ''), clientId: await stalwartDefaultClientId(serverUrl, clientId, false) };
}

/**
 * A refresh token that was minted and then not wanted: declined, or refused by the device's
 * policy. Revoked where the provider has an endpoint for it (Stalwart has none, and there the
 * token just stops being held), and only at the server that issued it. Never throws: nobody is
 * waiting to hear about a failure.
 */
export async function revokeParkedTokens(parked: ParkedHandoff): Promise<void> {
  if (parked.flow !== 'desktop-tokens' || !parked.refresh_token) return;
  try {
    let upstream: CustomUpstream | null = null;
    if (parked.custom) {
      const typed = parked.client_id
        ? { serverUrl: parked.server_url.replace(/\/+$/, ''), clientId: parked.client_id }
        : await typedServerClient(parked.server_url);
      upstream = await resolveCustomUpstream(typed.serverUrl, typed.clientId);
      if (!upstream) {
        logger.warn('Declined token not revoked: its server is not allowed here any more');
        return;
      }
    } else if (parked.server_id && !findServerById(parseJmapServers(configManager.get<unknown>('jmapServers', [])), parked.server_id)) {
      logger.warn('Declined token not revoked: its server is no longer listed', { serverId: parked.server_id });
      return;
    }
    const mailServerIssuer = Boolean(!upstream && (parked.client_id || parked.client_registered || parked.password_login));
    const options = await defaultClientOptions(parked.server_id, upstream, {
      ...(parked.client_id ? { clientId: parked.client_id } : {}),
      ...(parked.client_registered ? { clientRegistered: true } : {}),
      ...(mailServerIssuer ? { mailServerIssuer: true } : {}),
    });
    const { discoveryUrl, trustedUrls } = getRequiredConfig(parked.server_id, options);
    const typed = Boolean(upstream && !upstream.trusted);
    const metadata = await discoverOAuth(discoveryUrl, {
      validateEndpoint: getDiscoveryValidator(discoveryUrl, trustedUrls, { typed }),
      request: discoveryFetch(upstream),
    });
    if (!metadata?.revocation_endpoint) return;
    const request = buildOAuthRequest({ token: parked.refresh_token, token_type_hint: 'refresh_token' }, metadata, parked.server_id, options);
    // It holds the refresh token and the client secret: no redirect is followed with them.
    const response = await fetchProviderEndpoint(metadata.revocation_endpoint, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(REVOCATION_TIMEOUT_MS),
      redirect: 'error',
    }, { discoveryUrl, upstream, trustedUrls });
    if (!response.ok) logger.warn('Declined token revocation returned error', { ...await readRefusal(response, request) });
  } catch (error) {
    logger.warn('Declined token revocation failed', { error: error instanceof Error ? error.message : 'Unknown error' });
  }
}
