import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { JmapAuthVerificationError, verifyJmapAuth } from '@/lib/auth/verify-jmap-auth';
import { configManager } from '@/lib/admin/config-manager';
import { passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { pinUpstreamJmapUrl } from '@/lib/stalwart/upstream';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { loginClientAddress } from '@/lib/auth/client-address';
import { reserveVerifyProbe, type BudgetAttempt } from '@/lib/auth/verify-budget';
import { isStoreUnavailable } from '@/lib/auth/store-unavailable';
import { tooManyAttempts } from '@/lib/auth/too-many-attempts';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { readJsonBody } from '@/lib/api/json-body';

/**
 * Server-side credential pre-check for the login form (#969): a password
 * (Basic auth), or the access token of a token login (Bearer auth).
 *
 * When the browser itself probes the JMAP session URL with wrong credentials,
 * the server answers 401 + `WWW-Authenticate: Basic`, and on a same-origin
 * deployment (JMAP reverse-proxied under the webmail's own host) the browser
 * pops its native "This site requires authentication" dialog before the
 * login form can show its own error. Probing from here first means a wrong
 * password never reaches the browser as a 401 with a Basic challenge: the
 * answer comes back as JSON from our own origin.
 *
 * The result is only *authoritative* for a definitive upstream 401. Anything
 * else - the JMAP server unreachable from this container, a timeout, 5xx, a
 * TOTP challenge (402), an unconfigured or disallowed URL - is reported as
 * `inconclusive` so the browser-side connect keeps handling it exactly as
 * before. Some deployments can't resolve the JMAP host from inside the
 * container at all; those must keep logging in.
 *
 * An upstream 429 is passed on with its Retry-After. The browser's own probe
 * would be one more try, and may not read the header from another origin.
 */
export type VerifyResult = 'ok' | 'unauthorized' | 'inconclusive';

function respond(result: VerifyResult) {
  return NextResponse.json({ result }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: NextRequest) {
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const body = await readJsonBody(request);
    const serverUrl = body?.serverUrl;
    const username = body?.username;
    const password = body?.password;
    const token = body?.token;
    const hasPassword = typeof username === 'string' && typeof password === 'string' && !!username && !!password;
    const hasToken = typeof token === 'string' && !!token;
    if (typeof serverUrl !== 'string' || !serverUrl || hasPassword === hasToken) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    await configManager.ensureLoaded();
    if (passwordSignInDisabled()) {
      return respond('inconclusive');
    }

    const refusedByDevice = devicePolicyServerRefusal(serverUrl);
    if (refusedByDevice) return refusedByDevice;

    // Same upstream pinning as /api/auth/session: an unauthenticated caller
    // must not be able to point this route at arbitrary internal hosts.
    const pinned = await pinUpstreamJmapUrl(serverUrl);
    if ('refused' in pinned) return respond('inconclusive');
    const { url: upstreamUrl, trusted: upstreamTrusted } = pinned;

    // A server that is only an extra account needs a sign-in elsewhere in
    // this browser; its first credential check carries the login grant (#1687).
    const extraAccount = await checkExtraAccountSignIn(request, upstreamUrl, hasPassword ? username : '', { withGrant: hasPassword });
    if (!extraAccount.ok) return extraAccount.response;

    // Wrong passwords tried from here count against this server's address
    // upstream; over budget the browser probes the JMAP server itself.
    const clientIp = loginClientAddress(request, upstreamUrl);
    let attempt: BudgetAttempt | null;
    try {
      attempt = await reserveVerifyProbe(clientIp);
    } catch (error) {
      // The shared store is down: the budget can't be counted, so nothing
      // is sent upstream and the browser probes for itself.
      if (isStoreUnavailable(error)) return respond('inconclusive');
      throw error;
    }
    if (!attempt) return respond('inconclusive');

    const authHeader = hasToken
      ? `Bearer ${token}`
      : 'Basic ' + Buffer.from(username + ':' + password).toString('base64');
    try {
      await verifyJmapAuth(upstreamUrl, authHeader, { trusted: upstreamTrusted, clientIp, extraHeaders: extraAccount.headers });
      await attempt.refund();
      return respond('ok');
    } catch (error) {
      if (error instanceof JmapAuthVerificationError && error.upstreamStatus === 401) {
        await attempt.fail();
        return respond('unauthorized');
      }
      await attempt.refund();
      if (error instanceof JmapAuthVerificationError && error.upstreamStatus === 429) {
        return tooManyAttempts(error.retryAfter ?? null);
      }
      logger.debug('Login pre-check inconclusive', {
        error: loggableError(error),
      });
      return respond('inconclusive');
    }
  } catch (error) {
    logger.error('Login pre-check error', { error: loggableError(error) });
    return respond('inconclusive');
  }
}
