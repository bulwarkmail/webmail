import { cookies } from 'next/headers';
import { NextRequest } from 'next/server';
import { readCurrentStalwartAuthContext } from '@/lib/stalwart/auth-context';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { requestChecks, storedCredentialLiveness, type CredentialLiveness, type RequestChecks } from '@/lib/stalwart/credential-liveness';
import { loginClientAddress } from '@/lib/auth/client-address';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';

export interface StalwartCredentials {
  /** URL of the JMAP server (used for JMAP + management method calls) */
  serverUrl: string;
  authHeader: string;
  username: string;
  /**
   * The account the sign-in resolved to. Differs from `username` when a token
   * sign-in claimed a bare name; key per-user data on this one.
   */
  accountName: string;
  /** What the mail server reported as the account's address at sign-in (StoredLogin.address). */
  address?: string;
  /** The user the mail server named at sign-in (StoredLogin.sessionName). */
  sessionName?: string;
  slot: number;
  /**
   * Whether `serverUrl` matches an admin-configured server. A `false` here
   * means the user picked the URL themselves (`allowCustomJmapEndpoint`), so
   * server-side requests to it must use the rebinding-safe fetch - see
   * `fetchJmapServer` in `@/lib/stalwart/server-fetch`.
   */
  trusted: boolean;
  /**
   * When the session holding this credential signed in (ms), for whatever it
   * hands on (an office editor token) to end with that session. Absent for a
   * context written before sign-in times were recorded.
   */
  signedInAt?: number;
}

function parseSlot(raw: string | null): number | null {
  if (raw === null) return null;
  const slot = parseInt(raw, 10);
  return Number.isNaN(slot) || slot < 0 || slot >= MAX_ACCOUNT_SLOTS ? null : slot;
}

/**
 * The cookie slot a sign-in request's body names: a whole number from 0 below
 * MAX_ACCOUNT_SLOTS, or null. Cookie names carry the slot as written, and
 * every reader and sign-out walks whole numbers only.
 */
export function accountSlotFromBody(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value >= MAX_ACCOUNT_SLOTS) return null;
  // -0 is slot 0.
  return value + 0;
}

const ALL_SLOTS = Array.from({ length: MAX_ACCOUNT_SLOTS }, (_, i) => i);

function getCandidateSlots(request: NextRequest): number[] {
  const requestedSlot = parseSlot(request.headers.get('X-JMAP-Cookie-Slot'))
    ?? parseSlot(request.nextUrl.searchParams.get('slot'));

  return requestedSlot === null ? ALL_SLOTS : [requestedSlot];
}

/**
 * The credential of the login in one cookie slot. A context whose session is
 * past the organisation's maximum length is refused (and cleared) like a
 * missing one.
 */
export async function stalwartCredentialsOfSlot(
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  request?: Request,
): Promise<StalwartCredentials | null> {
  const context = await readCurrentStalwartAuthContext(cookieStore, slot, request);
  if (!context) return null;

  const serverUrl = context.serverUrl.replace(/\/+$/, '');
  return {
    serverUrl,
    authHeader: context.authHeader,
    username: context.username,
    accountName: context.accountName ?? context.username,
    ...(context.address !== undefined ? { address: context.address } : {}),
    ...(context.sessionName !== undefined ? { sessionName: context.sessionName } : {}),
    slot,
    trusted: await isTrustedJmapServerUrl(serverUrl),
    ...(context.signedInAt !== undefined ? { signedInAt: context.signedInAt } : {}),
  };
}

export async function getStalwartCredentials(request: NextRequest): Promise<StalwartCredentials | null> {
  const cookieStore = await cookies();

  for (const slot of getCandidateSlots(request)) {
    const credentials = await stalwartCredentialsOfSlot(cookieStore, slot, request);
    if (credentials) return credentials;
  }

  return null;
}

export interface LiveStalwartCredentials extends StalwartCredentials {
  /**
   * Whether the mail server takes the credential. False when it couldn't be
   * asked, or refused an access token the page is about to renew
   * (LivenessOptions.renewable): enough to keep a page going through an
   * outage, not to hand out what only the organisation's members may have.
   */
  confirmed: boolean;
}

/**
 * Whether the login a cookie slot holds, in its context or its remembered
 * session, still signs in (storedCredentialLiveness).
 */
export function slotLoginLiveness(
  request: NextRequest | undefined,
  cookieStore: Awaited<ReturnType<typeof cookies>>,
  slot: number,
  login: { serverUrl: string; authHeader: string },
  checks?: RequestChecks,
): Promise<CredentialLiveness> {
  return storedCredentialLiveness(login.serverUrl, login.authHeader, {
    clientIp: request && loginClientAddress(request, login.serverUrl),
    renewable: !!cookieStore.get(refreshTokenCookieName(slot))?.value,
    checks,
  });
}

/**
 * The caller's credential for a route that answers by itself, without
 * sending it to the mail server: like getStalwartCredentials, but a login
 * the mail server refuses doesn't count, and one behind it does.
 */
export async function getLiveStalwartCredentials(
  request: NextRequest,
  checks: RequestChecks = requestChecks(),
): Promise<LiveStalwartCredentials | null> {
  const cookieStore = await cookies();
  for (const slot of getCandidateSlots(request)) {
    const credentials = await stalwartCredentialsOfSlot(cookieStore, slot, request);
    if (!credentials) continue;
    const liveness = await slotLoginLiveness(request, cookieStore, slot, credentials, checks);
    if (liveness !== 'refused') return { ...credentials, confirmed: liveness === 'valid' };
  }
  return null;
}
