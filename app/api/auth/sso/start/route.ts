import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { generateCodeVerifierServer, generateCodeChallengeServer, generateStateServer } from '@/lib/oauth/pkce-server';
import { getRequiredConfig, getDiscoveryValidator } from '@/lib/oauth/token-exchange';
import { discoverOAuth } from '@/lib/oauth/discovery';
import { signInIssuerRule } from '@/lib/oauth/sign-in-servers';
import { getOauthScopes, refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';
import { refreshTokenServer } from '@/lib/oauth/slot-renewal';
import { withProviderDataScopes } from '@/lib/oauth/scopes';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { configManager } from '@/lib/admin/config-manager';
import { loginServerOfHost } from '@/lib/admin/login-server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { desktopHandoffTarget, isMobileCodeChallenge, mobileHandoffTarget } from '@/lib/auth/mobile-handoff';
import { desktopHandoffEnabled } from '@/lib/auth/desktop-handoff-server';
import { holdWebAppSignIn, newWebAppState, reserveWebAppStart } from '@/lib/auth/web-app-handoff';
import { loginClientAddress } from '@/lib/auth/client-address';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { writeSsoPending } from '@/lib/auth/sso-pending';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { configuredJmapServers } from '@/lib/stalwart/upstream';
import { extraAccountOnlyServer, phoneSignInRefused, primarySignInRequired } from '@/lib/auth/extra-account';

const WEB_APP_CALLBACK_PATH = /^(\/[A-Za-z0-9._~-]+)*\/[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*\/auth\/callback$/;
const LOGIN_HINT = /^[!-~\u00a0-\uffff]{1,320}$/;

/**
 * A re-auth mints the grant a paired phone keeps using. Providers such as
 * Keycloak tie ordinary refresh tokens to the browser's login session, so
 * signing out on the desktop (RP-initiated logout) would sign the phone out
 * too; an `offline_access` token outlives that session. Only asked for when
 * the provider advertises it, as an unknown scope can fail the request.
 */
function reauthScopes(scopes: string, isReauth: boolean, supported: string[] | undefined): string {
  if (!isReauth || !supported?.includes('offline_access')) return scopes;
  const list = scopes.split(/\s+/).filter(Boolean);
  return list.includes('offline_access') ? scopes : [...list, 'offline_access'].join(' ');
}

export async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  try {
    if (!hasSessionSecret()) {
      return NextResponse.json({ error: 'SESSION_SECRET is required for SSO' }, { status: 500 });
    }

    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const {
      redirect_uri,
      locale,
      server_id: bodyServerId,
      mobile_redirect_uri: rawMobileRedirectUri,
      mobile_state: rawMobileState,
      mobile_code_challenge: rawMobileCodeChallenge,
      purpose: rawPurpose,
      slot: rawSlot,
      remember,
      fresh_login: freshLogin,
      web_app_code_challenge: rawWebAppCodeChallenge,
      login_hint: rawLoginHint,
      select_account: selectAccount,
    } = json;

    // `reauth` drives the step-up flow for device pairing: it forces a fresh
    // IdP login (prompt=login) and the /reauth/sso/complete handler sets the
    // short-lived pairing re-auth proof instead of logging the user in again.
    const isReauth = rawPurpose === 'reauth';

    if (!redirect_uri || typeof redirect_uri !== 'string') {
      return NextResponse.json({ error: 'Missing redirect_uri' }, { status: 400 });
    }

    const mobileRedirectUri =
      typeof rawMobileRedirectUri === 'string' && rawMobileRedirectUri
        ? rawMobileRedirectUri
        : null;
    const mobileState =
      typeof rawMobileState === 'string' && rawMobileState ? rawMobileState : null;
    if (mobileRedirectUri && !mobileHandoffTarget(mobileRedirectUri) && !desktopHandoffTarget(mobileRedirectUri)) {
      return NextResponse.json({ error: 'Invalid mobile_redirect_uri' }, { status: 400 });
    }
    // The desktop app's listener only ever gets a code. Without a challenge there'd be
    // tokens in the answer, on the way to a link.
    if (mobileRedirectUri && desktopHandoffTarget(mobileRedirectUri) && !isMobileCodeChallenge(rawMobileCodeChallenge)) {
      return NextResponse.json({ error: 'Invalid mobile_code_challenge' }, { status: 400 });
    }
    // The admin turned the desktop app's sign-in off here (a terminal server, say).
    if (mobileRedirectUri && desktopHandoffTarget(mobileRedirectUri) && !desktopHandoffEnabled()) {
      return NextResponse.json({ error: 'disabled' }, { status: 403 });
    }
    // An app build that sends a PKCE challenge gets a one-time code instead
    // of the tokens (lib/auth/handoff-store.ts). A malformed one is refused
    // rather than ignored, which would hand the tokens over in the link.
    const mobileCodeChallenge = mobileRedirectUri && rawMobileCodeChallenge != null && rawMobileCodeChallenge !== ''
      ? rawMobileCodeChallenge
      : null;
    if (mobileCodeChallenge !== null && !isMobileCodeChallenge(mobileCodeChallenge)) {
      return NextResponse.json({ error: 'Invalid mobile_code_challenge' }, { status: 400 });
    }

    const webAppChallenge = rawWebAppCodeChallenge != null && rawWebAppCodeChallenge !== '' ? rawWebAppCodeChallenge : null;
    if (webAppChallenge !== null && (!isMobileCodeChallenge(webAppChallenge) || mobileRedirectUri || mobileState || isReauth)) {
      return NextResponse.json({ error: 'Invalid web_app_code_challenge' }, { status: 400 });
    }
    if (webAppChallenge !== null && !(await reserveWebAppStart(loginClientAddress(request)))) {
      return NextResponse.json({ error: 'too_many_requests' }, { status: 429 });
    }

    const cookieStore = await cookies();

    // A re-auth must hit the IdP of the account being paired. The client
    // doesn't know that account's server id, so read it from the slot's
    // server cookie like pair/create does. Without it, deployments that only
    // configure OAuth per server (no global client/server) fail discovery.
    const reauthSlot =
      typeof rawSlot === 'number' && Number.isInteger(rawSlot) && rawSlot >= 0 && rawSlot < MAX_ACCOUNT_SLOTS ? rawSlot : 0;
    let serverId = typeof bodyServerId === 'string' && bodyServerId ? bodyServerId : null;
    // A host bound to a server (#2273) signs in there, whatever the request
    // names. A step-up stays with the account's own server.
    if (!isReauth) {
      await configManager.ensureLoaded();
      serverId = loginServerOfHost(request)?.id ?? serverId;
    }
    if (!serverId && isReauth) {
      // The server that issued the slot's refresh token, as its sealed stamp
      // says (lib/oauth/slot-renewal.ts). Cookies that disagree with it name
      // no server to sign in at.
      const refreshToken = cookieStore.get(refreshTokenCookieName(reauthSlot))?.value;
      const bound = refreshToken
        ? await refreshTokenServer(cookieStore, reauthSlot, refreshToken)
        : { serverId: cookieStore.get(refreshTokenServerCookieName(reauthSlot))?.value || null };
      if (!bound) {
        logger.warn('SSO start: the slot\'s server cookie disagrees with its token');
        return NextResponse.json({ error: 'not_signed_in' }, { status: 401 });
      }
      serverId = bound.serverId;
    }

    // Validate redirect_uri origin matches the request origin to prevent open redirects
    const requestOrigin = request.headers.get('origin') || request.nextUrl.origin;
    try {
      const redirectUrl = new URL(redirect_uri);
      const redirectOrigin = redirectUrl.origin;
      if (webAppChallenge && (redirect_uri.length > 2048 || redirectUrl.search || redirectUrl.hash || !WEB_APP_CALLBACK_PATH.test(redirectUrl.pathname))) {
        return NextResponse.json({ error: 'Invalid redirect_uri' }, { status: 400 });
      }
      if (redirectOrigin !== requestOrigin) {
        logger.warn('SSO start: redirect_uri origin mismatch', { redirectOrigin, requestOrigin });
        return NextResponse.json({ error: 'Invalid redirect_uri' }, { status: 400 });
      }
    } catch {
      return NextResponse.json({ error: 'Invalid redirect_uri' }, { status: 400 });
    }

    const { clientId, discoveryUrl, resource, serverId: configuredServerId, serverUrl } = getRequiredConfig(serverId);
    // The phone app never gets a server that is only an extra account, so
    // its sign-in and the step-up that pairs one aren't sent to the provider
    // (lib/auth/extra-account.ts).
    const forPhone = isReauth || (mobileRedirectUri !== null && !!mobileHandoffTarget(mobileRedirectUri));
    if (forPhone && (await phoneSignInRefused({ serverId: configuredServerId, serverUrl }))) {
      return primarySignInRequired();
    }
    // Nor is the desktop app's: the browser it opened can't know what the app
    // is signed in to.
    if (mobileRedirectUri && desktopHandoffTarget(mobileRedirectUri)
      && extraAccountOnlyServer(serverUrl, configuredJmapServers())) {
      return primarySignInRequired();
    }
    const pendingServerId = webAppChallenge ? configuredServerId : serverId;
    // Only metadata whose issuer passes the sign-in rule (signInIssuerRule):
    // /complete checks the callback's `iss` against it.
    const metadata = await discoverOAuth(discoveryUrl, { validateEndpoint: getDiscoveryValidator(discoveryUrl), issuerRule: signInIssuerRule() });

    if (!metadata?.authorization_endpoint) {
      return NextResponse.json({ error: 'OAuth discovery failed' }, { status: 502 });
    }

    // Generate PKCE + state server-side
    const codeVerifier = generateCodeVerifierServer();
    const codeChallenge = generateCodeChallengeServer(codeVerifier);
    const state = webAppChallenge ? newWebAppState() : generateStateServer();

    // Encrypt and store in httpOnly cookie. server_id is captured here so the
    // /complete handler reaches the same OAuth endpoint we used to authorize.
    // Mobile params are captured here so /complete knows to return tokens to
    // the caller (in the JSON response) instead of writing the usual server
    // cookies - and so the callback page can redirect back to the app.
    const pendingData = {
      state,
      code_verifier: codeVerifier,
      redirect_uri,
      created_at: Date.now(),
      ...(pendingServerId ? { server_id: pendingServerId } : {}),
      // Who must answer (RFC 9207): /complete refuses a code from another issuer.
      ...(typeof metadata.issuer === 'string' && metadata.issuer ? { issuer: metadata.issuer } : {}),
      ...(metadata.authorization_response_iss_parameter_supported ? { iss_required: true } : {}),
      ...(mobileRedirectUri ? { mobile_redirect_uri: mobileRedirectUri } : {}),
      ...(mobileState ? { mobile_state: mobileState } : {}),
      ...(mobileCodeChallenge ? { mobile_code_challenge: mobileCodeChallenge } : {}),
      // The re-auth completes into a grant for the phone paired to this slot.
      ...(isReauth ? { purpose: 'reauth', slot: reauthSlot } : {}),
      // "Remember me" left unticked: /complete writes cookies that end with
      // the browser session. Callers from before the choice remembered.
      ...(remember === false ? { remember: false } : {}),
    };

    if (webAppChallenge) {
      await holdWebAppSignIn(state, pendingData, webAppChallenge);
    } else {
      writeSsoPending(cookieStore, pendingData);
    }

    // Build authorize URL. OAUTH_AUTHORIZE_URL, when set, overrides only the
    // user-facing authorize endpoint (e.g. a per-brand login host). Discovery,
    // token exchange and refresh keep using the canonical discovered endpoints.
    const authorizeOverride =
      configManager.get<string>('oauthAuthorizeUrl', '') || process.env.OAUTH_AUTHORIZE_URL;
    const authUrl = new URL(authorizeOverride?.trim() || metadata.authorization_endpoint);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('client_id', clientId);
    authUrl.searchParams.set('redirect_uri', redirect_uri);
    const scopes = withProviderDataScopes(getOauthScopes(), metadata.scopes_supported, Boolean(resource));
    authUrl.searchParams.set('scope', reauthScopes(scopes, isReauth, metadata.scopes_supported));
    authUrl.searchParams.set('state', state);
    authUrl.searchParams.set('code_challenge', codeChallenge);
    authUrl.searchParams.set('code_challenge_method', 'S256');
    // RFC 8707: ask for a token for the configured API (#1461).
    if (resource) {
      authUrl.searchParams.set('resource', resource);
    }

    if (locale) {
      authUrl.searchParams.set('ui_locales', locale);
    }

    if (typeof rawLoginHint === 'string' && LOGIN_HINT.test(rawLoginHint)) {
      authUrl.searchParams.set('login_hint', rawLoginHint);
    }
    if (selectAccount === true) {
      authUrl.searchParams.set('prompt', 'select_account');
    }

    // Force a fresh credential entry for step-up re-auth. prompt=login asks
    // the IdP to re-authenticate even if it has an active session; honoring it
    // depends on the IdP supporting this OIDC param. Deliberately no max_age=0:
    // some IdPs (Authelia) re-evaluate max_age at the consent step and loop
    // back to login forever.
    // The same after a forgotten app lock PIN: the provider's session outlived it, and
    // someone at the device shouldn't walk back in through it (lib/app-lock/sign-out.ts).
    if (isReauth || freshLogin === true) {
      authUrl.searchParams.set('prompt', 'login');
    }

    return NextResponse.json({
      authorize_url: authUrl.toString(),
      state,
    });
  } catch (error) {
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    return internalServerError('SSO start error', error);
  }
}
