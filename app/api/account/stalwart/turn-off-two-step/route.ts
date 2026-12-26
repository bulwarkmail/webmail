import { NextRequest, NextResponse } from 'next/server';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { logger } from '@/lib/logger';
import { configManager } from '@/lib/admin/config-manager';
import { resolveTrustedJmapUrl } from '@/lib/admin/jmap-servers';
import { configuredJmapServerUrl, configuredJmapServers } from '@/lib/stalwart/upstream';
import { getStalwartCredentials } from '@/lib/stalwart/credentials';
import { postJmapToServer } from '@/lib/stalwart/server-jmap';
import type { JmapInvocation } from '@/lib/stalwart/jmap-api';
import { stalwartSecurityLogin } from '@/lib/auth/stalwart-password-login';
import { passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { loginClientAddress } from '@/lib/auth/client-address';
import { LOGIN_BUDGET_RETRY_AFTER_SECONDS, reserveLoginAttempt } from '@/lib/auth/verify-budget';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { OAUTH_ANSWER_MAX_BYTES, readJsonCapped } from '@/lib/security/capped-body';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { internalServerError, invalidJsonBody, jsonError, notAuthenticated } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

/** Whether the account the page means is the one signed in to the slot: another tab may have given the slot away. */
function isSlotAccount(
  creds: { serverUrl: string; username: string; accountName: string },
  serverUrl: string,
  username: string,
): boolean {
  const server = resolveTrustedJmapUrl(serverUrl, configuredJmapServerUrl(), configuredJmapServers()) ?? serverUrl;
  const name = username.toLowerCase();
  return withoutTrailingSlashes(server) === withoutTrailingSlashes(creds.serverUrl)
    && (name === creds.username.toLowerCase() || name === creds.accountName.toLowerCase());
}

/**
 * POST /api/account/stalwart/turn-off-two-step
 *
 * Turns two-step sign-in off for the account of the cookie slot, with the
 * password and code the user just typed. The session can't do it itself: once
 * two-step sign-in is on, Stalwart refuses a password session (402), and the
 * tokens of a sign-in with a code have no right to the account settings.
 * Stalwart takes a code only at its login endpoint, so this signs in there
 * once, makes the change and revokes that sign-in. Nothing of it is stored,
 * and it goes to the slot's own mail server only.
 */
export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate, as for the JMAP passthrough beside this route.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  try {
    await configManager.ensureLoaded();
    if (!configManager.get<boolean>('stalwartFeaturesEnabled', true)
      || !configManager.get<boolean>('stalwartJmapPassthroughEnabled', true)) {
      return jsonError('Not found', 404);
    }
    if (passwordSignInDisabled()) return jsonError('password_login_disabled', 403);

    const creds = await getStalwartCredentials(request);
    if (!creds) return notAuthenticated();

    const body = await readJsonBody(request);
    if (!body || typeof body !== 'object') return invalidJsonBody();
    const accountId = text(body.accountId);
    const password = text(body.password);
    const code = text(body.code).trim();
    if (!accountId || !password || !code) return jsonError('Missing required parameters', 400);
    if (!isSlotAccount(creds, text(body.serverUrl), text(body.username))) return jsonError('slot_of_other_account', 409);

    const extraAccount = await checkExtraAccountSignIn(request, creds.serverUrl, creds.accountName, { withGrant: true });
    if (!extraAccount.ok) return extraAccount.response;

    // Wrong passwords count against this server's address upstream, as at the sign-in.
    const clientIp = loginClientAddress(request, creds.serverUrl);
    const attempt = await reserveLoginAttempt(clientIp);
    if (!attempt) {
      return NextResponse.json(
        { error: 'too_many_attempts' },
        { status: 429, headers: { 'Retry-After': String(LOGIN_BUDGET_RETRY_AFTER_SECONDS) } },
      );
    }
    const login = await stalwartSecurityLogin({
      serverUrl: creds.serverUrl,
      username: creds.accountName,
      password,
      totp: code,
      trusted: creds.trusted,
      clientIp,
      extraHeaders: extraAccount.headers,
    });
    if (!login.ok && login.error === 'invalid_credentials') await attempt.fail();
    else await attempt.refund();
    if (!login.ok) {
      return login.error === 'invalid_credentials' ? jsonError('invalid_credentials', 401) : jsonError('login_failed', 502);
    }

    try {
      const response = await postJmapToServer(creds.serverUrl, `Bearer ${login.accessToken}`, JSON.stringify({
        using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'],
        methodCalls: [['x:AccountPassword/set', {
          accountId,
          update: { singleton: { currentSecret: password, otpAuth: { otpUrl: null, otpCode: code } } },
        }, '0']],
      }), { trusted: creds.trusted, clientIp });
      const answer = response.ok
        ? await readJsonCapped<{ methodResponses?: JmapInvocation[] }>(response, OAUTH_ANSWER_MAX_BYTES)
        : null;
      const [method, result] = answer?.methodResponses?.[0] ?? [];
      const updated = method === 'x:AccountPassword/set' && (result?.updated as Record<string, unknown> | null | undefined);
      if (!updated || !('singleton' in updated)) {
        // The status only: an answer can repeat what was sent.
        logger.warn('Two-step sign-in was not turned off', { status: response.status });
        return jsonError('not_changed', 502);
      }
    } finally {
      await login.revoke();
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    return internalServerError('Turning two-step sign-in off failed', error);
  }
});
