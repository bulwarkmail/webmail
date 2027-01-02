import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { getPasswordLoginScope, refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { clearEarlierSignIn } from '@/lib/oauth/provider-sign-in-cookies';
import { configManager } from '@/lib/admin/config-manager';
import { passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { isPublicHttpUrl } from '@/lib/security/url-guard';
import { recordLogin } from '@/lib/telemetry/login-tracker';
import { findServerByUrl, findServerById, resolveTrustedJmapUrl } from '@/lib/admin/jmap-servers';
import { DEFAULT_CLIENT_ID, getClientSecret } from '@/lib/oauth/token-exchange';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { stalwartPasswordLogin } from '@/lib/auth/stalwart-password-login';
import { loginClientAddress } from '@/lib/auth/client-address';
import { reserveLoginAttempt } from '@/lib/auth/verify-budget';
import { tooManyAttempts } from '@/lib/auth/too-many-attempts';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { writeSignInStamp } from '@/lib/auth/session-age';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { isDesktopTrustedServer } from '@/lib/desktop/trusted-servers';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { writeCustomUpstream } from '@/lib/oauth/custom-upstream';
import { accountSlotFromBody } from '@/lib/stalwart/credentials';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { configuredJmapServerUrl, configuredJmapServers } from '@/lib/stalwart/upstream';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { noStore } from '@/lib/api/no-store';

/**
 * Exchange a password + (optional) TOTP code for OAuth tokens.
 *
 * Stalwart rejects TOTP over HTTP Basic, so a TOTP login goes through its
 * structured login endpoint instead (see stalwartPasswordLogin). This
 * route drives that flow server-side (avoiding browser CORS against the mail
 * server, same as OAuth discovery) and keeps the refresh token in the slot's
 * httpOnly cookie.
 *
 * Token-based auth also survives TOTP rotation, unlike basic auth which embeds
 * the (≈30s) code in every request.
 */

async function attemptLogin(
  upstreamUrl: string,
  username: string,
  password: string,
  totp: string | undefined,
  redirectUri: string,
  slot: number,
  serverId: string | null,
  upstreamTrusted: boolean,
  clientIp: string,
  rememberMe: boolean,
  typedServer: boolean,
  extraHeaders: Record<string, string>,
  basePath: string | undefined,
): Promise<NextResponse> {
  const base = upstreamUrl.replace(/\/+$/, '');

  // Per-server OAuth credentials override the global ones when the requested
  // server entry has its own oauth block configured.
  const serverList = configuredJmapServers();
  const entry = findServerById(serverList, serverId);
  const configuredClientId = entry?.oauth?.clientId
    || configManager.get<string>('oauthClientId', '')
    || process.env.OAUTH_CLIENT_ID;
  const clientId = configuredClientId || DEFAULT_CLIENT_ID;
  const clientSecret = getClientSecret(serverId);
  const typed = (IS_DESKTOP_BUILD && !serverId) || typedServer;

  // Wrong passwords tried from here count against this server's address
  // upstream, so each client gets a failure budget (lib/auth/verify-budget.ts).
  const attempt = await reserveLoginAttempt(clientIp);
  if (!attempt) {
    return tooManyAttempts();
  }
  let result: Awaited<ReturnType<typeof stalwartPasswordLogin>>;
  try {
    result = await stalwartPasswordLogin({
      serverUrl: base,
      username,
      password,
      totp,
      clientId,
      clientSecret,
      redirectUri,
      trusted: upstreamTrusted,
      clientIp,
      // Stalwart 1.0 knows no client by the default name. A redirect mismatch
      // fallback on a configured server needs a session secret to seal the
      // registered client id for renewal across restarts.
      registerUnknownClient: !configuredClientId,
      registerOnRedirectMismatch: !configuredClientId && (typed || hasSessionSecret()),
      scope: configuredClientId ? getPasswordLoginScope() : undefined,
      extraHeaders,
    });
  } catch (error) {
    // A thrown error or outage says nothing about the password.
    await attempt.refund();
    throw error;
  }
  // Only a rejected password spends the budget. `totp_required` means the
  // password was right and the code is still missing, which every TOTP login
  // goes through once; outages say nothing about the password.
  if (!result.ok && result.error === 'invalid_credentials') await attempt.fail();
  else await attempt.refund();

  if (!result.ok) {
    if (result.status === 429) return tooManyAttempts(result.retryAfter ?? null);
    switch (result.error) {
      // A 404 means the server predates the structured login endpoint; let the
      // caller fall back to the legacy basic-auth path.
      case 'login_endpoint_missing':
        return NextResponse.json({ error: 'login_endpoint_missing', detail: result.detail }, { status: 404 });
      case 'login_rejected':
        return NextResponse.json({ error: 'login_failed', detail: result.detail }, { status: 502 });
      case 'server_too_old':
        return NextResponse.json({ error: 'server_too_old' }, { status: 409 });
      case 'invalid_server_url':
        return NextResponse.json({ error: 'invalid_server_url' }, { status: 400 });
      case 'login_unreachable':
        return NextResponse.json({ error: 'login_unreachable' }, { status: 502 });
      case 'totp_required':
        return NextResponse.json({ error: 'totp_required' }, { status: 401 });
      case 'invalid_credentials':
        return NextResponse.json({ error: 'invalid_credentials' }, { status: 401 });
      case 'login_failed':
        return NextResponse.json({ error: 'login_failed' }, { status: 502 });
      case 'token_exchange_failed':
        return NextResponse.json(
          result.detail !== undefined ? { error: 'token_exchange_failed', detail: result.detail } : { error: 'token_exchange_failed' },
          { status: 502 },
        );
      default:
        // A failure without its own answer is still one: never the success path below.
        return NextResponse.json({ error: 'login_failed' }, { status: 502 });
    }
  }

  logger.info('TOTP login succeeded');
  void recordLogin(username, base);
  // A server the user typed (and every server of the desktop app) is in no
  // configured list, so the refresh has to be told where this token belongs
  // and which client it was issued to (lib/oauth/custom-upstream.ts). That
  // record is sealed: without a session secret the refresh token isn't kept,
  // or its renewal would go to the configured server.
  const tokens = typed && !hasSessionSecret() ? { ...result.tokens, refresh_token: undefined } : result.tokens;
  const upstream = typed && tokens.refresh_token
    ? { serverUrl: base, clientId: result.clientId }
    : null;
  const stampClient = !typed
    ? { clientId: result.clientId, registered: result.registered }
    : undefined;
  return await storeAndRespond(tokens, slot, serverId, rememberMe, upstream, stampClient, basePath);
}

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  try {
    // A password login that skips the identity provider: none under
    // OAUTH_ONLY (GHSA-pgpj-r2xr-985r).
    await configManager.ensureLoaded();
    if (passwordSignInDisabled()) {
      return NextResponse.json({ error: 'password_login_disabled' }, { status: 403 });
    }

    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { serverUrl, username, password, totp, slot: bodySlot, server_id: bodyServerId, redirectUri: bodyRedirectUri, rememberMe } = json;

    if (!serverUrl || !username || !password) {
      return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
    }

    const slot = accountSlotFromBody(bodySlot) ?? 0;
    const requestedServerId = typeof bodyServerId === 'string' && bodyServerId ? bodyServerId : null;
    const totpCode = typeof totp === 'string' && totp ? totp : undefined;

    // Pin the upstream URL to a configured JMAP server. The list of allowed
    // servers is `jmapServerUrl` plus any entry from `jmapServers`. Only when
    // the user named none of them (and the deployment explicitly allows custom
    // JMAP endpoints) do we use the user-supplied URL - and even then it must
    // resolve to a public address. Their password belongs to that server, and
    // the browser goes on to use the token there.
    // Unlike pinUpstreamJmapUrl (lib/stalwart/upstream.ts), which the session
    // and context routes use: an entry picked by id wins, and a URL that
    // matches nothing signs in at the main server while custom endpoints are
    // off, instead of being refused.
    const configuredServerUrl = configuredJmapServerUrl();
    const allowCustomEndpoint = configManager.get<boolean>('allowCustomJmapEndpoint', false);
    const serverList = configuredJmapServers();

    let upstreamUrl: string;
    const refusedByDevice = devicePolicyServerRefusal(serverUrl);
    if (refusedByDevice) return refusedByDevice;

    let upstreamTrusted = true;
    // A server the user typed rather than one configured here.
    let typedServer = false;
    let resolvedServerId: string | null = null;
    const requestedEntry = findServerById(serverList, requestedServerId);
    const matchedEntry = requestedEntry || findServerByUrl(serverList, serverUrl);
    const customRequested = allowCustomEndpoint && !resolveTrustedJmapUrl(serverUrl, configuredServerUrl, serverList);

    if (matchedEntry) {
      upstreamUrl = matchedEntry.url;
      resolvedServerId = matchedEntry.id;
    } else if (configuredServerUrl && !customRequested) {
      upstreamUrl = configuredServerUrl;
    // Spelled out as in lib/admin/jmap-servers.ts, so other builds don't hold it.
    } else if (process.env.NEXT_PUBLIC_BULWARK_DESKTOP === '1' && isDesktopTrustedServer(serverUrl)) {
      upstreamUrl = serverUrl;
      typedServer = true;
    } else if (allowCustomEndpoint) {
      if (!(await isPublicHttpUrl(serverUrl))) {
        logger.warn('TOTP login: rejected non-public server URL');
        return NextResponse.json({ error: 'invalid_server_url' }, { status: 400 });
      }
      upstreamUrl = serverUrl;
      upstreamTrusted = false;
      typedServer = true;
    } else {
      return NextResponse.json({ error: 'jmap_server_not_configured' }, { status: 500 });
    }

    // Only as an extra account: needs a sign-in to another server here, and
    // the password check carries the login grant (#1687).
    const extraAccount = await checkExtraAccountSignIn(request, upstreamUrl, username, { withGrant: true });
    if (!extraAccount.ok) return extraAccount.response;

    // The redirect URI must be identical in the login and token-exchange steps,
    // and (when require_client_registration is on) registered for the client.
    // Prefer the browser-supplied callback URL the OAuth client already uses;
    // fall back to the upstream URL so the two steps still agree.
    const redirectUri =
      typeof bodyRedirectUri === 'string' && /^https?:\/\//.test(bodyRedirectUri)
        ? bodyRedirectUri
        : withoutTrailingSlashes(upstreamUrl);

    return await attemptLogin(
      upstreamUrl,
      username,
      password,
      totpCode,
      redirectUri,
      slot,
      resolvedServerId,
      upstreamTrusted,
      loginClientAddress(request, upstreamUrl),
      // Clients from before the flag remembered every sign-in.
      rememberMe !== false,
      typedServer,
      extraAccount.headers,
      request.nextUrl.basePath,
    );
  } catch (error) {
    // The sign-in limit can't be counted without the shared store: refused.
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    return internalServerError('TOTP login error', error);
  }
});

async function storeAndRespond(
  tokens: { access_token: string; expires_in?: number; refresh_token?: string },
  slot: number,
  serverId: string | null,
  rememberMe: boolean,
  upstream: { serverUrl: string; clientId: string } | null,
  stampClient: { clientId: string; registered: boolean } | undefined,
  basePath: string | undefined,
): Promise<NextResponse> {
  const cookieStore = await cookies();
  clearEarlierSignIn(cookieStore, slot, basePath);
  // A sign-in: the maximum session length counts from here (lib/auth/session-age.ts).
  const signedInAt = Date.now();
  if (tokens.refresh_token) {
    const cookieName = refreshTokenCookieName(slot);
    // Without "Remember me" the sign-in ends with the browser session.
    const options = getSignInCookieOptions(rememberMe);
    cookieStore.set(cookieName, tokens.refresh_token, options);
    // The token is renewed and revoked only at the server that issued it.
    writeSignInStamp(cookieStore, slot, {
      signedInAt,
      refreshToken: tokens.refresh_token,
      serverId,
      passwordLogin: true,
      ...(upstream ? { customServer: upstream.serverUrl } : {}),
      ...(stampClient ? { clientId: stampClient.clientId } : {}),
      ...(stampClient?.registered ? { clientRegistered: true } : {}),
    }, options);
  }
  const serverCookieName = refreshTokenServerCookieName(slot);
  if (serverId) {
    cookieStore.set(serverCookieName, serverId, getCookieOptions());
  } else {
    deleteCookie(cookieStore, serverCookieName);
  }
  if (upstream && tokens.refresh_token) writeCustomUpstream(cookieStore, slot, upstream, rememberMe);

  return NextResponse.json({
    access_token: tokens.access_token,
    expires_in: tokens.expires_in || 3600,
    has_refresh_token: !!tokens.refresh_token,
    signed_in_at: signedInAt,
  });
}
