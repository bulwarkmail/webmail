import { NextRequest, NextResponse } from 'next/server';
import { initAdminPassword, verifyAdminPassword, isAdminEnabled, getAdminMeta } from '@/lib/admin/password';
import { signInAdmin } from '@/lib/admin/sign-in';
import { setAdminSessionCookie, clearAdminSessionCookie, requireAdminAuth, getClientIP, isSameOriginRequest, getAdminDeviceId, setAdminDeviceCookie, currentAdminActor } from '@/lib/admin/session';
import { checkRateLimit, checkDeviceRateLimit, claimBlockedAuditLine, claimScheduleAuditLine } from '@/lib/admin/rate-limit';
import { auditLog } from '@/lib/admin/audit';
import { logger } from '@/lib/logger';
import { checkMailAccountAdmin, type ScheduleCheck } from '@/lib/admin/mail-account-admin';
import { getStalwartCredentials } from '@/lib/stalwart/credentials';
import { configManager } from '@/lib/admin/config-manager';
import { isConfigReadOnly } from '@/lib/admin/paths';
import { normalizeUrl } from '@/lib/admin/jmap-servers';
import { getStalwartAdminAccessMode } from '@/lib/admin/stalwart-admin-access';
import { isStoreUnavailableError } from '@/lib/shared-store';
import { isAdminPasswordLoginOn, isAdminSsoOffered } from '@/lib/admin/sign-in-options';
import { readJsonBody } from '@/lib/api/json-body';
import { internalServerError, invalidJsonBody } from '@/lib/api/responses';

/**
 * The shared store (#1066) can't be reached: the login limits can't be
 * checked, so no password is tried.
 */
function signInUnavailable(): NextResponse {
  return NextResponse.json(
    { error: 'Sign-in is temporarily unavailable' },
    { status: 503, headers: { 'Retry-After': '10' } },
  );
}

async function recordSchedule({ decision }: ScheduleCheck, ip: string, outcome: 'success' | 'denied') {
  if (!decision) return;
  const { issuer, account, via, counts } = decision;
  const category = outcome === 'denied' ? 'denied' : counts.denied ? 'partial' : 'report';
  if (await claimScheduleAuditLine(issuer, account, ip, category)) {
    await auditLog('admin.access_window', counts, ip, { name: account, via, delegated: true }, { outcome });
  }
}

/**
 * Count one sign-in attempt against the admin login limits, and answer 429
 * when they are spent. A browser an admin signed in from before is limited
 * on its own, so others using up the shared budget can't lock it out. A
 * refusal is written to the audit log once per client and window, with a
 * ceiling across clients (claimBlockedAuditLine).
 */
async function refusedAttemptLimit(ip: string): Promise<NextResponse | null> {
  const deviceId = await getAdminDeviceId();
  const limit = deviceId ? await checkDeviceRateLimit(deviceId) : await checkRateLimit(ip);
  if (limit.allowed) return null;
  if (await claimBlockedAuditLine(deviceId ? `device:${deviceId}` : ip)) {
    await auditLog('admin.login_blocked', { reason: 'rate_limit' }, ip, null);
  }
  return NextResponse.json(
    { error: 'Too many login attempts. Try again later.' },
    { status: 429, headers: { 'Retry-After': String(Math.ceil(limit.retryAfterMs / 1000)) } },
  );
}

/**
 * POST /api/admin/auth - Login
 */
export async function POST(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) {
      return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
    }
    const ip = getClientIP(request);
    const body = await readJsonBody(request);
    if (body == null) return invalidJsonBody();

    // Stalwart-based admin authentication. Only honoured in "auto" mode:
    // "password" keeps the shield but routes through the password form,
    // "off" ignores Stalwart admin status altogether (#870).
    if (body.stalwartAuth === true) {
      // Without a mailbox session there is nothing to try: no audit line, so
      // anonymous requests can't fill the log.
      const creds = await getStalwartCredentials(request);
      if (!creds) return NextResponse.json({ error: 'Not a Stalwart admin' }, { status: 403 });

      const mode = await getStalwartAdminAccessMode();
      if (mode !== 'auto') {
        const blocked = await refusedAttemptLimit(ip);
        if (blocked) return blocked;
        await auditLog('admin.login_failed', { method: 'stalwart', reason: 'auto_login_disabled', mode }, ip, null);
        return NextResponse.json({ error: 'Stalwart admin sign-in is disabled; use the admin password' }, { status: 403 });
      }
      const schedule: ScheduleCheck = {};
      const admin = await checkMailAccountAdmin(request, mode, { creds, schedule, signIn: true });
      if (!admin && schedule.decision) {
        await recordSchedule(schedule, ip, 'denied');
      }
      if (!admin && schedule.decision?.counts.denied) {
        return NextResponse.json({ error: 'Outside delegated access hours' }, { status: 403 });
      }
      if (!admin) {
        // A refused attempt counts like a wrong admin password; a Stalwart
        // admin's own sign-in doesn't, so others can't lock it out.
        const blocked = await refusedAttemptLimit(ip);
        if (blocked) return blocked;
        await auditLog('admin.login_failed', { method: 'stalwart' }, ip, null);
        return NextResponse.json({ error: 'Not a Stalwart admin' }, { status: 403 });
      }

      // Bound to the login that opened it: signing that login out of the
      // webmail ends it (#1718), and so does losing what let it in
      // (mailLoginStillAdmin).
      await setAdminSessionCookie(request, {
        slot: creds.slot, name: admin.name, via: admin.via,
        server: normalizeUrl(creds.serverUrl), login: creds.username,
        ...(admin.group && { group: admin.group }),
        ...(admin.caseIdentity && { caseIdentity: admin.caseIdentity }),
        ...(admin.delegation && { delegation: admin.delegation }),
      });
      await setAdminDeviceCookie(request);
      await recordSchedule(schedule, ip, 'success');
      await auditLog(
        'admin.login',
        {
          method: 'stalwart',
          ...(admin.via === 'superuser' ? {} : { via: admin.via }),
          ...(admin.group ? { group: admin.group } : {}),
          ...(admin.delegation && { delegated: true }),
        },
        ip,
        { via: admin.via, ...(admin.delegation && { delegated: true }), ...(admin.name ? { name: admin.name } : {}) },
      );
      return NextResponse.json({ ok: true, ...(admin.delegation && { permissions: admin.delegation.permissions, expires: admin.delegation.expires, serverTime: Math.floor(Date.now() / 1000) }) });
    }

    // Password-based admin authentication
    await initAdminPassword();
    if (!isAdminEnabled()) {
      return NextResponse.json({ error: 'Admin dashboard is not configured' }, { status: 404 });
    }
    // Turned off: no password is tried, so nothing counts against the limits
    // and anonymous requests leave no line in the log.
    await configManager.ensureLoaded();
    if (!isAdminPasswordLoginOn()) {
      return NextResponse.json(
        { error: 'Signing in with the admin password is turned off. Sign in with an admin mail account.' },
        { status: 403 },
      );
    }

    const blocked = await refusedAttemptLimit(ip);
    if (blocked) return blocked;

    const { password } = body;

    if (!password || typeof password !== 'string') {
      return NextResponse.json({ error: 'Password is required' }, { status: 400 });
    }

    const valid = await verifyAdminPassword(password);
    if (!valid) {
      await auditLog('admin.login_failed', {}, ip, null);
      logger.warn('Admin login failed', { ip });
      return NextResponse.json({ error: 'Invalid password' }, { status: 401 });
    }

    await signInAdmin(request, ip);

    return NextResponse.json({ ok: true });
  } catch (error) {
    if (isStoreUnavailableError(error)) return signInUnavailable();
    return internalServerError('Admin login error', error);
  }
}

/**
 * GET /api/admin/auth - Check session status
 *
 * `stalwartAdmin` tells the client whether to show the admin shield;
 * `stalwartAutoLogin` whether clicking it may mint an admin session without
 * the password (only in "auto" mode). In "auto" mode a Stalwart admin keeps
 * the panel reachable even without a configured admin password.
 *
 * `passwordLogin` and `sso` are what the admin sign-in page offers: the
 * password form, and signing in to the webmail through the identity provider.
 */
export async function GET(request: NextRequest) {
  try {
    await initAdminPassword();
    const adminEnabled = isAdminEnabled();
    const mode = await getStalwartAdminAccessMode();
    const isStalwartAdmin = (await checkMailAccountAdmin(request, mode)) !== null;
    const stalwartAutoLogin = isStalwartAdmin && mode === 'auto';
    const passwordLogin = adminEnabled && isAdminPasswordLoginOn();
    const sso = isAdminSsoOffered(mode);

    const result = await requireAdminAuth(request, 'identity');

    // If neither password-based admin nor Stalwart auto-login, admin is
    // disabled, unless a session is open: one from a mail account goes on
    // while the mail server can't say whether that account is an admin.
    if ('error' in result && !adminEnabled && !stalwartAutoLogin) {
      return NextResponse.json({ enabled: false, authenticated: false, stalwartAdmin: false, stalwartAutoLogin: false, passwordLogin, sso }, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    if ('error' in result) {
      return NextResponse.json({
        enabled: adminEnabled,
        authenticated: false,
        stalwartAdmin: isStalwartAdmin,
        stalwartAutoLogin,
        passwordLogin,
        sso,
      }, {
        headers: { 'Cache-Control': 'no-store' },
      });
    }

    const meta = getAdminMeta();
    return NextResponse.json({
      enabled: adminEnabled,
      authenticated: true,
      ...(result.payload.delegation && { permissions: result.payload.delegation.permissions, expires: result.payload.exp, serverTime: Math.floor(Date.now() / 1000) }),
      stalwartAdmin: isStalwartAdmin,
      stalwartAutoLogin,
      passwordLogin,
      sso,
      // The mail account this session was opened by; none for the admin password.
      ...(result.payload.name ? { signedInAs: result.payload.name } : {}),
      lastLogin: meta?.lastLogin,
      passwordChangedAt: meta?.passwordChangedAt,
      // ADMIN_CONFIG_READONLY: the panel says up front that nothing can be saved (#1249).
      readOnly: isConfigReadOnly(),
    }, {
      headers: { 'Cache-Control': 'no-store' },
    });
  } catch (error) {
    return internalServerError('Admin status error', error);
  }
}

/**
 * DELETE /api/admin/auth - Logout
 */
export async function DELETE(request: NextRequest) {
  try {
    if (!isSameOriginRequest(request)) {
      return NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 });
    }
    const ip = getClientIP(request);
    // Read before the cookie goes: the sign-out's own line names who it was.
    const actor = (await currentAdminActor()) ?? null;
    let signedOut: boolean;
    try {
      signedOut = await clearAdminSessionCookie();
    } catch (error) {
      if (!isStoreUnavailableError(error)) throw error;
      // The cookie is gone from this browser, but the sign-out couldn't be
      // stored, so a copy of the cookie isn't refused yet. Only reached with
      // a real admin session token.
      await auditLog('admin.logout', { stored: false }, ip, actor);
      return NextResponse.json(
        { error: 'Signed out in this browser, but the sign-out could not be saved, so a copy of the session still works until it expires. Try signing out again in a moment.' },
        { status: 503, headers: { 'Retry-After': '10' } },
      );
    }
    // A line only when an admin session was signed out: a request without
    // one (or with a copy of one that already was) leaves nothing to log.
    if (signedOut) await auditLog('admin.logout', {}, ip, actor);
    return NextResponse.json({ ok: true });
  } catch (error) {
    return internalServerError('Admin logout error', error);
  }
}
