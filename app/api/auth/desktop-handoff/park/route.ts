import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { configManager } from '@/lib/admin/config-manager';
import { getPasswordLoginScope } from '@/lib/oauth/tokens';
import { loginClientAddress } from '@/lib/auth/client-address';
import { resolveDesktopHandoffServer } from '@/lib/auth/desktop-handoff-server';
import { isMobileCodeChallenge } from '@/lib/auth/mobile-handoff';
import { boundedString, reserveDesktopHandoffPark, stashHandoff } from '@/lib/auth/handoff-store';
import { stalwartPasswordLogin } from '@/lib/auth/stalwart-password-login';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { reserveLoginAttempt, type BudgetAttempt } from '@/lib/auth/verify-budget';
import { tooManyAttempts } from '@/lib/auth/too-many-attempts';
import { JmapAuthVerificationError, verifyJmapAuth } from '@/lib/auth/verify-jmap-auth';
import { DEFAULT_CLIENT_ID, getClientSecret } from '@/lib/oauth/token-exchange';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';
import { jsonError } from '@/lib/api/responses';

// The desktop app's "Sign in with your browser", on the browser's side, after the user
// said yes. /check tested the password; until now it has only been in the page. It goes
// no further than it has to: Stalwart's login turns it into tokens, and those are what's
// parked. A password is parked only for a server with no such login, for 60 seconds, for
// whoever holds the verifier. Nothing here writes a cookie, so this browser gets no session.
//
// A two-factor code works once, so it's only spent here, after the yes. Tokens minted here
// are never dropped for budget reasons: the budget is reserved first, and a success gives
// it back, so an office behind one address can sign in as often as it likes.

export const POST = noStore(async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  let parkAttempt: BudgetAttempt | null = null;
  let loginAttempt: BudgetAttempt | null = null;
  try {
    const body = await readJsonBody(request);
    const challenge = body?.code_challenge;
    const state = typeof body?.state === 'string' ? body.state : '';
    const totp = typeof body?.totp === 'string' && body.totp ? body.totp : undefined;
    if (
      !isMobileCodeChallenge(challenge)
      || !state
      || state.length > 512
      || !boundedString(body?.server_url, 2048)
      || !boundedString(body?.username, 512)
      || !boundedString(body?.password, 4096)
      || (totp !== undefined && totp.length > 16)
    ) {
      return jsonError('invalid_request', 400);
    }

    const server = await resolveDesktopHandoffServer(body.server_url, body.server_id);
    if ('refusal' in server) return jsonError(server.refusal.error, server.refusal.status);
    const { entry, resolved, upstream, trusted, custom } = server;

    const clientIp = loginClientAddress(request, upstream);
    // Before anything goes upstream, so a code is never spent on a sign-in that can't finish.
    parkAttempt = await reserveDesktopHandoffPark(clientIp);
    if (!parkAttempt) return tooManyAttempts();
    loginAttempt = await reserveLoginAttempt(clientIp);
    if (!loginAttempt) {
      await parkAttempt.fail();
      return tooManyAttempts();
    }

    const configuredClientId =
      entry?.oauth?.clientId || configManager.get<string>('oauthClientId', '') || process.env.OAUTH_CLIENT_ID;
    const clientSecret = getClientSecret(entry?.id);
    const redirectUri = typeof body?.redirect_uri === 'string' && /^https?:\/\//.test(body.redirect_uri) ? body.redirect_uri : upstream;
    const login = await stalwartPasswordLogin({
      serverUrl: upstream,
      username: body.username,
      password: body.password,
      totp,
      clientId: configuredClientId || DEFAULT_CLIENT_ID,
      clientSecret,
      redirectUri,
      trusted,
      clientIp,
      registerUnknownClient: !configuredClientId,
      registerOnRedirectMismatch: !configuredClientId && (custom || hasSessionSecret()),
      scope: configuredClientId ? getPasswordLoginScope() : undefined,
    });

    let parked: Parameters<typeof stashHandoff>[0];
    if (login.ok) {
      parked = {
        flow: 'desktop-tokens',
        server_url: resolved,
        server_id: entry?.id ?? null,
        custom,
        password_login: true,
        client_id: login.clientId,
        ...(login.registered ? { client_registered: true } : {}),
        username: body.username,
        access_token: login.tokens.access_token,
        refresh_token: login.tokens.refresh_token,
        expires_in: login.tokens.expires_in ?? 3600,
        signed_in_at: Date.now(),
      };
      await loginAttempt.refund();
    } else if (login.error === 'invalid_credentials') {
      await loginAttempt.fail();
      await parkAttempt.fail();
      return jsonError('invalid_credentials', 401);
    } else if (login.error === 'totp_required') {
      await loginAttempt.refund();
      await parkAttempt.fail();
      return jsonError('totp_required', 401);
    } else if (login.error === 'server_too_old') {
      await loginAttempt.refund();
      await parkAttempt.fail();
      return jsonError('server_too_old', 409);
    } else if (login.status === 429) {
      await loginAttempt.refund();
      await parkAttempt.fail();
      return tooManyAttempts(login.retryAfter ?? null);
    } else if (totp) {
      await loginAttempt.refund();
      await parkAttempt.fail();
      return jsonError('login_failed', 502);
    } else {
      // The last resort: a server with no token login, or one that won't give this client any.
      try {
        await verifyJmapAuth(upstream, `Basic ${Buffer.from(`${body.username}:${body.password}`).toString('base64')}`, { trusted, clientIp });
        await loginAttempt.refund();
      } catch (error) {
        const status = error instanceof JmapAuthVerificationError ? error.upstreamStatus : undefined;
        if (status === 401) {
          await loginAttempt.fail();
          await parkAttempt.fail();
          return jsonError('invalid_credentials', 401);
        }
        await loginAttempt.refund();
        await parkAttempt.fail();
        if (status === 429) return tooManyAttempts((error as JmapAuthVerificationError).retryAfter ?? null);
        return status === 402 ? jsonError('totp_required', 401) : jsonError('login_failed', 502);
      }
      parked = { flow: 'desktop-password', server_url: resolved, server_id: entry?.id ?? null, custom, username: body.username, password: body.password };
    }

    const code = await stashHandoff(parked, { challenge, state });
    await parkAttempt.refund();
    logger.info('Desktop hand-off parked', { flow: parked.flow });
    return NextResponse.json({ code });
  } catch (error) {
    // A park that did not finish still counts against both budgets.
    await parkAttempt?.fail();
    await loginAttempt?.fail();
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    logger.error('Desktop hand-off park error', { error: loggableError(error) });
    return jsonError('Internal server error', 500);
  }
});
