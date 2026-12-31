import { createHash } from 'node:crypto';
import { clientKey } from '@/lib/auth/verify-budget';
import { addressLimitKey, addressLimitSteps } from '@/lib/security/ip-ranges';
import { getStore, type CounterLimit } from '@/lib/shared-store';

/**
 * Rate limiter for admin login.
 * Max 5 attempts per address per 15 minutes (for IPv6: 5 per /64, 10 per /56,
 * 20 per /48), and 50 across all clients. A browser with the admin device
 * cookie (lib/admin/session.ts) gets 5 per device instead and stays out of the
 * shared ceiling, which anyone can use up.
 *
 * The counters live in the store (#1066): memory in this process by
 * default, shared by every replica with a shared store, so the limits hold
 * for the whole deployment. Refused attempts aren't counted. With a shared
 * store that can't be reached the checks throw StoreUnavailableError and
 * the login is refused.
 */

const MAX_ATTEMPTS = 5;
const STEP_MULTIPLIERS = [1, 2, 4] as const;
const WINDOW_MS = 15 * 60 * 1000; // 15 minutes

/**
 * Ceiling across all clients. The per-IP key comes from X-Forwarded-For
 * (getClientIP), which a client can write itself when the app is reachable
 * without a reverse proxy in front: Next fills the header from the socket
 * only when the request carries none. Rotating forged addresses would
 * otherwise buy unlimited guesses. 50 per window still leaves room for a
 * few admins mistyping at once.
 */
const GLOBAL_MAX_ATTEMPTS = 50;

const GLOBAL_KEY = 'admin-login:all';

/**
 * Audit lines for refused (rate-limited) sign-ins: one per client and
 * window, and at most this many per window in all, so a flood of refused
 * attempts from rotating addresses writes a handful of lines instead of
 * rotating the admin's real entries out of the log.
 */
const BLOCKED_LOG_MAX = 10;

export interface RateLimitResult {
  allowed: boolean;
  retryAfterMs: number;
}

function ipLimits(ip: string): CounterLimit[] {
  return addressLimitSteps(ip).map((step, i) => ({
    key: `admin-login:ip:${clientKey(step)}`,
    max: MAX_ATTEMPTS * STEP_MULTIPLIERS[i],
    windowMs: WINDOW_MS,
  }));
}

/**
 * Check if the IP is rate limited, and count the attempt when it isn't.
 */
export async function checkRateLimit(ip: string): Promise<RateLimitResult> {
  const result = await getStore().counters.reserve([
    ...ipLimits(ip),
    { key: GLOBAL_KEY, max: GLOBAL_MAX_ATTEMPTS, windowMs: WINDOW_MS },
  ], Date.now());
  if (!result.ok) return { allowed: false, retryAfterMs: result.retryAfterMs };
  return { allowed: true, retryAfterMs: 0 };
}

export type PasswordTry =
  | { allowed: true; /** The password was right: the try doesn't count. */ right(): Promise<void> }
  | { allowed: false; retryAfterMs: number };

/**
 * Count one try at the current admin password by someone signed in to the
 * dashboard, who changes it. It spends the same 5 per 15 minutes as a
 * sign-in from that browser or address (10 per /56 and 20 per /48 on IPv6),
 * and 5 of its own per admin (`admin`: the session's account, or the session
 * itself without one), so other addresses and devices buy no more. The ceiling
 * across all clients stays out of it: a stranger can use that up.
 */
export async function reservePasswordTry(client: { deviceId: string | null; ip: string }, admin: string): Promise<PasswordTry> {
  const limits: CounterLimit[] = [
    ...(client.deviceId
      ? [{ key: `admin-login:device:${clientKey(client.deviceId)}`, max: MAX_ATTEMPTS, windowMs: WINDOW_MS }]
      : ipLimits(client.ip)),
    { key: `admin-password-change:${clientKey(admin)}`, max: MAX_ATTEMPTS, windowMs: WINDOW_MS },
  ];
  const result = await getStore().counters.reserve(limits, Date.now());
  if (!result.ok) return { allowed: false, retryAfterMs: result.retryAfterMs };
  return {
    allowed: true,
    right: () => getStore().counters.refund(limits.map((limit, i) => ({ key: limit.key, resetAt: result.resetAts[i] }))),
  };
}

/**
 * Whether the refusal of a rate-limited sign-in by `client` (an address, or
 * `device:<id>`) gets an audit line: true for its first refusal in the
 * window while fewer than BLOCKED_LOG_MAX were written in all.
 */
export async function claimBlockedAuditLine(client: string): Promise<boolean> {
  const result = await getStore().counters.reserve([
    { key: `admin-login:blocked-logged:${clientKey(addressLimitKey(client))}`, max: 1, windowMs: WINDOW_MS },
    { key: `admin-login:blocked-logged:all`, max: BLOCKED_LOG_MAX, windowMs: WINDOW_MS },
  ], Date.now());
  return result.ok;
}

/** Whether the end of admin session `sid` gets its audit line: true once, however many of its requests notice together. */
export async function claimEndedAuditLine(sid: string): Promise<boolean> {
  return (await getStore().counters.reserve([{ key: `admin-login:ended:${clientKey(sid)}`, max: 1, windowMs: WINDOW_MS }], Date.now())).ok;
}

/** Bound repeat decisions per verified account without sharing a budget across colleagues. */
export async function claimScheduleAuditLine(issuer: string, account: string, ip: string,
  decision: 'denied' | 'partial' | 'report'): Promise<boolean> {
  const subject = createHash('sha256').update(JSON.stringify([issuer, account])).digest('base64url');
  const prefix = `admin-login:hours:${decision}:${subject}`;
  const result = await getStore().counters.reserve([
    { key: `${prefix}:ip:${clientKey(addressLimitKey(ip))}`, max: 1, windowMs: WINDOW_MS },
    { key: `${prefix}:all`, max: BLOCKED_LOG_MAX, windowMs: WINDOW_MS },
  ], Date.now());
  return result.ok;
}

/**
 * Check a browser with a valid admin device cookie, by its device id: 5
 * attempts per 15 minutes, not counted against or stopped by the shared
 * ceiling.
 */
export async function checkDeviceRateLimit(deviceId: string): Promise<RateLimitResult> {
  const result = await getStore().counters.reserve([
    { key: `admin-login:device:${clientKey(deviceId)}`, max: MAX_ATTEMPTS, windowMs: WINDOW_MS },
  ], Date.now());
  if (!result.ok) return { allowed: false, retryAfterMs: result.retryAfterMs };
  return { allowed: true, retryAfterMs: 0 };
}
