import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { loginClientAddress } from '@/lib/auth/client-address';
import { desktopHandoffEnabled } from '@/lib/auth/desktop-handoff-server';
import { revokeParkedTokens, typedServerClient } from '@/lib/auth/desktop-handoff-revoke';
import { configManager } from '@/lib/admin/config-manager';
import { isHandoffCode, isHandoffCodeVerifier, redeemHandoff, reserveHandoffRedeem } from '@/lib/auth/handoff-store';
import { writeSignInStamp } from '@/lib/auth/session-age';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import type { BudgetAttempt } from '@/lib/auth/verify-budget';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { jmapServerAllowed } from '@/lib/desktop/policy-schema';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { storeIdToken } from '@/lib/oauth/end-session';
import { clearEarlierSignIn } from '@/lib/oauth/provider-sign-in-cookies';
import { makeRoomForTokens } from '@/lib/stalwart/auth-context';
import { refreshTokenCookieName, refreshTokenServerCookieName } from '@/lib/oauth/tokens';
import { writeCustomUpstream } from '@/lib/oauth/custom-upstream';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { readJsonBody } from '@/lib/api/json-body';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { noStore } from '@/lib/api/no-store';
import { jsonError } from '@/lib/api/responses';

// The desktop app's side of "Sign in with your browser", on an instance. The app's own
// page posts the code its loopback listener received, with the PKCE verifier behind the
// challenge it opened the browser with. Same origin as the page, so an instance's cookies
// set here work under SameSite=Strict. Every attempt spends the code.
//
// The device's rules are the page's to send: only it knows the OS policy, and the browser
// the user signed in with knows nothing of it. That's its list of servers, and whether it
// may use a server of the user's own. A refused server gets nothing written, and a token
// minted for it is revoked.

export const POST = noStore(async function POST(request: NextRequest) {
  if (IS_DESKTOP_BUILD) return jsonError('Not found', 404);
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  await configManager.ensureLoaded();
  if (!desktopHandoffEnabled()) return jsonError('disabled', 403);
  let attempt: BudgetAttempt | null = null;
  try {
    attempt = await reserveHandoffRedeem(loginClientAddress(request));
    if (!attempt) return jsonError('too_many_requests', 429);

    const body = await readJsonBody(request);
    const code = body?.code;
    const verifier = body?.code_verifier;
    if (!isHandoffCode(code)) {
      await attempt.fail();
      return jsonError('invalid_request', 400);
    }
    if (!isHandoffCodeVerifier(verifier)) {
      await redeemHandoff(code, '');
      await attempt.fail();
      return jsonError('invalid_verifier', 400);
    }
    const slot = typeof body?.slot === 'number' && Number.isInteger(body.slot) && body.slot >= 0 && body.slot < MAX_ACCOUNT_SLOTS ? body.slot : 0;
    const remember = body?.remember !== false;
    const allowedServers = Array.isArray(body?.allowed_servers) ? (body.allowed_servers as string[]) : null;

    const result = await redeemHandoff(code, verifier);
    if (!result.ok) {
      logger.warn('Desktop hand-off redeem refused', { reason: result.reason });
      await attempt.fail();
      return jsonError(result.reason === 'verifier_mismatch' ? 'invalid_verifier' : `${result.reason}_code`, 400);
    }
    const parked = result.bundle;
    // A code the mobile path parked isn't one of ours.
    if (parked.flow !== 'desktop-password' && parked.flow !== 'desktop-tokens') {
      await attempt.fail();
      return jsonError('invalid_code', 400);
    }
    if (!jmapServerAllowed(allowedServers, parked.server_url) || (parked.custom && body?.custom_servers_allowed !== true)) {
      await revokeParkedTokens(parked);
      await attempt.fail();
      return jsonError('blocked_by_policy', 403, { code: 'blocked_by_policy' });
    }

    // A server that is only an extra account needs a sign-in to another server
    // in the app (#1687), for a password as for tokens.
    const extraAccount = await checkExtraAccountSignIn(request, parked.server_url, '');
    if (!extraAccount.ok) {
      await revokeParkedTokens(parked);
      await attempt.fail();
      return extraAccount.response;
    }

    await attempt.refund();
    logger.info('Desktop hand-off redeemed', { flow: parked.flow });

    if (parked.flow === 'desktop-password') {
      // Down the app's normal login path, from the page, like a typed password.
      return NextResponse.json({ flow: 'password', server_url: parked.server_url, username: parked.username, password: parked.password });
    }

    const cookieStore = await cookies();
    const aside = clearEarlierSignIn(cookieStore, slot, request.nextUrl.basePath);
    // A typed server's token is only kept where it can be sealed to that
    // server: without a session secret its renewal would go to the configured one.
    const refreshToken = parked.custom && !hasSessionSecret() ? undefined : parked.refresh_token;
    if (refreshToken) {
      const options = getSignInCookieOptions(remember);
      cookieStore.set(refreshTokenCookieName(slot), refreshToken, options);
      // A server the user typed is in no configured list: the refresh is told
      // where the token belongs and which client it was issued to, as the
      // park route signed in (lib/oauth/custom-upstream.ts).
      const upstream = parked.custom
        ? (parked.client_id
          ? { serverUrl: parked.server_url.replace(/\/+$/, ''), clientId: parked.client_id }
          : await typedServerClient(parked.server_url))
        : null;
      if (upstream) writeCustomUpstream(cookieStore, slot, upstream, remember);
      // The token is renewed and revoked only at the server that issued it.
      writeSignInStamp(cookieStore, slot, {
        signedInAt: parked.signed_in_at,
        refreshToken,
        serverId: parked.server_id,
        ...(parked.password_login ? { passwordLogin: true } : {}),
        ...(upstream ? { customServer: upstream.serverUrl } : {}),
        ...(!upstream && parked.client_id ? { clientId: parked.client_id } : {}),
        ...(!upstream && parked.client_registered ? { clientRegistered: true } : {}),
      }, options);
    }
    const serverCookie = refreshTokenServerCookieName(slot);
    if (parked.server_id) cookieStore.set(serverCookie, parked.server_id, getCookieOptions());
    else deleteCookie(cookieStore, serverCookie);
    storeIdToken(cookieStore, slot, parked.id_token, request.nextUrl.basePath, [parked.refresh_token, parked.server_id, aside], remember);
    makeRoomForTokens(cookieStore, slot, [parked.refresh_token, parked.server_id, aside]);

    return NextResponse.json({
      flow: 'tokens',
      server_url: parked.server_url,
      ...(parked.password_login && parked.username ? { password_login: true, username: parked.username } : {}),
      access_token: parked.access_token,
      expires_in: parked.expires_in,
      signed_in_at: parked.signed_in_at,
      remember,
    });
  } catch (error) {
    if (isStoreUnavailable(error)) {
      if (attempt) await attempt.refund();
      return storeUnavailableResponse();
    }
    if (attempt) await attempt.fail();
    logger.error('Desktop hand-off redeem error', { error: loggableError(error) });
    return jsonError('Internal server error', 500);
  }
});
