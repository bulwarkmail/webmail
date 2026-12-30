import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { loggableError } from '@/lib/oauth/answer-summary';
import { encryptSession, decryptSession, sessionAuthHeader, type SessionCredentials } from '@/lib/auth/crypto';
import { SESSION_COOKIE_MAX_AGE, sessionCookieName } from '@/lib/auth/session-cookie';
import { deleteCookie, getCookieOptions, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { JmapAuthVerificationError, resolveJmapIdentity } from '@/lib/auth/verify-jmap-auth';
import {
  clearStalwartAuthContextInStore,
  readStalwartAuthContextFromStore,
  setStalwartAuthContextInStore,
  wopiSignInOf,
} from '@/lib/stalwart/auth-context';
import { accountSlotFromBody } from '@/lib/stalwart/credentials';
import { configManager } from '@/lib/admin/config-manager';
import { passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { isPublicHttpUrl } from '@/lib/security/url-guard';
import { recordLogin } from '@/lib/telemetry/login-tracker';
import { parseJmapServers, resolveTrustedJmapUrl } from '@/lib/admin/jmap-servers';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { insecureCookieHint, verificationFailureBody } from '@/lib/auth/verification-failure';
import { readImpersonationConfig } from '@/lib/impersonation/master-config';
import { revokeImpersonationGrant } from '@/lib/impersonation/revoke-grant';
import { discardRestore } from '@/lib/impersonation/restore';
import { IMPERSONATION_GRANT_COOKIE, openImpersonationGrant } from '@/lib/impersonation/grant-cookie';
import { revokeWopiTokens, type WopiSignIn } from '@/lib/wopi/revocation';
import { clearPairReauthInStore } from '@/lib/auth/pair-reauth';
import { loginClientAddress } from '@/lib/auth/client-address';
import { LOGIN_BUDGET_RETRY_AFTER_SECONDS, reserveLoginAttempt } from '@/lib/auth/verify-budget';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { isPastMaxAge, limitsEnforcedSince, maxSessionHoursFor, SESSION_TOO_OLD } from '@/lib/auth/session-age';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { endAdminSessionOfSlots, getClientIP } from '@/lib/admin/session';
import { auditLog } from '@/lib/admin/audit';

/**
 * A remembered session keeps its cookie for 30 days. One signed in with
 * "Remember me" unticked (BROWSER_SESSION_SIGN_IN) gets no expiry, so the
 * browser drops it when its session ends.
 */
function sessionCookieOptions(remember = true) {
  if (!remember) return getSignInCookieOptions(false);
  return {
    ...getCookieOptions(),
    maxAge: SESSION_COOKIE_MAX_AGE,
  };
}

/**
 * A session sealed around the impersonation master password. Handoffs made
 * before impersonation switched to per-mailbox app passwords stored it in
 * the session cookie; it opens every mailbox, so it is never handed back to
 * a browser, whichever path stored it.
 */
function holdsMasterPassword(credentials: SessionCredentials): boolean {
  const config = readImpersonationConfig();
  return !!config && credentials.password === config.masterPassword;
}

/**
 * True when this slot's session is the one an impersonation handoff opened
 * (GET /api/auth/impersonate). Its username is the plain target mailbox, so
 * nothing in the session itself tells the two apart; the grant cookie does.
 */
function isImpersonationSession(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  credentials: SessionCredentials,
): boolean {
  if (slot !== 0) return false;
  const grant = openImpersonationGrant(cookieStore.get(IMPERSONATION_GRANT_COOKIE)?.value);
  return !!grant && grant.mailbox === credentials.username && grant.serverUrl === credentials.serverUrl;
}

function getSlot(request: NextRequest): number {
  const raw = request.nextUrl.searchParams.get('slot');
  if (raw === null) return 0;
  const slot = parseInt(raw, 10);
  if (isNaN(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS) return 0;
  return slot;
}

/**
 * The organisation's maximum session length for a remembered session
 * (lib/auth/session-age.ts). A cookie from before sign-in times were
 * recorded counts as signed in when the server first enforced the limits,
 * a fixed time, so a kept copy of it runs out like any other. Returns the
 * sign-in time, or the limit when the session is too old: its cookies are
 * cleared then, and the office editors it opened in this browser stop
 * working.
 */
async function checkSessionAge(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  credentials: SessionCredentials,
): Promise<{ signedInAt: number } | { maxHours: number }> {
  const signedInAt = credentials.signedInAt ?? await limitsEnforcedSince();
  // An impersonation login is `target%master`; the policy is the target's.
  const maxHours = await maxSessionHoursFor(credentials.username.split('%', 1)[0]);
  if (isPastMaxAge(signedInAt, maxHours)) {
    await revokeWopiTokens(cookieStore, slot, [{ username: credentials.username, signedInAt }]);
    deleteCookie(cookieStore, sessionCookieName(slot));
    clearStalwartAuthContextInStore(cookieStore, slot);
    return { maxHours };
  }
  return { signedInAt };
}

/**
 * The account a restored context names, as the sign-in's context did
 * (per-user data such as synced settings is keyed on it): the one the
 * sign-in sealed into the remembered session, or, for a cookie from before
 * it was kept, the slot's context when that holds the same credential and
 * names one. A password, or a token login with a full address, proves the
 * name it claims. A token login that claimed a bare local part and has
 * neither is `unknown`: the restore asks nobody, and writes no context.
 */
function restoredAccount(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  credentials: SessionCredentials,
): { accountName: string | undefined } | 'unknown' {
  if (credentials.accountName) return { accountName: credentials.accountName };
  const context = readStalwartAuthContextFromStore(cookieStore, slot);
  if (context?.accountName && context.authHeader === sessionAuthHeader(credentials)
    && context.username === credentials.username && context.serverUrl === credentials.serverUrl) {
    return { accountName: context.accountName };
  }
  if (credentials.token === undefined || credentials.username.includes('@')) return { accountName: undefined };
  return 'unknown';
}

/**
 * Write the slot's context from its remembered session, with every field the
 * sign-in's context had: server, login, credential, the account where it
 * differs from the login (restoredAccount), and, through the writer, the
 * session's sign-in time. With the account unknown the slot is left without
 * a context: the page posts it to /api/auth/stalwart-context right after the
 * restore, which resolves the account at the mail server through the login
 * budget, and until then nothing keys per-user data on the bare name.
 */
function restoreContext(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  credentials: SessionCredentials,
): void {
  const account = restoredAccount(cookieStore, slot, credentials);
  if (account === 'unknown') {
    // A context already here names no account either (else it would have been taken).
    clearStalwartAuthContextInStore(cookieStore, slot);
    return;
  }
  const { accountName } = account;
  // Without the mail server's name, the first use of kept data asks for it (lib/auth/reported-name.ts).
  const known = readStalwartAuthContextFromStore(cookieStore, slot);
  const sameSignIn = known?.authHeader === sessionAuthHeader(credentials) && known.serverUrl === credentials.serverUrl;
  setStalwartAuthContextInStore(cookieStore, slot, {
    serverUrl: credentials.serverUrl,
    username: credentials.username,
    authHeader: sessionAuthHeader(credentials),
    ...(accountName && accountName !== credentials.username ? { accountName } : {}),
    ...(sameSignIn && known.sessionName !== undefined ? { sessionName: known.sessionName } : {}),
  });
}

/**
 * The sign-ins `slots` hold, from their contexts and remembered sessions,
 * with the times the office editor launch records for them.
 */
async function signInsIn(cookieStore: Awaited<ReturnType<typeof cookies>>, slots: number[]): Promise<WopiSignIn[]> {
  const signIns: WopiSignIn[] = [];
  for (const slot of slots) {
    const fromContext = await wopiSignInOf(cookieStore, slot);
    if (fromContext) signIns.push(fromContext);
    const token = cookieStore.get(sessionCookieName(slot))?.value;
    const remembered = token ? decryptSession(token) : null;
    if (remembered) signIns.push({ username: remembered.username, signedInAt: remembered.signedInAt ?? await limitsEnforcedSince() });
  }
  return signIns;
}

function sessionTooOld(maxHours: number) {
  return NextResponse.json(
    { error: SESSION_TOO_OLD, maxHours },
    { status: 401, headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } },
  );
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
    await configManager.ensureLoaded();
    if (passwordSignInDisabled()) {
      return NextResponse.json({ error: 'Basic authentication is disabled' }, { status: 403 });
    }

    // A password signs in with Basic auth, an access token (token login) with
    // Bearer: exactly one of them.
    // `remember: false` asks for a cookie that ends with the browser session;
    // clients that send no flag get the 30-day cookie.
    const { serverUrl, username, password, token: accessToken, slot: bodySlot, remember } = await request.json();
    if (!serverUrl || !username || typeof (password || accessToken) !== 'string' || !!password === !!accessToken) {
      return NextResponse.json({ error: 'Missing required fields' }, { status: 400 });
    }

    const refusedByDevice = devicePolicyServerRefusal(serverUrl);
    if (refusedByDevice) return refusedByDevice;

    // Pin the upstream URL to a configured JMAP server so an unauthenticated
    // caller cannot point this route at internal hosts. We accept the global
    // `jmapServerUrl` and any entry from `jmapServers`. When neither matches,
    // we fall back to the request URL only if `allowCustomJmapEndpoint` is on
    // - and even then the URL must resolve to a public address.
    await configManager.ensureLoaded();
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

    // Only as an extra account: needs a sign-in to another server here (#1687).
    const extraAccount = await checkExtraAccountSignIn(upstreamUrl, username);
    if (!extraAccount.ok) return extraAccount.response;

    const slot = accountSlotFromBody(bodySlot) ?? getSlot(request);
    const cookieName = sessionCookieName(slot);
    const authHeader = accessToken
      ? `Bearer ${accessToken}`
      : `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    // Always verify the credential upstream (GHSA-wxcm-j4jc-9fxq). The cookies
    // written here are not only replayed as credentials (where a bogus
    // password would just 401 downstream): the encrypted auth context is also
    // accepted as proof of identity by routes that never contact the mail
    // server, such as settings sync. Skipping the check for admin-configured
    // servers let anyone mint a cookie for any username with a made-up
    // password. `trusted` only relaxes the public-address requirement.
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
    // The context cookie also records which account the credential belongs
    // to: a Bearer login may claim a bare local part (`john`) that several
    // accounts on a multi-domain server answer to, and per-user data such as
    // synced settings must be keyed on the account, not on the claim.
    let normalizedServerUrl: string;
    let accountName: string;
    let sessionName: string;
    try {
      ({ serverUrl: normalizedServerUrl, accountName, sessionName } = await resolveJmapIdentity(upstreamUrl, authHeader, username, {
        trusted: upstreamTrusted,
        clientIp,
      }));
    } catch (error) {
      // Only a credential the server rejected spends the budget; an outage
      // or a mismatched claim says nothing about the password.
      if (!(error instanceof JmapAuthVerificationError && error.status === 401)) await refund();
      throw error;
    }
    await refund();
    // A sign-in kept here starts the maximum session length.
    const signedInAt = Date.now();
    // The resolved account goes into the remembered session too, also when it
    // is the login itself, so a restore names it as this sign-in does. So
    // does the lifetime asked for: a cookie put back later (returning from an
    // impersonation) keeps it.
    const remembered = remember !== false;
    const token = encryptSession(normalizedServerUrl, username, accessToken ? { token: accessToken } : password, signedInAt, accountName, remembered);
    const cookieStore = await cookies();
    cookieStore.set(cookieName, token, sessionCookieOptions(remembered));
    setStalwartAuthContextInStore(cookieStore, slot, {
      serverUrl: normalizedServerUrl,
      username,
      authHeader,
      ...(accountName !== username ? { accountName } : {}),
      sessionName,
    });

    void recordLogin(username, normalizedServerUrl);

    const warning = insecureCookieHint(request);
    if (warning) logger.warn(`session: ${warning}`);
    // The browser counts the maximum session length from the server's time.
    return NextResponse.json(warning ? { ok: true, warning, signedInAt } : { ok: true, signedInAt });
  } catch (error) {
    // The sign-in limit can't be counted without the shared store: refused.
    if (isStoreUnavailable(error)) return storeUnavailableResponse();
    if (error instanceof JmapAuthVerificationError) {
      return NextResponse.json(
        verificationFailureBody('session', error, upstreamUrl, upstreamTrusted),
        { status: error.status },
      );
    }

    logger.error('Session store error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function GET(request: NextRequest) {
  try {
    const slot = getSlot(request);
    const cookieName = sessionCookieName(slot);
    const cookieStore = await cookies();
    const token = cookieStore.get(cookieName)?.value;

    if (!token) {
      return NextResponse.json({ error: 'No session' }, { status: 401 });
    }

    const credentials = decryptSession(token);
    if (!credentials || holdsMasterPassword(credentials)) {
      deleteCookie(cookieStore, cookieName);
      clearStalwartAuthContextInStore(cookieStore, slot);
      return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
    }

    const age = await checkSessionAge(cookieStore, slot, credentials);
    if ('maxHours' in age) return sessionTooOld(age.maxHours);

    restoreContext(cookieStore, slot, credentials);

    // Only return non-sensitive fields. Use PUT to retrieve full credentials.
    const { serverUrl, username } = credentials;
    const impersonated = isImpersonationSession(cookieStore, slot, credentials);
    return NextResponse.json(
      { serverUrl, username, signedInAt: age.signedInAt, ...(impersonated ? { impersonated } : {}) },
      { headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' } },
    );
  } catch (error) {
    logger.error('Session read error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * PUT - retrieve full credentials (password or access token) for session restoration.
 * Protected by multiple Sec-Fetch-* headers to ensure only same-origin
 * browser fetch() requests succeed. Non-browser clients cannot forge these.
 */
export async function PUT(request: NextRequest) {
  try {
    // Require all Sec-Fetch-* headers to match a same-origin fetch() call.
    // Browsers set these automatically and they cannot be overridden by JS.
    const secFetchSite = request.headers.get('sec-fetch-site');
    const secFetchMode = request.headers.get('sec-fetch-mode');
    const secFetchDest = request.headers.get('sec-fetch-dest');
    if (secFetchSite !== 'same-origin' || secFetchMode !== 'cors' || secFetchDest !== 'empty') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const slot = getSlot(request);
    const cookieName = sessionCookieName(slot);
    const cookieStore = await cookies();
    const token = cookieStore.get(cookieName)?.value;

    if (!token) {
      return NextResponse.json({ error: 'No session' }, { status: 401 });
    }

    const credentials = decryptSession(token);
    if (!credentials || holdsMasterPassword(credentials)) {
      deleteCookie(cookieStore, cookieName);
      clearStalwartAuthContextInStore(cookieStore, slot);
      return NextResponse.json({ error: 'Invalid session' }, { status: 401 });
    }

    // The device's OS policy refuses this server for now: nothing restores, and the
    // cookie stays, so the account comes back with no sign-in if the policy does.
    const refusedByDevice = devicePolicyServerRefusal(credentials.serverUrl);
    if (refusedByDevice) return refusedByDevice;

    const age = await checkSessionAge(cookieStore, slot, credentials);
    if ('maxHours' in age) return sessionTooOld(age.maxHours);

    restoreContext(cookieStore, slot, credentials);

    // The browser counts the maximum session length from the server's time.
    // The account name and the sealed lifetime stay on the server, as before
    // they were kept.
    const impersonated = isImpersonationSession(cookieStore, slot, credentials);
    const { accountName: _accountName, remember: _remember, ...shared } = credentials;
    return NextResponse.json({ ...shared, signedInAt: age.signedInAt, ...(impersonated ? { impersonated } : {}) }, {
      headers: { 'Cache-Control': 'no-store, no-cache, must-revalidate' },
    });
  } catch (error) {
    logger.error('Session read error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}

/**
 * End the admin dashboard session a Stalwart admin login in `slots` opened
 * (#1718). The webmail sign-out goes ahead when the sign-out can't be stored:
 * the cookie is gone from this browser either way.
 */
async function endAdminSessionOf(request: NextRequest, slots: number[]): Promise<void> {
  try {
    if (await endAdminSessionOfSlots(request, slots)) {
      await auditLog('admin.logout', { reason: 'webmail_sign_out' }, getClientIP(request));
    }
  } catch (error) {
    logger.warn('Could not sign the admin session out with the webmail sign-out', { error: loggableError(error) });
  }
}

export async function DELETE(request: NextRequest) {
  // CSRF gate (GHSA-qvr9-m8cq-7wvg): cookies written here are SameSite=Lax,
  // so a cross-site top-level POST would otherwise reach this handler.
  const crossOrigin = rejectCrossOriginRequest(request);
  if (crossOrigin) return crossOrigin;
  try {
    const cookieStore = await cookies();
    const all = request.nextUrl.searchParams.get('all') === 'true';
    // Office editors opened from here stop working with the session, and so
    // do those of the sign-ins it holds, wherever they were opened.
    const slots = all ? Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, i) => i) : [getSlot(request)];
    await revokeWopiTokens(cookieStore, all ? 'all' : slots[0], await signInsIn(cookieStore, slots));
    await endAdminSessionOf(request, slots);

    if (all) {
      // Only the slots the browser sent cookies for: a Set-Cookie header for
      // each of all slots would be too large for some proxies.
      for (const i of slots) {
        if (cookieStore.get(sessionCookieName(i))) deleteCookie(cookieStore, sessionCookieName(i));
        clearStalwartAuthContextInStore(cookieStore, i);
      }
      await revokeImpersonationGrant(cookieStore);
      await discardRestore(cookieStore);
      // A phone that already paired keeps its own sign-in; a QR still on
      // screen stops working.
      await clearPairReauthInStore(cookieStore);
    } else {
      const slot = getSlot(request);
      deleteCookie(cookieStore, sessionCookieName(slot));
      clearStalwartAuthContextInStore(cookieStore, slot);
      if (slot === 0) {
        await revokeImpersonationGrant(cookieStore);
        // Signing out of the impersonation gives up the way back too.
        await discardRestore(cookieStore);
      }
      await clearPairReauthInStore(cookieStore, slot);
    }

    return NextResponse.json({ ok: true });
  } catch (error) {
    logger.error('Session clear error', { error: loggableError(error) });
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 });
  }
}
