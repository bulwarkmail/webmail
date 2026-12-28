import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { JmapAuthVerificationError, resolveJmapIdentity } from '@/lib/auth/verify-jmap-auth';
import { cookies } from 'next/headers';
import { setStalwartAuthContext } from '@/lib/stalwart/auth-context';
import { accountSlotFromBody } from '@/lib/stalwart/credentials';
import { readSignInStamp, writeSignInStamp } from '@/lib/auth/session-age';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { configManager } from '@/lib/admin/config-manager';
import { isBasicAuthHeader, passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { isPublicHttpUrl } from '@/lib/security/url-guard';
import { recordLogin } from '@/lib/telemetry/login-tracker';
import { parseJmapServers, resolveTrustedJmapUrl } from '@/lib/admin/jmap-servers';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { insecureCookieHint, verificationFailureBody } from '@/lib/auth/verification-failure';
import { loginClientAddress } from '@/lib/auth/client-address';
import { LOGIN_BUDGET_RETRY_AFTER_SECONDS, reserveLoginAttempt } from '@/lib/auth/verify-budget';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { recordStoredCredentialStatus } from '@/lib/stalwart/stored-credential-budget';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';

function getSlot(request: NextRequest, bodySlot: unknown): number {
  const fromBody = accountSlotFromBody(bodySlot);
  if (fromBody !== null) return fromBody;

  const raw = request.nextUrl.searchParams.get('slot');
  if (raw === null) return 0;

  const slot = parseInt(raw, 10);
  return Number.isNaN(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS ? 0 : slot;
}

export async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  let upstreamUrl = '';
  let upstreamTrusted = false;
  try {
    const { serverUrl, username, authHeader, slot: bodySlot } = await request.json();

    if (!serverUrl || !username || typeof authHeader !== 'string' || !authHeader) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    // Under OAUTH_ONLY only the identity provider's tokens make a context: a
    // password or app password sent as Basic is refused (GHSA-pgpj-r2xr-985r).
    await configManager.ensureLoaded();
    if (isBasicAuthHeader(authHeader) && passwordSignInDisabled()) {
      return NextResponse.json({ error: 'Basic authentication is disabled' }, { status: 403 });
    }

    const refusedByDevice = devicePolicyServerRefusal(serverUrl);
    if (refusedByDevice) return refusedByDevice;

    // Pin the upstream URL to a configured JMAP server (single `jmapServerUrl`
    // or any entry in `jmapServers`). Falls back to the request URL only when
    // `allowCustomJmapEndpoint` is enabled, and even then it must be public.
    const configuredServerUrl =
      configManager.get<string>('jmapServerUrl', '') ||
      process.env.JMAP_SERVER_URL ||
      process.env.NEXT_PUBLIC_JMAP_SERVER_URL ||
      '';
    const allowCustomEndpoint = configManager.get<boolean>('allowCustomJmapEndpoint', false);
    const serverList = parseJmapServers(configManager.get<unknown>('jmapServers', []));
    const trustedUrl = resolveTrustedJmapUrl(serverUrl, configuredServerUrl, serverList);

    if (trustedUrl) {
      upstreamUrl = trustedUrl;
      upstreamTrusted = true;
    } else if (allowCustomEndpoint) {
      if (!(await isPublicHttpUrl(serverUrl))) {
        return NextResponse.json({ error: 'Server URL is not allowed' }, { status: 400 });
      }
      upstreamUrl = serverUrl;
      upstreamTrusted = false;
    } else {
      return NextResponse.json({ error: 'JMAP server not configured' }, { status: 500 });
    }

    const slot = getSlot(request, bodySlot);
    // Only as an extra account (#1687): a new sign-in needs a sign-in to
    // another server here, and its password check carries the login grant.
    // Renewing the slot's own sign-in to that server needs neither.
    const extraAccount = await checkExtraAccountSignIn(upstreamUrl, username, {
      withGrant: isBasicAuthHeader(authHeader),
      renewing: { slot, authHeader },
    });
    if (!extraAccount.ok) return extraAccount.response;
    // Always verify the credential upstream and bind the cookie's `username`
    // to it (GHSA-wxcm-j4jc-9fxq). The encrypted context this route writes is
    // accepted as proof of identity by routes that never contact the mail
    // server (settings sync, plugin-approval attribution), so minting it for
    // an unchecked username lets anyone without an account read and overwrite
    // any user's synced settings. Admin-configured servers are `trusted`,
    // which only relaxes the public-address requirement (they may live on a
    // private network) - never the credential check.
    // Wrong credentials tried from here count against this server's address
    // upstream, so each client gets a failure budget (lib/auth/verify-budget.ts).
    const clientIp = loginClientAddress(request, upstreamUrl);
    const refund = await reserveLoginAttempt(clientIp);
    if (!refund) {
      return NextResponse.json(
        { error: 'too_many_attempts', hint: 'Too many failed sign-in attempts. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(LOGIN_BUDGET_RETRY_AFTER_SECONDS) } },
      );
    }
    let normalizedServerUrl: string;
    let accountName: string;
    let sessionName: string;
    try {
      ({ serverUrl: normalizedServerUrl, accountName, sessionName } = await resolveJmapIdentity(upstreamUrl, authHeader, username, {
        trusted: upstreamTrusted,
        clientIp,
        extraHeaders: extraAccount.headers,
      }));
    } catch (error) {
      // Only a credential the server rejected spends the budget; an outage
      // or a mismatched claim says nothing about the password.
      if (!(error instanceof JmapAuthVerificationError && error.status === 401)) await refund();
      throw error;
    }
    await refund();
    // Just signed in: an older refusal of this credential no longer applies.
    await recordStoredCredentialStatus(authHeader, 200);

    // A token sign-in's stamp (lib/auth/session-age.ts) knows no account:
    // the token routes never see one. The first verified account names it,
    // so the maximum session length of its domain applies on renewal. The
    // rest of the stamp stays as it is, the server that issued the token
    // included (lib/oauth/slot-renewal.ts).
    const cookieStore = await cookies();
    const refreshToken = cookieStore.get(refreshTokenCookieName(slot))?.value;
    const stamp = refreshToken ? readSignInStamp(cookieStore, slot, refreshToken) : null;
    if (refreshToken && stamp && !stamp.account) {
      writeSignInStamp(cookieStore, slot, {
        signedInAt: stamp.signedInAt,
        refreshToken,
        account: accountName,
        ...(stamp.remember !== undefined ? { remember: stamp.remember } : {}),
        ...(stamp.serverId !== undefined ? { serverId: stamp.serverId } : {}),
        ...(stamp.customServer ? { customServer: stamp.customServer } : {}),
      });
    }

    await setStalwartAuthContext(slot, {
      serverUrl: normalizedServerUrl,
      username,
      authHeader,
      ...(accountName !== username ? { accountName } : {}),
      sessionName,
    });

    void recordLogin(username, normalizedServerUrl);

    const warning = insecureCookieHint(request);
    if (warning) logger.warn(`stalwart-context: ${warning}`);
    return NextResponse.json(warning ? { ok: true, warning } : { ok: true });
  } catch (error) {
    // The sign-in limit can't be counted without the shared store: refused.
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    if (error instanceof JmapAuthVerificationError) {
      return NextResponse.json(
        verificationFailureBody('stalwart-context', error, upstreamUrl, upstreamTrusted),
        { status: error.status },
      );
    }

    logger.error('Failed to store Stalwart auth context', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}