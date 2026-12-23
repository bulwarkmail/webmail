import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import {
  exchangeCodeForTokens,
  getRequiredConfig,
  getTokenEndpoint,
  hasClientSecret,
} from '@/lib/oauth/token-exchange';
import { buildRedeemBundle } from '@/lib/auth/pair-bundle';
import { isHandoffCodeChallenge, stashHandoff } from '@/lib/auth/handoff-store';
import { desktopHandoffTarget } from '@/lib/auth/mobile-handoff';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { writeProviderSignInCookies } from '@/lib/oauth/provider-sign-in-cookies';
import { dropWebAppSignIn, isWebAppState, parkWebAppSignIn, takeWebAppSignIn } from '@/lib/auth/web-app-handoff';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { callbackIssuerAccepted } from '@/lib/oauth/discovery';
import { loggableError } from '@/lib/oauth/answer-summary';
import { serverSideJmapUrl } from '@/lib/stalwart/internal-url';
import { SSO_PENDING_COOKIE, readSsoPending, ssoPendingExpired } from '@/lib/auth/sso-pending';
import { readJsonBody } from '@/lib/api/json-body';
import { invalidJsonBody } from '@/lib/api/responses';
import { checkExtraAccountSignIn, phoneSignInRefused, primarySignInRequired } from '@/lib/auth/extra-account';
import { noStore } from '@/lib/api/no-store';


/**
 * The webmail's public base (origin + mount path) from the callback URL the
 * flow started with (`<base>/<locale>/auth/callback`, same-origin checked at
 * /sso/start): where a phone renews through the token proxy.
 */
function webmailBaseFromCallback(redirectUri: string): string | null {
  try {
    const url = new URL(redirectUri);
    return `${url.origin}${url.pathname.replace(/\/[^/]+\/auth\/callback\/?$/, '').replace(/\/+$/, '')}`;
  } catch {
    return null;
  }
}

/**
 * Who just signed in, for the question the desktop app's hand-off asks: the id token says, as
 * it came straight from the provider, and otherwise the mail server's session does.
 */
async function accountName(serverUrl: string, accessToken: string, idToken: string | undefined): Promise<string> {
  try {
    const claims = JSON.parse(Buffer.from((idToken ?? '').split('.')[1] ?? '', 'base64url').toString('utf8')) as Record<string, unknown>;
    for (const claim of ['email', 'preferred_username', 'name']) {
      if (typeof claims[claim] === 'string' && claims[claim]) return claims[claim] as string;
    }
  } catch {
    // Not a JWT, or none: the server can say.
  }
  try {
    const session = await fetch(serverSideJmapUrl(`${serverUrl.replace(/\/+$/, '')}/.well-known/jmap`), {
      headers: { Authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      signal: AbortSignal.timeout(5000),
    });
    const body = (await session.json()) as { username?: unknown };
    return typeof body.username === 'string' ? body.username : '';
  } catch {
    return '';
  }
}

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  const cookieStore = await cookies();
  let webAppFlow = false;
  let webApp: { state: string; pending: Record<string, unknown>; challenge: string; deadline: number } | null = null;
  const forgetPending = async () => {
    if (!webAppFlow) {
      cookieStore.delete(SSO_PENDING_COOKIE);
      return;
    }
    if (webApp) await dropWebAppSignIn(webApp.state).catch(() => undefined);
  };

  try {
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { code, state, slot: bodySlot, iss } = json;
    webAppFlow = isWebAppState(state);

    if (!code || !state) {
      return NextResponse.json({ error: 'Missing code or state' }, { status: 400 });
    }

    // Per-account refresh-token cookie slot. Without this the route hardcoded
    // slot 0, so the "+ Add Account" flow overwrote the first account's
    // refresh-token cookie. Default to 0 for back-compat with any caller that
    // omits slot. Mirrors the validation in /api/auth/token POST: slots run
    // up to MAX_ACCOUNT_SLOTS, so a sixth account must not land on slot 0.
    const slot = typeof bodySlot === 'number' && Number.isInteger(bodySlot)
      && bodySlot >= 0 && bodySlot < MAX_ACCOUNT_SLOTS ? bodySlot : 0;

    let pending: Record<string, unknown> | null;
    if (isWebAppState(state)) {
      const taken = await takeWebAppSignIn(state);
      webApp = taken ? { state, ...taken } : null;
      if (!webApp) {
        logger.warn('SSO complete: no pending web app sign-in found');
        return NextResponse.json({ error: 'No pending SSO session. Please start the login flow again.' }, { status: 400 });
      }
      pending = webApp.pending;
    } else {
      // Read and decrypt the pending SSO cookie
      const read = readSsoPending(cookieStore);
      if (read === undefined) {
        logger.warn('SSO complete: no pending cookie found');
        return NextResponse.json({ error: 'No pending SSO session. Please start the login flow again.' }, { status: 400 });
      }

      pending = read;
      if (!pending) {
        cookieStore.delete(SSO_PENDING_COOKIE);
        return NextResponse.json({ error: 'Invalid SSO session' }, { status: 400 });
      }
    }

    // Validate state
    if (pending.state !== state) {
      logger.warn('SSO complete: state mismatch');
      await forgetPending();
      return NextResponse.json({ error: 'State mismatch' }, { status: 400 });
    }

    // Validate TTL
    if (ssoPendingExpired(pending)) {
      logger.warn('SSO complete: pending session expired');
      await forgetPending();
      return NextResponse.json({ error: 'SSO session expired. Please try again.' }, { status: 400 });
    }

    // A step-up for device pairing completes at /api/auth/reauth/sso/complete
    // only; here it would sign this browser in as whoever answered the prompt.
    if (pending.purpose === 'reauth') {
      logger.warn('SSO complete: refused a pairing re-auth session');
      await forgetPending();
      return NextResponse.json({ error: 'Not a login session' }, { status: 400 });
    }

    const codeVerifier = pending.code_verifier as string;
    const redirectUri = pending.redirect_uri as string;
    const pendingServerId = typeof pending.server_id === 'string' ? pending.server_id : null;
    const mobileRedirectUri =
      typeof pending.mobile_redirect_uri === 'string' ? pending.mobile_redirect_uri : null;
    const mobileState = typeof pending.mobile_state === 'string' ? pending.mobile_state : null;
    const isMobileFlow = Boolean(mobileRedirectUri);
    const mobileCodeChallenge = isHandoffCodeChallenge(pending.mobile_code_challenge)
      ? pending.mobile_code_challenge
      : null;
    const remember = pending.remember !== false;

    if (!codeVerifier || !redirectUri) {
      await forgetPending();
      return NextResponse.json({ error: 'Invalid SSO session data' }, { status: 400 });
    }

    // RFC 9207: a code answered by another issuer than the one this sign-in
    // was sent to is refused before the code or the verifier goes anywhere.
    // The callback page passes `iss` on; a missing one is refused when the
    // provider says it always sends it. /start records the issuer of metadata
    // that passes the sign-in rule (signInIssuerRule), and the code goes only
    // to such metadata's token endpoint.
    if (!callbackIssuerAccepted(iss, pending.issuer, pending.iss_required === true)) {
      logger.warn('SSO complete: the answer came from another issuer than the one asked');
      await forgetPending();
      return NextResponse.json({ error: 'Issuer mismatch' }, { status: 400 });
    }

    // A sign-in of this browser to a server that is only an extra account
    // needs a sign-in to another server here (#1687). The hand-offs sign in
    // another client: the web app's and the desktop app's redeem check
    // their own cookies, and the phone never gets such a server.
    if (!webApp && !isMobileFlow) {
      const extraAccount = await checkExtraAccountSignIn(request, getRequiredConfig(pendingServerId).serverUrl, '');
      if (!extraAccount.ok) {
        await forgetPending();
        return extraAccount.response;
      }
    }
    if (isMobileFlow && !desktopHandoffTarget(mobileRedirectUri)
      && (await phoneSignInRefused({ serverId: pendingServerId, serverUrl: getRequiredConfig(pendingServerId).serverUrl }))) {
      await forgetPending();
      return primarySignInRequired();
    }

    // Exchange code for tokens
    const tokens = await exchangeCodeForTokens(code, codeVerifier, redirectUri, pendingServerId);
    const signedInAt = Date.now();

    // For the mobile handoff flow the tokens are handed back to the app
    // verbatim - we deliberately don't write any cookies on the webmail
    // origin (the mobile browser tab disposes of the session after the
    // redirect anyway, but the cookie would still get committed to the
    // user's main webmail session if they happened to be logged in there).
    if (webApp) {
      const { serverUrl } = getRequiredConfig(pendingServerId);
      const webAppCode = await parkWebAppSignIn(state, webApp.challenge, {
        server_url: serverUrl,
        server_id: pendingServerId,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token,
        id_token: tokens.id_token,
        expires_in: tokens.expires_in ?? 3600,
        signed_in_at: signedInAt,
        remember,
      }, webApp.deadline);
      logger.info('Web app hand-off parked');
      return NextResponse.json({ web_app_code: webAppCode }, { headers: { 'Cache-Control': 'no-store' } });
    }

    if (!isMobileFlow) {
      writeProviderSignInCookies(cookieStore, slot, {
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        idToken: tokens.id_token,
        serverId: pendingServerId,
        signedInAt,
        remember,
      }, request.nextUrl.basePath);
    }

    // Delete pending cookie
    cookieStore.delete(SSO_PENDING_COOKIE);

    if (isMobileFlow) {
      // The mobile client needs the bits it can't re-derive: the refresh
      // token, the token endpoint it should hit to refresh later, and the
      // client_id the IdP expects on that refresh call. The server URL is
      // returned so the app knows which JMAP host to connect to. A phone
      // cannot renew with a confidential client's secret, and current app
      // builds refuse a provider on another host, so those renew through
      // this webmail - the same bundle a paired phone gets.
      const { clientId, serverUrl } = getRequiredConfig(pendingServerId);
      if (mobileRedirectUri && desktopHandoffTarget(mobileRedirectUri)) {
        // The desktop app on this instance: its redeem writes its own cookies, the way
        // the code below would have for this browser. sso/start made sure of a challenge.
        if (!mobileCodeChallenge) throw new Error('desktop hand-off without a challenge');
        const handoffCode = await stashHandoff({
          flow: 'desktop-tokens',
          server_url: serverUrl,
          server_id: pendingServerId,
          custom: false,
          access_token: tokens.access_token,
          refresh_token: tokens.refresh_token,
          id_token: tokens.id_token,
          expires_in: tokens.expires_in ?? 3600,
          signed_in_at: signedInAt,
        }, { challenge: mobileCodeChallenge, state: mobileState ?? '', awaitConfirm: true });
        logger.info('Desktop hand-off parked', { flow: 'desktop-tokens' });
        return NextResponse.json({
          mobile_handoff_code: handoffCode,
          server_url: serverUrl,
          account: await accountName(serverUrl, tokens.access_token, tokens.id_token),
          mobile_redirect_uri: mobileRedirectUri,
          mobile_state: mobileState,
        });
      }
      const bundle = buildRedeemBundle({
        flow: 'oauth',
        serverUrl,
        serverId: pendingServerId,
        accessToken: tokens.access_token,
        refreshToken: tokens.refresh_token,
        expiresIn: tokens.expires_in,
        issuedAt: Date.now(),
        tokenEndpoint: await getTokenEndpoint(pendingServerId),
        clientId,
        confidential: hasClientSecret(pendingServerId),
        trusted: true,
      }, webmailBaseFromCallback(redirectUri));
      if (bundle.flow !== 'oauth') throw new Error('unexpected bundle');
      if (mobileCodeChallenge) {
        // The app sent a PKCE challenge: park the tokens and give the browser
        // only a one-time code for the link (lib/auth/handoff-store.ts). The
        // tokens never reach the page. The code starts working when the user
        // confirms the hand-off (/api/auth/handoff/confirm).
        const handoffCode = await stashHandoff(bundle, {
          challenge: mobileCodeChallenge,
          state: mobileState ?? '',
          awaitConfirm: true,
        });
        logger.info('Mobile hand-off parked', { flow: 'oauth' });
        return NextResponse.json({
          mobile_handoff_code: handoffCode,
          server_url: bundle.server_url,
          mobile_redirect_uri: mobileRedirectUri,
          mobile_state: mobileState,
        });
      }
      return NextResponse.json({
        access_token: bundle.access_token,
        expires_in: bundle.expires_in,
        refresh_token: bundle.refresh_token,
        token_endpoint: bundle.token_endpoint,
        client_id: bundle.client_id,
        server_url: bundle.server_url,
        mobile_redirect_uri: mobileRedirectUri,
        mobile_state: mobileState,
      });
    }

    return NextResponse.json({
      access_token: tokens.access_token,
      expires_in: tokens.expires_in,
      signed_in_at: signedInAt,
      remember,
      // The server these tokens are for, which needn't be the global one (#2273).
      server_url: getRequiredConfig(pendingServerId).serverUrl,
    });
  } catch (error) {
    // Clean up pending cookie on any error
    await forgetPending();
    // The mobile hand-off can't be parked without the shared store.
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    logger.error('SSO complete error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Token exchange failed' }, { status: 401 });
  }
});
