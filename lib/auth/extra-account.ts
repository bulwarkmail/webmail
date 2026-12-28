/**
 * Server entries that are only an extra account (#1687): a `jmapServers`
 * entry with `extraAccountOnly`, such as a legacy-proxy for external
 * mailboxes. The sign-in page doesn't offer it, and every route that signs
 * this browser in refuses it unless this browser is signed in to another
 * configured server, one that isn't extra-only itself: the password routes
 * (session, verify, totp-token-exchange), the provider routes (token, sso
 * complete) and the hand-offs that write this browser's cookies (web app,
 * desktop app). The sign-in context route lets an existing sign-in of the
 * slot renew without one.
 *
 * The phone app never gets such a server, with or without a primary sign-in
 * here: the app has no extra accounts and would hold it alone, and this
 * server can't see what else the phone is signed in to (phoneSignInRefused).
 * Refused are the provider sign-in for the phone (sso start and complete),
 * the password hand-off (handoff create and redeem), pairing and its step-up
 * (pair create and redeem, sso start and reauth complete) and the renewals
 * of a paired phone through the token proxy (pair token), which answers
 * `invalid_grant` so the app signs the account out.
 *
 * With `LOGIN_GRANT_SECRET` set, the credential check Bulwark's server makes
 * for such a sign-in also carries a login grant in `X-Bulwark-Login-Grant`:
 * a short-lived token signed with that secret, which a legacy-proxy with the
 * same secret needs before it takes an address it has no account for
 * (legacy-proxy src/auth/loginGrant.ts). The browser never sees the grant.
 *
 * Grant format, shared with the proxy: `bwg1.<payload>.<signature>`, payload
 * base64url JSON { aud, sub, pri, iat, exp, jti }, signature base64url
 * HMAC-SHA-256 over `bwg1.<payload>`.
 */

import { createHmac, randomBytes } from 'crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { configManager } from '@/lib/admin/config-manager';
import { findServerByUrl, normalizeUrl, parseJmapServers, type JmapServerEntry } from '@/lib/admin/jmap-servers';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { decryptSession, sessionAuthHeader } from '@/lib/auth/crypto';
import { readSignInStamp } from '@/lib/auth/session-age';
import { sessionCookieName } from '@/lib/auth/session-cookie';
import { loginClientAddress } from '@/lib/auth/client-address';
import { fetchJmapSessionIdentity, JmapAuthVerificationError } from '@/lib/auth/verify-jmap-auth';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { readCurrentStalwartAuthContext } from '@/lib/stalwart/auth-context';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { acquireStoredCredential } from '@/lib/stalwart/stored-credential-budget';
import { logger } from '@/lib/logger';

export const LOGIN_GRANT_HEADER = 'X-Bulwark-Login-Grant';
/** How long a grant is good for. The proxy allows 30 seconds of clock difference on top. */
export const LOGIN_GRANT_LIFETIME_SEC = 60;
/** The shortest secret the proxy accepts. */
const MIN_SECRET_BYTES = 32;

export interface LoginGrantClaims {
  aud: string;
  sub: string;
  pri: string;
  iat: number;
  exp: number;
  jti: string;
}

const b64u = (buf: Buffer) => buf.toString('base64url');

/** A grant for one login of `sub` at the server `aud`. */
export function mintLoginGrant(secret: string, grant: { aud: string; sub: string; pri: string }, nowMs = Date.now()): string {
  const iat = Math.floor(nowMs / 1000);
  const claims: LoginGrantClaims = {
    aud: normalizeUrl(grant.aud),
    sub: grant.sub.trim().toLowerCase(),
    pri: grant.pri,
    iat,
    exp: iat + LOGIN_GRANT_LIFETIME_SEC,
    jti: b64u(randomBytes(16)),
  };
  const body = `bwg1.${b64u(Buffer.from(JSON.stringify(claims), 'utf8'))}`;
  return `${body}.${b64u(createHmac('sha256', Buffer.from(secret, 'utf8')).update(body).digest())}`;
}

/** The configured entry for `serverUrl` when it is only an extra account. */
export function extraAccountOnlyServer(serverUrl: string, servers: JmapServerEntry[]): JmapServerEntry | undefined {
  const entry = findServerByUrl(servers, serverUrl);
  return entry?.extraAccountOnly ? entry : undefined;
}

/**
 * An account this browser is signed in to on a configured server that isn't
 * extra-only, checked with that server now: its credential must still work.
 * Null when there is none.
 *
 * The check replays the credential from the cookie, so it goes through the
 * stored-credential budget (lib/stalwart/stored-credential-budget.ts), which
 * holds back one the server refused lately, and names the client's address.
 */
export async function primarySignIn(request: Request, servers: JmapServerEntry[]): Promise<{ serverUrl: string; account: string } | null> {
  const cookieStore = await cookies();
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const context = await readCurrentStalwartAuthContext(cookieStore, slot, request);
    if (!context) continue;
    if (extraAccountOnlyServer(context.serverUrl, servers)) continue;
    if (!(await isTrustedJmapServerUrl(context.serverUrl))) continue;
    const pass = await acquireStoredCredential(context.authHeader);
    if (!pass) continue;
    try {
      const identity = await fetchJmapSessionIdentity(context.serverUrl, context.authHeader, {
        trusted: true,
        clientIp: loginClientAddress(request, context.serverUrl),
      });
      pass.answered(200);
      return { serverUrl: identity.serverUrl, account: context.accountName ?? identity.addresses[0] ?? context.username };
    } catch (error) {
      // Signed out there, or the server is down: not a sign-in to count on.
      if (error instanceof JmapAuthVerificationError && error.upstreamStatus !== undefined) pass.answered(error.upstreamStatus);
      else pass.failed();
    }
  }
  return null;
}

/**
 * Whether cookie slot `slot` already holds a sign-in to `entry` that a
 * sign-in route let in, so that `authHeader` only renews it: the slot's
 * sealed session carries this very credential (a password or pasted token),
 * its sign-in context is for the same login, or (for a provider's token) the
 * sealed stamp of its refresh token names this server.
 */
async function slotRenews(request: Request, entry: JmapServerEntry, servers: JmapServerEntry[], slot: number, username: string, authHeader: string): Promise<boolean> {
  const cookieStore = await cookies();
  const isEntry = (url: string | undefined) => findServerByUrl(servers, url)?.id === entry.id;

  const sealed = cookieStore.get(sessionCookieName(slot))?.value;
  const session = sealed ? decryptSession(sealed) : null;
  if (session && isEntry(session.serverUrl) && sessionAuthHeader(session) === authHeader) return true;

  const context = await readCurrentStalwartAuthContext(cookieStore, slot, request);
  if (context && isEntry(context.serverUrl) && context.username.trim().toLowerCase() === username.trim().toLowerCase()) return true;

  if (!/^Bearer\s/i.test(authHeader)) return false;
  const refreshToken = cookieStore.get(refreshTokenCookieName(slot))?.value;
  const stamp = refreshToken ? readSignInStamp(cookieStore, slot, refreshToken) : null;
  return !!stamp && stamp.serverId === entry.id;
}

/** The refusal every route gives for a sign-in this server needs a primary sign-in for. */
export function primarySignInRequired(): NextResponse {
  return NextResponse.json({ error: 'primary_sign_in_required' }, { status: 403, headers: { 'Cache-Control': 'no-store' } });
}

/**
 * Whether a sign-in for the phone app to this server is refused: the server
 * entry, named by id or by URL, is only an extra account.
 */
export async function phoneSignInRefused(target: { serverId?: string | null; serverUrl?: string | null }): Promise<boolean> {
  await configManager.ensureLoaded();
  const servers = parseJmapServers(configManager.get<unknown>('jmapServers', []));
  if (target.serverId && servers.find((s) => s.id === target.serverId)?.extraAccountOnly) return true;
  return !!target.serverUrl && !!extraAccountOnlyServer(target.serverUrl, servers);
}

export type ExtraAccountCheck =
  | { ok: true; headers: Record<string, string> }
  | { ok: false; response: NextResponse };

/**
 * What a sign-in to `serverUrl` as `username` needs: nothing for an ordinary
 * server; for an extra-only one, a primary sign-in in this browser (else a
 * 403 `primary_sign_in_required`), and, with `withGrant` and a secret set,
 * the grant header for the request that checks the credential. With
 * `renewing`, a credential that only renews the slot's own sign-in to that
 * server needs neither (see slotRenews).
 */
export async function checkExtraAccountSignIn(
  request: Request,
  serverUrl: string,
  username: string,
  options: { withGrant?: boolean; renewing?: { slot: number; authHeader: string } } = {},
): Promise<ExtraAccountCheck> {
  await configManager.ensureLoaded();
  const servers = parseJmapServers(configManager.get<unknown>('jmapServers', []));
  const entry = extraAccountOnlyServer(serverUrl, servers);
  if (!entry) return { ok: true, headers: {} };
  if (options.renewing && (await slotRenews(request, entry, servers, options.renewing.slot, username, options.renewing.authHeader))) {
    return { ok: true, headers: {} };
  }
  const primary = await primarySignIn(request, servers);
  if (!primary) {
    return { ok: false, response: primarySignInRequired() };
  }
  const secret = (configManager.get<string>('loginGrantSecret', '') || '').trim();
  if (!options.withGrant || !secret) return { ok: true, headers: {} };
  if (Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
    logger.warn('LOGIN_GRANT_SECRET is shorter than 32 characters; no login grant is sent');
    return { ok: true, headers: {} };
  }
  return {
    ok: true,
    headers: { [LOGIN_GRANT_HEADER]: mintLoginGrant(secret, { aud: entry.url, sub: username, pri: primary.account }) },
  };
}
