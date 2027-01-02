import { cookies } from 'next/headers';
import { secureCookieFlag } from '@/lib/security/request-protocol';
import { NextResponse } from 'next/server';
import { randomBytes } from 'node:crypto';
import { openEnvelope, sealEnvelope, sessionKey } from '@/lib/auth/envelope';
import { isSameOriginRequest } from '@/lib/security/same-origin';
import { logger } from '@/lib/logger';
import { isStoreUnavailableError } from '@/lib/shared-store';
import { ADMIN_SESSION_COOKIE, DEFAULT_ADMIN_SESSION_TTL } from './types';
import type { AdminSessionPayload, AdminSignInRoute, AuditActor } from './types';
import { getAdminSessionGeneration, isAdminSessionRevoked, revokeAdminSession } from './password';
import { configManager } from './config-manager';
import { isAdminPasswordLoginOn } from './sign-in-options';
import { adminSessionName, mailLoginStillAdmin } from './mail-account-admin';
import { withoutCaching } from '@/lib/api/no-store';
import { auditLog } from './audit';
import { claimEndedAuditLine } from './rate-limit';
import { recordSession } from './session-inventory';
import { activeDelegation, type Delegation, type DelegatedPermission } from './delegation';
import { envFlag } from '@/lib/env-flag';
import { deleteCookie } from '@/lib/oauth/cookie-config';

/**
 * Bound into every admin token as GCM associated data. The mailbox session
 * cookies and the synced-settings files are sealed with the same key and
 * layout, and a user picks the content of their settings, so without it a
 * settings file holding {"role":"admin",...} would open the dashboard.
 */
const ADMIN_SESSION_AAD = Buffer.from('bulwark-admin-session', 'utf8');
// Replicas running older versions must never read a limited session as unrestricted.
const DELEGATED_AAD = Buffer.from('bulwark-delegated-session-v1', 'utf8');

function getSessionTTL(): number {
  const ttl = parseInt(process.env.ADMIN_SESSION_TTL || '', 10);
  return isNaN(ttl) || ttl <= 0 ? DEFAULT_ADMIN_SESSION_TTL : ttl;
}

/** Encrypt `payload` under the session key, bound to `aad`. */
function sealToken(payload: object, aad: Buffer): string {
  return sealEnvelope(sessionKey(), JSON.stringify(payload), aad).toString('base64');
}

/** Decrypt a token sealToken made with the same `aad`. Throws when it doesn't open. */
function openToken(token: string, aad: Buffer): unknown {
  const key = sessionKey();
  return JSON.parse(openEnvelope(key, Buffer.from(token, 'base64'), aad));
}

/** The mail login that opens an admin session without the admin password. */
export interface AdminSessionOpener {
  caseIdentity?: AdminSessionPayload['caseIdentity'];
  delegation?: Delegation;
  /** Its cookie slot. */
  slot?: number;
  /** The account, as its mail server named it. */
  name?: string;
  via?: AdminSignInRoute;
  /** The admin group that let it in, if one did. */
  group?: string;
  /** Its mail server, normalized. */
  server?: string;
  /** The login name in its cookie slot. */
  login?: string;
}

/** The opener of an open session, for a new token that carries it on. */
export function adminSessionOpener({ caseIdentity, slot, name, via, group, server, login }: AdminSessionPayload): AdminSessionOpener {
  return { slot, name, via, group, server, login, ...(caseIdentity && { caseIdentity }) };
}

/**
 * Create an encrypted admin session token, in session generation
 * `generation` (see getAdminSessionGeneration). `opener` is the mail login
 * that opened it, if one did.
 */
export function createAdminSession(generation = 0, opener: AdminSessionOpener = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const name = adminSessionName(opener.name);
  const payload: AdminSessionPayload = {
    role: 'admin',
    iat: now,
    exp: Math.min(now + getSessionTTL(), opener.delegation?.expires ?? Infinity),
    ...(opener.caseIdentity && !opener.delegation ? { caseIdentity: opener.caseIdentity } : {}),
    ...(opener.delegation ? { delegation: opener.delegation } : {}),
    sid: randomBytes(16).toString('base64url'),
    gen: generation,
    ...(opener.slot === undefined ? {} : { slot: opener.slot }),
    ...(name ? { name } : {}),
    ...(opener.via ? { via: opener.via } : {}),
    ...(opener.group ? { group: opener.group } : {}),
    ...(opener.server ? { server: opener.server } : {}),
    ...(opener.login !== undefined ? { login: opener.login } : {}),
  };
  return sealToken(payload, opener.delegation ? DELEGATED_AAD : ADMIN_SESSION_AAD);
}

/**
 * Who a session's actions are by, for the audit log. A session a mail login
 * opened before sessions carried a name says nothing.
 */
export function adminActor(payload: AdminSessionPayload): AuditActor | undefined {
  if (payload.via) return { via: payload.via, ...(payload.delegation && { delegated: true }), ...(payload.name ? { name: payload.name } : {}) };
  return payload.slot === undefined ? { via: 'password' } : undefined;
}

/**
 * The actor of the request's admin session, or undefined without one (and
 * outside a request). Says who to name, not whether the session still
 * counts: requireAdminAuth decides that.
 */
export async function currentAdminActor(): Promise<AuditActor | undefined> {
  try {
    const token = (await cookies()).get(ADMIN_SESSION_COOKIE)?.value;
    const payload = token ? decodeSession(token, true) : null;
    return payload ? adminActor(payload) : undefined;
  } catch {
    return undefined;
  }
}

/** Verify and decode an admin session token. Returns null if invalid or expired. */
export function decodeSession(token: string, includeDelegates: boolean): AdminSessionPayload | null {
  try {
    let payload: AdminSessionPayload;
    try {
      payload = openToken(token, ADMIN_SESSION_AAD) as AdminSessionPayload;
      if (payload?.delegation) return null;
    } catch {
      if (!includeDelegates) return null;
      payload = openToken(token, DELEGATED_AAD) as AdminSessionPayload;
      if (!payload?.delegation || payload.slot === undefined) return null;
    }

    if (!payload || payload.role !== 'admin') return null;
    // Every token this version issues has both; ADMIN_SESSION_AAD already
    // signed the ones from before out.
    if (typeof payload.sid !== 'string' || typeof payload.gen !== 'number') return null;

    const now = Math.floor(Date.now() / 1000);
    if (payload.exp <= now) return null;

    return payload;
  } catch {
    return null;
  }
}

/**
 * decodeSession, and not signed out since it was issued: by a logout
 * of this token, or by a new admin password (which moves the generation on).
 * With a shared store both are checked against the store on every call, so
 * a sign-out on one replica counts on all of them at once; an unreachable
 * store throws StoreUnavailableError. A session the admin password opened
 * also ends when that password is turned off (`adminPasswordLogin`), and one
 * a mail account opened when that account would not be let in any more
 * (lib/admin/mail-account-admin.ts). `request` names the client's address to
 * the mail server when it has to be asked.
 */
export async function verifyCurrentAdminSession(token: string, includeDelegates = false, request?: Request): Promise<AdminSessionPayload | null> {
  const payload = await verifySignedInAdminSession(token, includeDelegates);
  return payload && (await mailLoginStillAdmin(payload, request)) ? payload : null;
}

/** verifyCurrentAdminSession without asking whether the mail account behind it is still an admin. */
async function verifySignedInAdminSession(token: string, includeDelegates: boolean): Promise<AdminSessionPayload | null> {
  const payload = decodeSession(token, includeDelegates);
  if (!payload) return null;
  if (payload.delegation && !(await activeDelegation(payload.delegation))) return null;
  // Together, so a shared store is read once.
  const [generation, revoked] = await Promise.all([getAdminSessionGeneration(), isAdminSessionRevoked(payload.sid)]);
  if (payload.gen !== generation) return null;
  if (revoked) return null;
  // Opened with the admin password, which was turned off since: it ends
  // with it, or whoever holds one would keep an unnamed way in until it
  // expires (and could turn the password back on).
  if (payload.slot === undefined) {
    await configManager.ensureLoaded();
    if (!isAdminPasswordLoginOn()) return null;
  }
  return payload;
}

// The CSRF gate lives in lib/security/same-origin so the unauthenticated
// /api/auth/* routes share it (GHSA-qvr9-m8cq-7wvg). Re-exported here for
// the admin routes and their tests.
export { isSameOriginRequest };

/**
 * End a session whose mail account is no admin any more: signed out like by
 * a logout, so the session list leaves it out too, with one audit line.
 */
async function endForLostAccess(payload: AdminSessionPayload, request: Request): Promise<void> {
  try {
    await revokeAdminSession(payload.sid, payload.exp);
    if (await claimEndedAuditLine(payload.sid)) {
      await auditLog('admin.logout', { reason: 'no_longer_admin' }, getClientIP(request), adminActor(payload) ?? null);
    }
  } catch (error) {
    logger.warn('Could not record the end of an admin session', { error: error instanceof Error ? error.message : 'Unknown error' });
  }
}

/**
 * Validate the admin session from cookies. Returns the payload or a 401 response.
 *
 * Also rejects cross-origin state-changing requests with 403 to prevent CSRF
 * against cookie-authenticated admin actions.
 */
export async function requireAdminAuth(request: Request, permission?: DelegatedPermission | 'identity'): Promise<{ payload: AdminSessionPayload } | { error: NextResponse }> {
  const result = await checkAdminAuth(request, permission);
  if ('error' in result) withoutCaching(result.error);
  return result;
}

async function checkAdminAuth(request: Request, permission?: DelegatedPermission | 'identity'): Promise<{ payload: AdminSessionPayload } | { error: NextResponse }> {
  if (!isSameOriginRequest(request)) {
    return { error: NextResponse.json({ error: 'Cross-origin request rejected' }, { status: 403 }) };
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;

  if (!token) {
    return { error: NextResponse.json({ error: 'Not authenticated' }, { status: 401 }) };
  }

  let payload: AdminSessionPayload | null;
  try {
    payload = await verifySignedInAdminSession(token, true);
    if (payload && !(await mailLoginStillAdmin(payload, request))) {
      deleteCookie(cookieStore, ADMIN_SESSION_COOKIE, adminSessionCookieOptions(request));
      await endForLostAccess(payload, request);
      return { error: NextResponse.json({ error: 'The mail account you opened the dashboard with is not signed in here as an admin any more. Sign in again.' }, { status: 401 }) };
    }
    if (payload?.delegation && permission !== 'identity' && (!permission || !payload.delegation.permissions.includes(permission))) {
      return { error: NextResponse.json({ error: 'Permission denied' }, { status: 403 }) };
    }
    if (payload && envFlag('ADMIN_SESSION_INVENTORY')) {
      await recordSession(payload, request.headers.get('user-agent') ?? '');
    }
  } catch (error) {
    // Sign-outs can't be checked: no admin request goes through.
    if (isStoreUnavailableError(error)) {
      return {
        error: NextResponse.json(
          { error: 'The admin dashboard is temporarily unavailable' },
          { status: 503, headers: { 'Retry-After': '10' } },
        ),
      };
    }
    throw error;
  }
  if (!payload) {
    deleteCookie(cookieStore, ADMIN_SESSION_COOKIE, adminSessionCookieOptions(request));
    return { error: NextResponse.json({ error: 'Session expired' }, { status: 401 }) };
  }

  return { payload };
}

/**
 * The admin session cookie's options.
 *
 * `Secure` follows the request the way the setup wizard's cookie does: the
 * browser drops Secure cookies on plain HTTP, so setting it unconditionally in
 * production made admin sign-in fail silently on an HTTP deployment while the
 * wizard right next to it worked. Without a request (older callers) the
 * previous production default stands. An explicit COOKIE_SECURE wins over
 * both, as it does for the mailbox cookies: a TLS proxy that does not send
 * X-Forwarded-Proto would otherwise make the request look like plain HTTP.
 */
function adminSessionCookieOptions(request?: Request) {
  return {
    httpOnly: true,
    secure: secureCookieFlag(request),
    sameSite: 'lax' as const,
    path: '/',
    maxAge: getSessionTTL(),
  };
}

export async function setAdminSessionCookie(request?: Request, opener: AdminSessionOpener = {}): Promise<void> {
  const token = createAdminSession(await getAdminSessionGeneration(), opener);
  if (envFlag('ADMIN_SESSION_INVENTORY')) {
    const payload = decodeSession(token, true);
    if (!payload) throw new Error('Unable to register administrator session');
    await recordSession(payload, request?.headers.get('user-agent') ?? '');
  }
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_SESSION_COOKIE, token, adminSessionCookieOptions(request));
}

/**
 * A browser that has signed in to the admin dashboard before (OWASP's
 * "device cookie"). Password attempts from it are limited per device instead
 * of by the budget every other client shares (lib/admin/rate-limit.ts), so
 * wrong passwords sent from anywhere else can't lock an admin's own browser
 * out. It grants nothing else. Sealed like the session token, under its own
 * associated data, so neither passes for the other.
 */
export const ADMIN_DEVICE_COOKIE = 'admin_device';
const ADMIN_DEVICE_AAD = Buffer.from('bulwark-admin-device', 'utf8');
const ADMIN_DEVICE_TTL = 180 * 24 * 60 * 60;

interface AdminDevicePayload {
  typ: 'admin-device';
  id: string;
  exp: number;
}

export function createAdminDeviceToken(): string {
  const payload: AdminDevicePayload = {
    typ: 'admin-device',
    id: randomBytes(16).toString('base64url'),
    exp: Math.floor(Date.now() / 1000) + ADMIN_DEVICE_TTL,
  };
  return sealToken(payload, ADMIN_DEVICE_AAD);
}

/** The device id in an admin device token, or null if it's invalid or expired. */
export function verifyAdminDeviceToken(token: string): string | null {
  try {
    const payload = openToken(token, ADMIN_DEVICE_AAD) as AdminDevicePayload;
    if (!payload || payload.typ !== 'admin-device' || typeof payload.id !== 'string' || !payload.id) return null;
    if (typeof payload.exp !== 'number' || payload.exp < Math.floor(Date.now() / 1000)) return null;
    return payload.id;
  } catch {
    return null;
  }
}

/** The id of this browser's admin device cookie, if it has a valid one. */
export async function getAdminDeviceId(): Promise<string | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_DEVICE_COOKIE)?.value;
  return token ? verifyAdminDeviceToken(token) : null;
}

/** Mark this browser as one an admin signed in from. Kept across sign-outs. */
export async function setAdminDeviceCookie(request?: Request): Promise<void> {
  const cookieStore = await cookies();
  cookieStore.set(ADMIN_DEVICE_COOKIE, createAdminDeviceToken(), {
    httpOnly: true,
    secure: secureCookieFlag(request),
    sameSite: 'strict',
    path: '/',
    maxAge: ADMIN_DEVICE_TTL,
  });
}

/**
 * Clear the admin session cookie and sign its token out, so a copy of the
 * cookie stops working too. Resolves to true when a session that was still
 * signed in was signed out; false when there was none, or only one that had
 * expired or was signed out before (nothing for the audit log).
 *
 * A shared store that can't take the sign-out throws and leaves the cookie:
 * trying again needs it to sign the session out.
 */
export async function clearAdminSessionCookie(request: Request): Promise<boolean> {
  return endAdminSession(request, () => true, { keepUntilStored: true });
}

/**
 * Sign out the admin session the Stalwart login in one of `slots` opened,
 * when the webmail signs that login out: the dashboard came with the login,
 * so it ends with it (#1718). A session opened with the admin password, or
 * by a login in another slot, is left alone. Resolves like
 * clearAdminSessionCookie, but the cookie goes in any case: the login it came
 * with is gone from this browser, and nobody tries again.
 */
export async function endAdminSessionOfSlots(request: Request, slots: readonly number[]): Promise<boolean> {
  return endAdminSession(request, (payload) => payload.slot !== undefined && slots.includes(payload.slot), { keepUntilStored: false });
}

async function endAdminSession(
  request: Request,
  applies: (payload: AdminSessionPayload) => boolean,
  { keepUntilStored }: { keepUntilStored: boolean },
): Promise<boolean> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_SESSION_COOKIE)?.value;
  if (!token) return false;
  const payload = decodeSession(token, true);
  if (payload && !applies(payload)) return false;
  if (!payload || !keepUntilStored) deleteCookie(cookieStore, ADMIN_SESSION_COOKIE, adminSessionCookieOptions(request));
  if (!payload) return false;
  try {
    if (!(await verifySignedInAdminSession(token, true))) {
      deleteCookie(cookieStore, ADMIN_SESSION_COOKIE, adminSessionCookieOptions(request));
      return false;
    }
  } catch (error) {
    // Can't tell whether it was signed out before: sign it out (again) below.
    if (!isStoreUnavailableError(error)) throw error;
  }
  try {
    await revokeAdminSession(payload.sid, payload.exp);
  } catch (error) {
    logger.warn('Failed to save the admin session sign-out', {
      error: error instanceof Error ? error.message : 'Unknown error',
    });
    // Local mode keeps it in memory regardless; only a restart forgets it.
    // With a shared store nothing kept it: once the store is back a copy of
    // the cookie would work again until it expires, so the caller is told.
    if (isStoreUnavailableError(error)) throw error;
  }
  deleteCookie(cookieStore, ADMIN_SESSION_COOKIE, adminSessionCookieOptions(request));
  return true;
}

let badProxyDepthLogged = false;

/**
 * The whole number TRUSTED_PROXY_DEPTH starts with, or 1 when that is not
 * above 0. What follows it doesn't count: `docker --env-file` passes a comment
 * after the value on as part of it.
 */
function trustedProxyDepth(): number {
  const raw = process.env.TRUSTED_PROXY_DEPTH?.trim();
  if (!raw) return 1;
  const depth = parseInt(raw, 10);
  if (depth > 0) return depth;
  if (!badProxyDepthLogged) {
    badProxyDepthLogged = true;
    logger.warn('TRUSTED_PROXY_DEPTH is not a whole number above 0, so 1 is used. Set it to the number of reverse proxies in front of Bulwark.', { value: raw });
  }
  return 1;
}

/**
 * Get the client IP from the request headers.
 *
 * Proxies typically *append* to X-Forwarded-For, so the last entry
 * before our trusted proxy is the most reliable client IP. When a
 * single reverse proxy sits in front of the app the rightmost entry
 * is the one added by that proxy. We take the rightmost entry to
 * avoid trusting attacker-controlled values prepended to the header.
 *
 * If you run behind multiple trusted proxies, set TRUSTED_PROXY_DEPTH
 * to the number of trusted proxies (default 1).
 */
export function getClientIP(request: Request): string {
  const forwarded = request.headers.get('x-forwarded-for');
  if (forwarded) {
    const parts = forwarded.split(',').map(s => s.trim()).filter(Boolean);
    const depth = trustedProxyDepth();
    // Take the entry at position (length - depth), clamped to 0
    const index = Math.max(0, parts.length - depth);
    return parts[index] || '0.0.0.0';
  }
  return request.headers.get('x-real-ip') || '0.0.0.0';
}
