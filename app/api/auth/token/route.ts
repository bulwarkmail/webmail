import { NextRequest, NextResponse } from 'next/server';
import { observeUpstream } from '@/lib/metrics/upstream';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import {
  refreshTokenCookieName,
  refreshTokenServerCookieName,
  accessTokenCookieName,
  cachedAccessTokenExpiry,
  decodeCachedAccessToken,
} from '@/lib/oauth/tokens';
import {
  exchangeCodeForTokens,
  buildOAuthRequest,
  getMetadata,
  getRequiredConfig,
  defaultClientOptions,
  DEFAULT_CLIENT_ID,
} from '@/lib/oauth/token-exchange';
import { configManager } from '@/lib/admin/config-manager';
import { pickRequestHost } from '@/lib/admin/domain-branding';
import { loginServerOfHost } from '@/lib/admin/login-server';
import { hasSingleSignInServer, signInIssuerRule } from '@/lib/oauth/sign-in-servers';
import { callbackIssuerAccepted, type OAuthMetadata } from '@/lib/oauth/discovery';
import { answerFields, loggableError, readRefusal } from '@/lib/oauth/answer-summary';
import { fetchProviderEndpoint } from '@/lib/oauth/provider-fetch';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { deletionsThatFit } from '@/lib/oauth/set-cookie-budget';
import {
  buildEndSessionUrl,
  clearIdToken,
  getPostLogoutRedirectUri,
  ID_TOKEN_COOKIE,
  idTokenCookieName,
  idTokenCookiePath,
  isEndSessionEnabled,
  isRevokeOnSignOutEnabled,
  storeIdToken,
} from '@/lib/oauth/end-session';
import { clearSlotSignIn } from '@/lib/oauth/provider-sign-in-cookies';
import { cacheAccessToken, noteSignedOut, redeemRefreshToken, refreshTokenServer, storeRenewedTokens, tokenServerUrl, wasSignedOut, type TokenServer } from '@/lib/oauth/slot-renewal';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { findServerById, parseJmapServers } from '@/lib/admin/jmap-servers';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import {
  clearSignInStamp,
  isPastMaxAge,
  maxSessionHoursFor,
  readIdTokenStamp,
  readSignInStamp,
  signInStampCookieName,
  SESSION_TOO_OLD,
  tokenSignedInAt,
  writeSignInStamp,
} from '@/lib/auth/session-age';
import { clearStalwartAuthContextInStore, makeRoomForTokens, readStalwartAuthContextFromStore, wopiSignInOf } from '@/lib/stalwart/auth-context';
import { accountSlotFromBody } from '@/lib/stalwart/credentials';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { revokeWopiTokens } from '@/lib/wopi/revocation';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import {
  clearCustomUpstream,
  customUpstreamCookieName,
  readCustomUpstream,
  resolveCustomUpstream,
  writeCustomUpstream,
  type CustomUpstream,
} from '@/lib/oauth/custom-upstream';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';
import { OTHER_SIGN_IN, SIGNED_IN_AT_HEADER } from '@/lib/session-policy/constants';

function parseSlot(raw: string | null): number | null {
  if (raw === null) return null;
  const slot = parseInt(raw, 10);
  if (isNaN(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS) return null;
  return slot;
}

function getSlot(request: NextRequest): number {
  return parseSlot(request.nextUrl.searchParams.get('slot')) ?? 0;
}

// Sign-out waits for this route, so an unresponsive revocation endpoint must
// not hold it up for long.
const REVOCATION_TIMEOUT_MS = 3000;

/** What a provider answers to a renewal when waiting doesn't help: the grant is gone, or the user has to sign in there again (OpenID Connect Core section 3.1.2.6). */
const NEEDS_NEW_SIGN_IN: ReadonlySet<string> = new Set(['invalid_grant', 'interaction_required', 'login_required', 'consent_required']);

async function revokeRefreshToken(
  token: string,
  serverId: string | null,
  metadata: OAuthMetadata | null,
  upstream: CustomUpstream | null,
  clientId?: string,
  clientRegistered?: boolean,
  passwordLogin?: boolean,
): Promise<void> {
  const revocationEndpoint = metadata?.revocation_endpoint;
  if (!revocationEndpoint) return;
  const mailServerIssuer = Boolean(clientId || clientRegistered || passwordLogin);

  try {
    const clientOptions = await defaultClientOptions(serverId, upstream, {
      ...(clientId ? { clientId } : {}),
      ...(clientRegistered ? { clientRegistered: true } : {}),
      ...(mailServerIssuer ? { mailServerIssuer: true } : {}),
    });
    const request = buildOAuthRequest({
      token,
      token_type_hint: 'refresh_token',
    }, metadata, serverId, clientOptions);
    const { discoveryUrl, trustedUrls } = getRequiredConfig(serverId, clientOptions);
    // Never follow a redirect with the refresh token and client secret: the
    // endpoint was validated, its redirect target was not.
    const revocationResponse = await observeUpstream('oauth', () => fetchProviderEndpoint(revocationEndpoint, {
      method: 'POST',
      headers: request.headers,
      body: request.body,
      signal: AbortSignal.timeout(REVOCATION_TIMEOUT_MS),
      redirect: 'error',
    }, { discoveryUrl, upstream, trustedUrls }));
    if (!revocationResponse.ok) {
      logger.warn('Token revocation returned error', { ...await readRefusal(revocationResponse, request) });
    }
  } catch (err) {
    logger.error('Token revocation network error', { error: loggableError(err) });
  }
}

/**
 * The provider logout URL for a slot being signed out, or null when there is
 * none to visit. A logout URL the admin configured (#1279) goes before the
 * discovered one: it is there for providers that advertise none, such as
 * Stalwart, and for a logout page shared with other apps, which must keep
 * working once the provider starts advertising its own.
 */
function endSessionUrlFor(metadata: OAuthMetadata | null, serverId: string | null, idToken: string | undefined, upstream: CustomUpstream | null, boundHost: string | null): string | null {
  if (!isEndSessionEnabled()) return null;
  let clientId: string;
  let configuredEndpoint: string | undefined;
  try {
    ({ clientId, endSessionUrl: configuredEndpoint } = upstream ? getRequiredConfig(serverId, { upstream }) : getRequiredConfig(serverId));
  } catch {
    return null;
  }
  const endpoint = configuredEndpoint || metadata?.end_session_endpoint;
  if (!endpoint) return null;
  return buildEndSessionUrl({
    endpoint,
    clientId,
    idToken,
    postLogoutRedirectUri: getPostLogoutRedirectUri(boundHost),
  });
}

type CookieStore = Awaited<ReturnType<typeof cookies>>;

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  try {
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { code, code_verifier, redirect_uri, slot: bodySlot, server_id: bodyServerId, remember: bodyRemember, custom_server_url: customServerUrl, client_id: bodyClientId, iss } = json;
    // "Remember me" left unticked: the cookies end with the browser session.
    // Clients from before the choice remembered every sign-in.
    const remember = bodyRemember !== false;

    if (!code || !code_verifier || !redirect_uri) {
      return NextResponse.json({ error: 'Missing required parameters' }, { status: 400 });
    }

    const slot = accountSlotFromBody(bodySlot) ?? getSlot(request);
    const serverId = typeof bodyServerId === 'string' && bodyServerId ? bodyServerId : null;

    // The desktop app signs in to a server the user typed, with a client it
    // registered there. Nothing configured here knows about either.
    const customUpstream = IS_DESKTOP_BUILD && !serverId ? await resolveCustomUpstream(customServerUrl, bodyClientId) : null;
    if (IS_DESKTOP_BUILD && !serverId && !customUpstream) {
      return NextResponse.json({ error: 'invalid_server_url' }, { status: 400 });
    }

    // RFC 9207: a code answered by another issuer than the server this sign-in
    // names is refused before the code or the verifier goes anywhere, and so
    // is one without `iss` from a provider that says it always sends it. The
    // issuer is that of metadata passing the sign-in rule (signInIssuerRule);
    // without such metadata the exchange below finds no token endpoint. The
    // desktop app's own sign-in to a server it typed (lib/desktop/browser-sign-in.ts)
    // checks `iss` itself before it gets here and sends none.
    const metadata = await getMetadata(serverId, customUpstream ? { upstream: customUpstream } : undefined, customUpstream ? undefined : signInIssuerRule());
    const issRequired = !customUpstream && metadata?.authorization_response_iss_parameter_supported === true;
    if (!callbackIssuerAccepted(iss, metadata?.issuer, issRequired)) {
      logger.warn('Token exchange: the answer came from another issuer than the one asked');
      return NextResponse.json({ error: 'Issuer mismatch' }, { status: 400 });
    }

    // Only as an extra account: needs a sign-in to another server here (#1687).
    const signInServer = customUpstream ? customUpstream.serverUrl : getRequiredConfig(serverId).serverUrl;
    const extraAccount = await checkExtraAccountSignIn(request, signInServer, '');
    if (!extraAccount.ok) return extraAccount.response;

    const tokens = await exchangeCodeForTokens(code, code_verifier, redirect_uri, serverId, customUpstream ? { upstream: customUpstream } : undefined);
    // A sign-in: the maximum session length counts from here, on the server
    // and, from this answer, in the browser.
    const signedInAt = Date.now();

    const response = NextResponse.json({
      access_token: tokens.access_token,
      expires_in: tokens.expires_in,
      signed_in_at: signedInAt,
    });

    const cookieStore = await cookies();
    const aside = clearSlotSignIn(cookieStore, slot);
    if (tokens.refresh_token) {
      const cookieName = refreshTokenCookieName(slot);
      const options = getSignInCookieOptions(remember);
      cookieStore.set(cookieName, tokens.refresh_token, options);
      // The stamp also names the server that issued the token, which is
      // where it is renewed and revoked (lib/oauth/slot-renewal.ts).
      writeSignInStamp(cookieStore, slot, {
        signedInAt,
        refreshToken: tokens.refresh_token,
        serverId,
        ...(customUpstream ? { customServer: customUpstream.serverUrl } : {}),
      }, options);
    } else {
      writeSignInStamp(cookieStore, slot, {
        signedInAt,
        refreshToken: tokens.access_token,
        idToken: tokens.id_token,
        serverId,
        ...(customUpstream ? { customServer: customUpstream.serverUrl } : {}),
      }, getSignInCookieOptions(remember));
    }
    const cachedAccessToken = cacheAccessToken(cookieStore, slot, tokens.access_token, tokens.expires_in || 3600, [tokens.refresh_token, serverId, aside], remember);
    storeIdToken(cookieStore, slot, tokens.id_token, request.nextUrl.basePath, [tokens.refresh_token, cachedAccessToken, serverId, aside], remember);
    // Persist which server entry minted this refresh token so the PUT/DELETE
    // handlers can route the refresh/revocation calls to the right token
    // endpoint without the client having to track it across page loads.
    const serverCookieName = refreshTokenServerCookieName(slot);
    if (serverId) {
      cookieStore.set(serverCookieName, serverId, getCookieOptions());
    } else if (cookieStore.get(serverCookieName)) {
      deleteCookie(cookieStore, serverCookieName);
    }
    if (customUpstream) writeCustomUpstream(cookieStore, slot, customUpstream, remember);
    makeRoomForTokens(cookieStore, slot, [tokens.refresh_token, cachedAccessToken, serverId, aside]);

    return response;
  } catch (error) {
    return internalServerError('Token exchange error', error);
  }
});

export const PUT = noStore(async function PUT(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const slot = getSlot(request);
    const cookieName = refreshTokenCookieName(slot);
    const cookieStore = await cookies();
    const refreshToken = cookieStore.get(cookieName)?.value;
    // A sign-in without "Remember me": the rotated token keeps ending with
    // the browser session instead of turning into a 30-day cookie.
    const remember = request.nextUrl.searchParams.get('remember') !== 'false';

    if (!refreshToken) {
      deleteCookie(cookieStore, accessTokenCookieName(slot));
      return NextResponse.json({ error: 'No refresh token' }, { status: 401 });
    }

    // The token only ever goes back to the server that issued it. When the
    // cookies can't say which one that was, the sign-in ends here and the
    // token goes nowhere.
    const bound = await refreshTokenServer(cookieStore, slot, refreshToken);
    if (!bound) {
      logger.warn('Token refresh: the refresh token is not bound to the server named for it; signing the slot out', { slot });
      await signOutSlot(cookieStore, slot, request.nextUrl.basePath, false);
      clearStalwartAuthContextInStore(cookieStore, slot);
      return NextResponse.json({ error: 'invalid_grant' }, { status: 401 });
    }
    const { serverId, upstream } = bound;

    // The organisation's maximum session length (lib/auth/session-age.ts).
    // A refresh token without a matching stamp (from before stamps, or one
    // whose stamp was deleted) counts from the fixed time the server first
    // enforced the limits, never from now.
    const age = await tokenSignedInAt(cookieStore, slot, refreshToken);
    if (age) {
      const context = readStalwartAuthContextFromStore(cookieStore, slot);
      const account = age.stamp?.account ?? (context?.address || context?.accountName) ?? context?.username ?? null;
      const maxHours = await maxSessionHoursFor(account);
      if (isPastMaxAge(age.signedInAt, maxHours)) {
        await signOutSlot(cookieStore, slot, request.nextUrl.basePath, false);
        // Office editors this session opened end with it.
        const signIn = await wopiSignInOf(cookieStore, slot);
        await revokeWopiTokens(cookieStore, slot, signIn ? [signIn] : []);
        clearStalwartAuthContextInStore(cookieStore, slot);
        return NextResponse.json({ error: SESSION_TOO_OLD, maxHours }, { status: 401 });
      }
      // Bind the time to this token from now on, and record whether the
      // sign-in is remembered (#1509) and which server issued the token
      // where a stamp from before doesn't say.
      if (!age.stamp || age.stamp.remember === undefined || age.stamp.serverId === undefined) {
        writeSignInStamp(cookieStore, slot, {
          signedInAt: age.signedInAt,
          refreshToken,
          ...(account ? { account } : {}),
          ...(age.stamp?.remember !== undefined ? { remember: age.stamp.remember } : {}),
          serverId,
          ...(upstream ? { customServer: upstream.serverUrl } : {}),
          ...(bound.clientId ? { clientId: bound.clientId } : {}),
          ...(bound.clientRegistered ? { clientRegistered: true } : {}),
          ...(bound.passwordLogin ? { passwordLogin: true } : {}),
        }, getSignInCookieOptions(age.stamp?.remember ?? remember));
      }
    }
    // Which sign-in the token is from. The page compares it with the account it
    // asks for (stores/auth/slot-credentials.ts).
    const server_url = tokenServerUrl(bound);
    const signedIn = {
      ...(age ? { signed_in_at: age.signedInAt } : {}),
      // Null: a sign-in that got no name in ten minutes gets none any more.
      ...(age?.stamp?.account ? { account: age.stamp.account } : age?.stamp && Date.now() - age.signedInAt > 10 * 60_000 ? { account: null } : {}),
      // Without a readable stamp the time is only the limit's start, nobody's sign-in time.
      ...(age && !age.stamp ? { unstamped: true } : {}),
      ...(server_url ? { server_url } : {}),
    };
    // A page open since before the slot went to another sign-in: it gets no
    // token, and the other sign-in's is not spent on its behalf.
    const expected = request.headers.get(SIGNED_IN_AT_HEADER);
    if (expected && age?.stamp && expected !== String(age.signedInAt)) {
      return NextResponse.json({ error: OTHER_SIGN_IN, ...signedIn }, { status: 409 });
    }

    // A session restore calls this to get its token back, not because the
    // current one expired. Serving the cached token avoids spending a refresh
    // the IdP may legitimately reject: Rauthy stamps refresh tokens with
    // nbf = iat + access_token_lifetime - 60, so refreshing early fails with
    // "Token is not valid yet" for most of the access token's life (#552).
    //
    // `force=true` means the caller was told the current token is no good (a
    // 401 from JMAP, or a scheduled renewal), so the cache must be skipped.
    const force = request.nextUrl.searchParams.get('force') === 'true';
    if (!force) {
      const cached = decodeCachedAccessToken(cookieStore.get(accessTokenCookieName(slot))?.value);
      if (cached) {
        return NextResponse.json({
          access_token: cached.accessToken,
          expires_in: cached.expiresIn,
          ...signedIn,
        });
      }
    }

    // Discovery or the token endpoint out of reach is an outage: the client
    // waits it out. A 500 here would count toward signing the user out.
    // The device's OS policy refuses this server for now. The cookies stay, so the
    // account comes back with no sign-in if the policy does.
    const refusedByDevice = upstream ? devicePolicyServerRefusal(upstream.serverUrl) : null;
    if (refusedByDevice) return refusedByDevice;
    // A token a sign-out dropped is not spent, and what a renewal that was
    // under way got for it is not written back. Cookies are left as they are:
    // a newer sign-in may hold the slot by now.
    const signedOutAnswer = () => NextResponse.json({ error: 'signed_out' }, { status: 401 });
    if (wasSignedOut(refreshToken)) return signedOutAnswer();
    const redemption = await redeemRefreshToken(refreshToken, serverId, upstream, bound.clientId, bound.clientRegistered, bound.passwordLogin);
    if (wasSignedOut(refreshToken)) return signedOutAnswer();
    if (redemption.kind === 'unreachable') {
      logger.warn('Token refresh: provider unreachable', { error: redemption.message });
      return NextResponse.json({ error: 'Token endpoint unavailable' }, { status: 503 });
    }

    if (redemption.kind === 'refused') {
      const { status, error } = redemption.refusal;
      logger.error('Token refresh failed', { ...redemption.refusal });
      // Drop the refresh token only when the server definitively rejected it
      // (invalid/expired/revoked grant). A 5xx or 429 is an outage - keeping
      // the cookie lets the session resume once the server is back. So does
      // any refusal that doesn't ask for a new sign-in while the last access
      // token hasn't expired: a provider that takes no early renewal (#552)
      // takes a later one.
      const early = !NEEDS_NEW_SIGN_IN.has(error ?? '') && cachedAccessTokenExpiry(cookieStore.get(accessTokenCookieName(slot))?.value) * 1000 > Date.now();
      if (!early && (status === 400 || status === 401 || status === 403)) {
        deleteCookie(cookieStore, cookieName);
        deleteCookie(cookieStore, refreshTokenServerCookieName(slot));
        deleteCookie(cookieStore, accessTokenCookieName(slot));
        clearCustomUpstream(cookieStore, slot);
        clearIdToken(cookieStore, slot, request.nextUrl.basePath);
        // Only invalid_grant says the login itself is over. invalid_client, or
        // a provider refusing an early refresh (#552), says nothing about it,
        // and the client keeps the account's local data for those.
        return NextResponse.json({ error: error === 'invalid_grant' ? 'invalid_grant' : 'Refresh failed' }, { status: 401 });
      }
      return NextResponse.json({ error: 'Token endpoint unavailable' }, { status: 503 });
    }

    const { tokens } = redemption;
    if (!tokens.access_token) {
      // Which fields came, not their values: the answer may still hold tokens.
      logger.error('Refresh response missing access_token', { fields: answerFields(tokens) });
      return NextResponse.json({ error: 'Invalid token response' }, { status: 502 });
    }

    const server: TokenServer = bound.passwordLogin && !bound.clientId && redemption.clientId
      ? { ...bound, clientId: redemption.clientId, ...(redemption.clientRegistered ? { clientRegistered: true } : {}) }
      : bound;
    const { expiresIn } = storeRenewedTokens(cookieStore, slot, { ...tokens, access_token: tokens.access_token }, {
      // The sign-in's own choice, sealed in its stamp, before the page's word.
      remember: age?.stamp?.remember ?? remember,
      age,
      basePath: request.nextUrl.basePath,
      server,
    });

    return NextResponse.json({
      access_token: tokens.access_token,
      expires_in: expiresIn,
      ...signedIn,
    });
  } catch (error) {
    logger.error('Token refresh error', { error: loggableError(error) });
    // On the desktop this route runs on the user's machine, so an unreachable
    // mail server lands here. The client signs out after repeated 500s; a 503
    // tells it to keep the session and try again.
    if (IS_DESKTOP_BUILD) return NextResponse.json({ error: 'Token endpoint unavailable' }, { status: 503 });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
});

/**
 * The provider a slot without a refresh token signed in at, for ending its
 * session there, and whether the slot's id token is that provider's. The
 * sign-in's sealed stamp says so (lib/auth/session-age.ts): it names the id
 * token, or the access token in the slot's context or cache.
 *
 * `jmap_rts` alone isn't sealed, so it doesn't choose between providers.
 * With only one there is nothing to choose; with several, a slot that names
 * none signs out at the configured server without the id token, and one that
 * names a listed server signs out here alone (null).
 */
async function endSessionServer(cookieStore: CookieStore, slot: number, idToken: string | undefined): Promise<(TokenServer & { ownsIdToken: boolean }) | null> {
  const named = cookieStore.get(refreshTokenServerCookieName(slot))?.value || null;
  const record = await readCustomUpstream(cookieStore, slot);
  // Nothing is sealed without a session secret: the cookies decide.
  if (!hasSessionSecret()) return { serverId: named, upstream: record, ownsIdToken: true };

  const byIdToken = idToken ? readIdTokenStamp(cookieStore, slot, idToken) : null;
  const accessTokens = [
    /^Bearer (\S+)$/.exec(readStalwartAuthContextFromStore(cookieStore, slot)?.authHeader ?? '')?.[1],
    decodeCachedAccessToken(cookieStore.get(accessTokenCookieName(slot))?.value)?.accessToken,
  ];
  const stamp = byIdToken ?? accessTokens.reduce<ReturnType<typeof readSignInStamp>>(
    (found, token) => found ?? (token ? readSignInStamp(cookieStore, slot, token) : null), null);
  if (stamp) {
    if (stamp.customServer) {
      return record?.serverUrl === stamp.customServer ? { serverId: null, upstream: record, ownsIdToken: !!byIdToken } : null;
    }
    const serverId = stamp.serverId ?? null;
    const servers = parseJmapServers(configManager.get<unknown>('jmapServers', []));
    if (serverId !== null && !findServerById(servers, serverId)) return null;
    return { serverId, upstream: null, ownsIdToken: !!byIdToken };
  }
  if (hasSingleSignInServer()) return { serverId: named, upstream: null, ownsIdToken: true };
  return named || record ? null : { serverId: null, upstream: null, ownsIdToken: false };
}

/**
 * Revoke a slot's refresh token and clear its token cookies. With
 * `endSession`, also returns the URL that ends the provider's session, or null
 * when there is no usable logout URL. `boundHost` is the request's host when
 * it signs in to a server of its own (lib/admin/login-server.ts). Without
 * `revoke` the token is only dropped from the browser.
 */
async function signOutSlot(
  cookieStore: CookieStore,
  slot: number,
  basePath: string | undefined,
  endSession: boolean,
  boundHost: string | null = null,
  revoke = true,
): Promise<string | null> {
  const cookieName = refreshTokenCookieName(slot);
  const refreshToken = cookieStore.get(cookieName)?.value;
  // A push preview renewing with this token right now must not write the
  // rotated one back after this answer cleared it (#1509).
  if (refreshToken) noteSignedOut(refreshToken);
  // A refresh token is revoked only at the server that issued it. When the
  // cookies can't say which one that was, nothing is sent anywhere and the
  // cookies are just cleared.
  const idToken = cookieStore.get(idTokenCookieName(slot))?.value;
  const withoutRefreshToken = refreshToken || !endSession ? null : await endSessionServer(cookieStore, slot, idToken);
  const bound = refreshToken ? await refreshTokenServer(cookieStore, slot, refreshToken) : withoutRefreshToken;
  const serverId = bound?.serverId ?? null;
  const upstream = bound?.upstream ?? null;
  const idTokenHint = refreshToken || withoutRefreshToken?.ownsIdToken ? idToken : undefined;

  // With revocation off (#1388) the token is only dropped from the browser.
  const tokenToRevoke = refreshToken && revoke && isRevokeOnSignOutEnabled() ? refreshToken : undefined;
  let endSessionUrl: string | null = null;
  if (bound && (tokenToRevoke || endSession)) {
    const mailServerIssuer = Boolean(bound.clientId || bound.clientRegistered || bound.passwordLogin);
    const discoveryOptions = upstream
      ? { upstream }
      : {
          fallbackClientId: DEFAULT_CLIENT_ID,
          ...(bound.clientId ? { clientId: bound.clientId } : {}),
          ...(bound.clientRegistered ? { clientRegistered: true } : {}),
          ...(mailServerIssuer ? { mailServerIssuer: true } : {}),
        };
    const metadata = await getMetadata(serverId, discoveryOptions).catch((err) => {
      logger.warn('Failed to discover OAuth metadata during logout', { error: loggableError(err) });
      return null;
    });
    if (tokenToRevoke) await revokeRefreshToken(tokenToRevoke, serverId, metadata, upstream, bound.clientId, bound.clientRegistered, bound.passwordLogin);
    if (endSession && !mailServerIssuer) endSessionUrl = endSessionUrlFor(metadata, serverId, idTokenHint, upstream, boundHost);
  }

  // Cleared whether or not revocation worked: the browser must not be able
  // to resume a session the user ended. Only cookies the browser sent are
  // cleared - signing out of every slot would otherwise answer with a
  // Set-Cookie header per slot and cookie, too large for some proxies.
  for (const name of [cookieName, refreshTokenServerCookieName(slot), accessTokenCookieName(slot)]) {
    if (cookieStore.get(name)) deleteCookie(cookieStore, name);
  }
  clearSignInStamp(cookieStore, slot);
  clearCustomUpstream(cookieStore, slot);
  if (idToken !== undefined) clearIdToken(cookieStore, slot, basePath);
  return endSessionUrl;
}

export const DELETE = noStore(async function DELETE(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const params = request.nextUrl.searchParams;
    const basePath = request.nextUrl.basePath;
    const cookieStore = await cookies();
    await configManager.ensureLoaded();
    const boundHost = loginServerOfHost(request) ? pickRequestHost(request) : null;

    if (params.get('all') === 'true') {
      // One top-level navigation can end only one provider session, so the
      // caller names the slot whose provider should be signed out, if any.
      const endSessionSlot = parseSlot(params.get('end_session_slot'));
      const slots = Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, i) => i);
      // One answer holds only so many deletions. The refresh tokens go first,
      // each revoked in the request that deletes it; the rest is left as it
      // is for the request `more` asks the page for.
      const { names, more } = deletionsThatFit(
        cookieStore,
        [refreshTokenCookieName, accessTokenCookieName, idTokenCookieName, refreshTokenServerCookieName, customUpstreamCookieName, signInStampCookieName],
        { pathOf: (name) => (name.startsWith(ID_TOKEN_COOKIE) ? idTokenCookiePath(basePath) : '/') },
      );
      const part = {
        get: (name: string) => cookieStore.get(name),
        set: (name: string, value: string, options?: object) => { if (names.has(name)) cookieStore.set(name, value, options); },
      } as unknown as CookieStore;
      const urls = await Promise.all(
        slots.map((i) => signOutSlot(part, i, basePath, i === endSessionSlot, boundHost, names.has(refreshTokenCookieName(i)))),
      );
      const endSessionUrl = endSessionSlot === null ? null : urls[endSessionSlot];
      return NextResponse.json({ ok: true, ...(more && { more }), ...(endSessionUrl && { end_session_url: endSessionUrl }) });
    }

    const endSessionUrl = await signOutSlot(cookieStore, getSlot(request), basePath, params.get('end_session') === 'true', boundHost, params.get('revoke') !== 'false');
    return NextResponse.json({ ok: true, ...(endSessionUrl && { end_session_url: endSessionUrl }) });
  } catch (error) {
    return internalServerError('Token revocation error', error);
  }
});
