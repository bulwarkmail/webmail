import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { openPhoneRefreshToken, sealPhoneRefreshToken, type SealedRefresh } from '@/lib/auth/pair-bundle';
import { DEFAULT_CLIENT_ID, getClientSecret, getRequiredConfig, getTokenEndpoint } from '@/lib/oauth/token-exchange';
import { fetchProviderEndpoint, type ProviderRequestInit } from '@/lib/oauth/provider-fetch';
import { OAUTH_ANSWER_MAX_BYTES, readJsonCapped } from '@/lib/security/capped-body';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { fetchPublicUrl } from '@/lib/security/url-guard';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { phoneSignInRefused } from '@/lib/auth/extra-account';
import { rememberRotation, takeRotation, type RotatedAnswer } from '@/lib/auth/pair-refresh-grace';

// Token endpoint for paired phones whose grant the phone cannot renew itself:
// the client is confidential (its secret stays on this server), or the
// provider's host is one current app builds refuse to talk to. The app posts
// the standard refresh grant here; we renew at the provider that minted the
// grant, with the secret, and hand back a re-sealed refresh token.
//
// Only refresh tokens this webmail sealed for a phone are accepted (see
// lib/auth/pair-bundle.ts), so the route cannot be used to renew arbitrary
// tokens with our client secret. No cookies are involved.
//
// A token for a server that is only an extra account isn't renewed: the
// phone never gets one (lib/auth/extra-account.ts). The answer is the
// invalid_grant of a dead grant, so the app signs that account out instead
// of retrying.
//
// A rotation's answer is kept for a couple of minutes so a phone that lost
// it can get it once more with the token it spent (lib/auth/pair-refresh-grace.ts).

const UPSTREAM_TIMEOUT_MS = 10_000;
const NO_STORE = { 'Cache-Control': 'no-store', Pragma: 'no-cache' };

/**
 * How to ask the sealed endpoint while it is still one this webmail is
 * configured for: the structured-login endpoint of an admin-configured JMAP
 * server (password grants), or the discovered token endpoint of its server
 * entry (SSO grants). Null when it is neither (any more).
 */
async function trustedRequest(sealed: SealedRefresh): Promise<((init: ProviderRequestInit) => Promise<Response>) | null> {
  const { tokenEndpoint, serverId } = sealed;
  const base = tokenEndpoint.replace(/\/auth\/token$/, '');
  if (base !== tokenEndpoint && await isTrustedJmapServerUrl(base)) {
    return (init) => fetch(tokenEndpoint, { ...init, redirect: 'error' });
  }
  const options = { fallbackClientId: DEFAULT_CLIENT_ID };
  try {
    if (await getTokenEndpoint(serverId, options) !== tokenEndpoint) return null;
    const { discoveryUrl } = getRequiredConfig(serverId, options);
    return (init) => fetchProviderEndpoint(tokenEndpoint, init, { discoveryUrl });
  } catch {
    // No OAuth configured for it (any more).
    return null;
  }
}

/**
 * Whether the sealed token is for a server that is only an extra account:
 * its server entry, the server of a structured-login endpoint (password
 * grants), or for an OAuth grant without an entry the global server it
 * signed in at.
 */
async function forExtraAccountOnly(sealed: SealedRefresh): Promise<boolean> {
  const base = sealed.tokenEndpoint.replace(/\/auth\/token$/, '');
  if (await phoneSignInRefused({ serverId: sealed.serverId, serverUrl: base !== sealed.tokenEndpoint ? base : null })) return true;
  if (sealed.serverId) return false;
  try {
    return await phoneSignInRefused({ serverUrl: getRequiredConfig(null, { fallbackClientId: DEFAULT_CLIENT_ID }).serverUrl });
  } catch {
    return false;
  }
}

function oauthError(error: string, status: number) {
  return NextResponse.json({ error }, { status, headers: NO_STORE });
}

export async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(await request.text());
  } catch {
    return oauthError('invalid_request', 400);
  }
  if (params.get('grant_type') !== 'refresh_token') {
    return oauthError('unsupported_grant_type', 400);
  }
  const presented = params.get('refresh_token') ?? '';
  const sealed = openPhoneRefreshToken(presented);
  if (!sealed) {
    return oauthError('invalid_grant', 400);
  }

  if (await forExtraAccountOnly(sealed)) {
    logger.warn('Pair token proxy: refused a server kept for extra accounts');
    return oauthError('invalid_grant', 400);
  }

  // A retry after a lost rotation: answer it from the kept answer, before the
  // provider sees the spent token (some treat its reuse as theft and revoke
  // the new one too).
  try {
    const kept = await takeRotation(presented);
    if (kept) {
      logger.info('Pair token proxy: answered a retry after a rotation once more');
      return NextResponse.json(kept, { headers: NO_STORE });
    }
  } catch (error) {
    logger.warn('Pair token proxy: could not check for a kept rotation', { error: loggableError(error) });
  }

  const upstreamParams = new URLSearchParams({
    grant_type: 'refresh_token',
    refresh_token: sealed.refreshToken,
    client_id: sealed.clientId,
  });
  // The secret is the admin's, for the admin's servers only - as configured
  // now, not when the token was sealed: a server removed or moved since then
  // gets neither the secret nor the unguarded fetch.
  const trusted = sealed.trusted ? await trustedRequest(sealed) : null;
  const secret = trusted ? getClientSecret(sealed.serverId) : '';
  if (secret) upstreamParams.set('client_secret', secret);

  let upstream: Response;
  try {
    const init: ProviderRequestInit = {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: upstreamParams.toString(),
      signal: AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    };
    // The body carries the refresh token and the client secret: never follow
    // a redirect with it. A user-chosen server goes through the
    // rebinding-safe fetch (which never follows redirects either).
    upstream = trusted
      ? await trusted(init)
      : (await fetchPublicUrl(sealed.tokenEndpoint, init)) as unknown as Response;
  } catch (error) {
    logger.warn('Pair token proxy: provider unreachable', {
      error: loggableError(error),
    });
    return oauthError('temporarily_unavailable', 503);
  }

  if (!upstream.ok) {
    // 400/401/403: the grant is dead (expired, revoked, password changed) and
    // the app signs the account out. Anything else is an outage it waits out.
    const dead = upstream.status === 400 || upstream.status === 401 || upstream.status === 403;
    logger.warn('Pair token proxy: refresh rejected', { status: upstream.status });
    return oauthError(dead ? 'invalid_grant' : 'temporarily_unavailable', dead ? 400 : 503);
  }

  let tokens: { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown; token_type?: unknown };
  try {
    tokens = await readJsonCapped(upstream, OAUTH_ANSWER_MAX_BYTES);
  } catch {
    return oauthError('temporarily_unavailable', 503);
  }
  if (typeof tokens.access_token !== 'string' || !tokens.access_token) {
    return oauthError('temporarily_unavailable', 503);
  }

  const refreshToken = typeof tokens.refresh_token === 'string' && tokens.refresh_token
    ? tokens.refresh_token
    : sealed.refreshToken;
  const answer: RotatedAnswer = {
    access_token: tokens.access_token,
    token_type: typeof tokens.token_type === 'string' ? tokens.token_type : 'Bearer',
    ...(typeof tokens.expires_in === 'number' ? { expires_in: tokens.expires_in } : {}),
    refresh_token: sealPhoneRefreshToken({ ...sealed, refreshToken }),
  };
  if (refreshToken !== sealed.refreshToken) {
    try {
      await rememberRotation(presented, answer);
    } catch (error) {
      logger.warn('Pair token proxy: could not keep the rotation for a retry', { error: loggableError(error) });
    }
  }
  return NextResponse.json(answer, { headers: NO_STORE });
}
