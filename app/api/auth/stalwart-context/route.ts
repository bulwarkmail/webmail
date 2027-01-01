import { NextRequest, NextResponse } from 'next/server';
import { logger } from '@/lib/logger';
import { JmapAuthVerificationError, resolveJmapIdentity } from '@/lib/auth/verify-jmap-auth';
import { cookies } from 'next/headers';
import { setStalwartAuthContext } from '@/lib/stalwart/auth-context';
import { accountSlotFromBody } from '@/lib/stalwart/credentials';
import { readSignInStamp, writeSignInStamp } from '@/lib/auth/session-age';
import { clearEarlierTokens, dropEarlierSession } from '@/lib/oauth/provider-sign-in-cookies';
import { isTokenServer, refreshTokenServer } from '@/lib/oauth/slot-renewal';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { configManager } from '@/lib/admin/config-manager';
import { isBasicAuthHeader, passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { recordLogin } from '@/lib/telemetry/login-tracker';
import { pinUpstreamJmapUrl, upstreamRefusalResponse } from '@/lib/stalwart/upstream';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { insecureCookieHint, verificationFailureBody } from '@/lib/auth/verification-failure';
import { loginClientAddress } from '@/lib/auth/client-address';
import { LOGIN_BUDGET_RETRY_AFTER_SECONDS, reserveLoginAttempt } from '@/lib/auth/verify-budget';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { noteCredentialWorked } from '@/lib/stalwart/credential-liveness';
import { recordStoredCredentialStatus } from '@/lib/stalwart/stored-credential-budget';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { noStore } from '@/lib/api/no-store';

/** Shown where the server-side features would be (lib/server-auth-status.ts). */
const CONTEXT_NOT_KEPT = 'The sign-in is too large for the browser\'s cookies, so features of the webmail server, such as synced settings, are off for this account. '
  + 'A shorter access token from the identity provider, or fewer accounts signed in at once, brings them back.';

function getSlot(request: NextRequest, bodySlot: unknown): number {
  const fromBody = accountSlotFromBody(bodySlot);
  if (fromBody !== null) return fromBody;

  const raw = request.nextUrl.searchParams.get('slot');
  if (raw === null) return 0;

  const slot = parseInt(raw, 10);
  return Number.isNaN(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS ? 0 : slot;
}

export const POST = noStore(async function POST(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  const notJson = rejectNonJsonBody(request);
  if (notJson) return notJson;
  let upstreamUrl = '';
  let upstreamTrusted = false;
  try {
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { serverUrl, username, authHeader, slot: bodySlot, newSignIn, sessionKept, tokenSignIn } = json;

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
    const pinned = await pinUpstreamJmapUrl(serverUrl);
    if ('refused' in pinned) return upstreamRefusalResponse(pinned.refused);
    upstreamUrl = pinned.url;
    upstreamTrusted = pinned.trusted;

    const slot = getSlot(request, bodySlot);
    // Only as an extra account (#1687): a new sign-in needs a sign-in to
    // another server here, and its password check carries the login grant.
    // Renewing the slot's own sign-in to that server needs neither.
    const extraAccount = await checkExtraAccountSignIn(request, upstreamUrl, username, {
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
    const attempt = await reserveLoginAttempt(clientIp);
    if (!attempt) {
      return NextResponse.json(
        { error: 'too_many_attempts', hint: 'Too many failed sign-in attempts. Try again later.' },
        { status: 429, headers: { 'Retry-After': String(LOGIN_BUDGET_RETRY_AFTER_SECONDS) } },
      );
    }
    let normalizedServerUrl: string;
    let accountName: string;
    let address: string;
    let sessionName: string;
    try {
      ({ serverUrl: normalizedServerUrl, accountName, address, sessionName } = await resolveJmapIdentity(upstreamUrl, authHeader, username, {
        trusted: upstreamTrusted,
        clientIp,
        extraHeaders: extraAccount.headers,
      }));
    } catch (error) {
      // Only a credential the server rejected spends the budget; an outage
      // or a mismatched claim says nothing about the password.
      if (error instanceof JmapAuthVerificationError && error.status === 401) await attempt.fail();
      else await attempt.refund();
      throw error;
    }
    await attempt.refund();
    // Just signed in: an older refusal of this credential no longer applies.
    await recordStoredCredentialStatus(authHeader, 200);
    noteCredentialWorked(normalizedServerUrl, authHeader);

    const cookieStore = await cookies();
    // A sign-in with a password or a pasted token: what the slot still holds
    // is an earlier account's, except the remembered session when the page
    // has /api/auth/session write it at the same moment (`sessionKept`). A
    // sign-in whose tokens a route just wrote (`tokenSignIn`) keeps those,
    // and now that it is up the earlier remembered session goes. A renewal
    // and a restore say neither and keep it all; so does an impersonation,
    // which leaves the refresh token of the account it returns to in slot 0
    // (lib/impersonation/restore.ts).
    if (newSignIn === true) clearEarlierTokens(cookieStore, slot, request.nextUrl.basePath);
    if (tokenSignIn === true || (newSignIn === true && sessionKept !== true)) dropEarlierSession(cookieStore, slot);

    // A token sign-in's stamp (lib/auth/session-age.ts) knows no account:
    // the token routes never see one. The first verified account names it,
    // so the maximum session length of its domain applies on renewal; a
    // configured server's later word replaces a name that was only typed. The
    // rest of the stamp stays as it is, the server that issued the token
    // included (lib/oauth/slot-renewal.ts). Only a token of that server names
    // it: any other credential belongs to somebody else.
    const refreshToken = isBasicAuthHeader(authHeader) ? undefined : cookieStore.get(refreshTokenCookieName(slot))?.value;
    const stamp = refreshToken ? readSignInStamp(cookieStore, slot, refreshToken) : null;
    const account = address || accountName;
    if (refreshToken && stamp && (!stamp.account || (upstreamTrusted && stamp.account !== account))) {
      const issuer = await refreshTokenServer(cookieStore, slot, refreshToken);
      if (issuer && isTokenServer(issuer, normalizedServerUrl)) writeSignInStamp(cookieStore, slot, {
        signedInAt: stamp.signedInAt,
        refreshToken,
        account,
        ...(stamp.remember !== undefined ? { remember: stamp.remember } : {}),
        ...(stamp.serverId !== undefined ? { serverId: stamp.serverId } : {}),
        ...(stamp.passwordLogin ? { passwordLogin: true } : {}),
        ...(stamp.customServer ? { customServer: stamp.customServer } : {}),
        ...(stamp.clientId ? { clientId: stamp.clientId } : {}),
        ...(stamp.clientRegistered ? { clientRegistered: true } : {}),
      }, stamp.remember === undefined ? undefined : getSignInCookieOptions(stamp.remember));
    }

    const kept = await setStalwartAuthContext(slot, {
      serverUrl: normalizedServerUrl,
      username,
      authHeader,
      ...(accountName !== username ? { accountName } : {}),
      address,
      sessionName,
    });

    void recordLogin(username, normalizedServerUrl);

    const warning = [insecureCookieHint(request), kept ? undefined : CONTEXT_NOT_KEPT].filter(Boolean).join(' ');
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

    return internalServerError('Failed to store Stalwart auth context', error);
  }
});