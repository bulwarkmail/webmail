import { NextRequest, NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { logger } from '@/lib/logger';
import { encryptSession, decryptSession, sessionAuthHeader, type SessionCredentials } from '@/lib/auth/crypto';
import { asideSessionCookieName, sessionCookieName, stalwartAuthContextCookieName } from '@/lib/auth/session-cookie';
import { deleteCookie, getSignInCookieOptions } from '@/lib/oauth/cookie-config';
import { deletionsThatFit } from '@/lib/oauth/set-cookie-budget';
import { clearEarlierTokens, dropAsideSession, takeBackSession } from '@/lib/oauth/provider-sign-in-cookies';
import { JmapAuthVerificationError, resolveJmapIdentity } from '@/lib/auth/verify-jmap-auth';
import {
  clearStalwartAuthContextInStore,
  readStalwartAuthContextFromStore,
  setStalwartAuthContextInStore,
  wopiSignInOf,
  type StalwartAuthContext,
} from '@/lib/stalwart/auth-context';
import { accountSlotFromBody } from '@/lib/stalwart/credentials';
import { noteCredentialWorked } from '@/lib/stalwart/credential-liveness';
import { recordStoredCredentialStatus } from '@/lib/stalwart/stored-credential-budget';
import { configManager } from '@/lib/admin/config-manager';
import { passwordSignInDisabled } from '@/lib/auth/password-sign-in';
import { recordLogin } from '@/lib/telemetry/login-tracker';
import { pinUpstreamJmapUrl, upstreamRefusalResponse } from '@/lib/stalwart/upstream';
import { checkExtraAccountSignIn } from '@/lib/auth/extra-account';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { rejectCrossOriginRequest } from '@/lib/security/same-origin';
import { rejectNonJsonBody } from '@/app/api/auth/json-request';
import { insecureCookieHint, verificationFailureBody } from '@/lib/auth/verification-failure';
import { readImpersonationConfig } from '@/lib/impersonation/master-config';
import { revokeImpersonationGrant } from '@/lib/impersonation/revoke-grant';
import { discardRestore, IMPERSONATION_RESTORE_COOKIE } from '@/lib/impersonation/restore';
import { IMPERSONATION_GRANT_COOKIE, openImpersonationGrant } from '@/lib/impersonation/grant-cookie';
import { revokeWopiTokens, WOPI_BROWSER_COOKIE, type WopiSignIn } from '@/lib/wopi/revocation';
import { clearPairReauthInStore, PAIR_REAUTH_COOKIE } from '@/lib/auth/pair-reauth';
import { loginClientAddress } from '@/lib/auth/client-address';
import { LOGIN_BUDGET_RETRY_AFTER_SECONDS, reserveLoginAttempt } from '@/lib/auth/verify-budget';
import { isStoreUnavailable, storeUnavailableResponse } from '@/lib/auth/store-unavailable';
import { isPastMaxAge, limitsEnforcedSince, SESSION_TOO_OLD } from '@/lib/auth/session-age';
import { maxSessionHoursOf } from '@/lib/auth/policy-address';
import { devicePolicyServerRefusal } from '@/lib/desktop/server-policy';
import { endAdminSessionOfLogins } from '@/lib/admin/login-sign-out';
import { ADMIN_SESSION_COOKIE } from '@/lib/admin/types';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';
import { readJsonBody } from '@/lib/api/json-body';
import { noStore } from '@/lib/api/no-store';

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
  request: NextRequest,
): Promise<{ signedInAt: number } | { maxHours: number }> {
  const signedInAt = credentials.signedInAt ?? await limitsEnforcedSince();
  const maxHours = await maxSessionHoursOf({ ...credentials, authHeader: sessionAuthHeader(credentials) }, request);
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

/** The slot's context when it is of the same sign-in: what the mail server said of it is there. */
function sameSignIn(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  credentials: SessionCredentials,
): StalwartAuthContext | undefined {
  const context = readStalwartAuthContextFromStore(cookieStore, slot);
  return context?.authHeader === sessionAuthHeader(credentials) && context.serverUrl === credentials.serverUrl ? context : undefined;
}

/**
 * Write the slot's context from its remembered session, with every field the
 * sign-in's context had: server, login, credential, the account where it
 * differs from the login (restoredAccount), its address, and, through the writer, the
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
  // Without one, the policy lookup asks the mail server (lib/auth/policy-address.ts).
  const known = sameSignIn(cookieStore, slot, credentials);
  const address = credentials.address ?? known?.address;
  setStalwartAuthContextInStore(cookieStore, slot, {
    serverUrl: credentials.serverUrl,
    username: credentials.username,
    authHeader: sessionAuthHeader(credentials),
    ...(accountName && accountName !== credentials.username ? { accountName } : {}),
    ...(address !== undefined ? { address } : {}),
    ...(known?.sessionName !== undefined ? { sessionName: known.sessionName } : {}),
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
    for (const name of [sessionCookieName(slot), asideSessionCookieName(slot)]) {
      const token = cookieStore.get(name)?.value;
      const remembered = token ? decryptSession(token) : null;
      if (remembered) signIns.push({ username: remembered.username, signedInAt: remembered.signedInAt ?? await limitsEnforcedSince() });
    }
  }
  return signIns;
}

function sessionTooOld(maxHours: number) {
  return NextResponse.json({ error: SESSION_TOO_OLD, maxHours }, { status: 401 });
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
    await configManager.ensureLoaded();
    if (passwordSignInDisabled()) {
      return NextResponse.json({ error: 'Basic authentication is disabled' }, { status: 403 });
    }

    // A password signs in with Basic auth, an access token (token login) with
    // Bearer: exactly one of them.
    // `remember: false` asks for a cookie that ends with the browser session;
    // clients that send no flag get the 30-day cookie.
    const json = await readJsonBody(request);
    if (json == null) return invalidJsonBody();
    const { serverUrl, username, password, token: accessToken, slot: bodySlot, remember } = json;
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
    const pinned = await pinUpstreamJmapUrl(serverUrl);
    if ('refused' in pinned) return upstreamRefusalResponse(pinned.refused);
    upstreamUrl = pinned.url;
    upstreamTrusted = pinned.trusted;

    // Only as an extra account: needs a sign-in to another server here (#1687).
    const extraAccount = await checkExtraAccountSignIn(request, upstreamUrl, username);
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
    const attempt = await reserveLoginAttempt(clientIp);
    if (!attempt) {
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
    let address: string;
    let sessionName: string;
    try {
      ({ serverUrl: normalizedServerUrl, accountName, address, sessionName } = await resolveJmapIdentity(upstreamUrl, authHeader, username, {
        trusted: upstreamTrusted,
        clientIp,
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
    // A sign-in kept here starts the maximum session length.
    const signedInAt = Date.now();
    // The resolved account goes into the remembered session too, also when it
    // is the login itself, so a restore names it as this sign-in does. So
    // does the lifetime asked for: a cookie put back later (returning from an
    // impersonation) keeps it.
    const remembered = remember !== false;
    const token = encryptSession(normalizedServerUrl, username, accessToken ? { token: accessToken } : password, signedInAt, accountName, remembered, address);
    const cookieStore = await cookies();
    clearEarlierTokens(cookieStore, slot, request.nextUrl.basePath);
    cookieStore.set(cookieName, token, getSignInCookieOptions(remembered));
    setStalwartAuthContextInStore(cookieStore, slot, {
      serverUrl: normalizedServerUrl,
      username,
      authHeader,
      ...(accountName !== username ? { accountName } : {}),
      address,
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

    return internalServerError('Session store error', error);
  }
});

/**
 * The slot's remembered session, or the 401 when there is none or it
 * doesn't open (or holds the master password): that cookie is cleared, with
 * its context.
 */
async function readRememberedSession(
  request: NextRequest,
): Promise<{ error: NextResponse } | { slot: number; cookieStore: Awaited<ReturnType<typeof cookies>>; credentials: SessionCredentials }> {
  const slot = getSlot(request);
  const cookieName = sessionCookieName(slot);
  const cookieStore = await cookies();
  // A token sign-in to the slot that never came up set the session aside. It
  // is the slot's again for a page whose account list names the slot; one
  // that has no accounts and looks for a session to adopt doesn't get it.
  const token = cookieStore.get(cookieName)?.value
    ?? (request.nextUrl.searchParams.has('slot') ? takeBackSession(cookieStore, slot) : null);

  if (!token) {
    return { error: NextResponse.json({ error: 'No session' }, { status: 401 }) };
  }

  const credentials = decryptSession(token);
  if (!credentials || holdsMasterPassword(credentials)) {
    deleteCookie(cookieStore, cookieName);
    clearStalwartAuthContextInStore(cookieStore, slot);
    return { error: NextResponse.json({ error: 'Invalid session' }, { status: 401 }) };
  }
  return { slot, cookieStore, credentials };
}

export const GET = noStore(async function GET(request: NextRequest) {
  try {
    const remembered = await readRememberedSession(request);
    if ('error' in remembered) return remembered.error;
    const { slot, cookieStore, credentials } = remembered;

    const age = await checkSessionAge(cookieStore, slot, credentials, request);
    if ('maxHours' in age) return sessionTooOld(age.maxHours);

    restoreContext(cookieStore, slot, credentials);

    // Only return non-sensitive fields. Use PUT to retrieve full credentials.
    const { serverUrl, username } = credentials;
    const impersonated = isImpersonationSession(cookieStore, slot, credentials);
    return NextResponse.json({ serverUrl, username, signedInAt: age.signedInAt, ...(impersonated ? { impersonated } : {}) });
  } catch (error) {
    return internalServerError('Session read error', error);
  }
});

/**
 * PUT - retrieve full credentials (password or access token) for session restoration.
 * Protected by multiple Sec-Fetch-* headers to ensure only same-origin
 * browser fetch() requests succeed. Non-browser clients cannot forge these.
 */
export const PUT = noStore(async function PUT(request: NextRequest) {
  try {
    // Require all Sec-Fetch-* headers to match a same-origin fetch() call.
    // Browsers set these automatically and they cannot be overridden by JS.
    const secFetchSite = request.headers.get('sec-fetch-site');
    const secFetchMode = request.headers.get('sec-fetch-mode');
    const secFetchDest = request.headers.get('sec-fetch-dest');
    if (secFetchSite !== 'same-origin' || secFetchMode !== 'cors' || secFetchDest !== 'empty') {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }

    const remembered = await readRememberedSession(request);
    if ('error' in remembered) return remembered.error;
    const { slot, cookieStore, credentials } = remembered;

    // The device's OS policy refuses this server for now: nothing restores, and the
    // cookie stays, so the account comes back with no sign-in if the policy does.
    const refusedByDevice = devicePolicyServerRefusal(credentials.serverUrl);
    if (refusedByDevice) return refusedByDevice;

    const age = await checkSessionAge(cookieStore, slot, credentials, request);
    if ('maxHours' in age) return sessionTooOld(age.maxHours);

    restoreContext(cookieStore, slot, credentials);

    // The browser counts the maximum session length from the server's time.
    // The account name and the sealed lifetime stay on the server, as before
    // they were kept.
    const impersonated = isImpersonationSession(cookieStore, slot, credentials);
    const { accountName: _accountName, address: _address, remember: _remember, ...shared } = credentials;
    return NextResponse.json({ ...shared, signedInAt: age.signedInAt, ...(impersonated ? { impersonated } : {}) });
  } catch (error) {
    return internalServerError('Session read error', error);
  }
});

/** What signing out of every slot deletes beside the slots' own cookies. */
const BESIDE_THE_SLOTS = [ADMIN_SESSION_COOKIE, WOPI_BROWSER_COOKIE, PAIR_REAUTH_COOKIE, IMPERSONATION_GRANT_COOKIE, IMPERSONATION_RESTORE_COOKIE];

/**
 * DELETE - sign out of one slot, or with `all=true` of every slot the browser
 * sent cookies for. One answer holds only so many deletions
 * (lib/oauth/set-cookie-budget.ts): `more` asks the page for another request,
 * and what signs somebody in goes first. The rest of "all" is done in the first
 * request and finds nothing left to do in the next.
 */
export const DELETE = noStore(async function DELETE(request: NextRequest) {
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
    await endAdminSessionOfLogins(request, slots, 'webmail_sign_out');

    if (all) {
      const { names, more } = deletionsThatFit(cookieStore, [sessionCookieName, asideSessionCookieName, stalwartAuthContextCookieName], { alongside: BESIDE_THE_SLOTS });
      for (const name of names) deleteCookie(cookieStore, name);
      await revokeImpersonationGrant(cookieStore);
      await discardRestore(cookieStore);
      // A phone that already paired keeps its own sign-in; a QR still on
      // screen stops working.
      await clearPairReauthInStore(cookieStore);
      if (more) return NextResponse.json({ ok: true, more });
    } else {
      const slot = getSlot(request);
      deleteCookie(cookieStore, sessionCookieName(slot));
      dropAsideSession(cookieStore, slot);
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
    return internalServerError('Session clear error', error);
  }
});
