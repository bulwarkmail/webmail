import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { MAX_ACCOUNT_SLOTS } from '@/lib/account-utils';
import { decryptSession, sessionAuthHeader } from '@/lib/auth/crypto';
import { policyAddress } from '@/lib/auth/policy-address';
import { hasSessionSecret } from '@/lib/auth/session-secret';
import { sessionCookieName } from '@/lib/auth/session-cookie';
import { verifyCurrentAdminSession } from '@/lib/admin/session';
import { ADMIN_SESSION_COOKIE } from '@/lib/admin/types';
import { requestChecks } from '@/lib/stalwart/credential-liveness';
import { slotLoginLiveness, stalwartCredentialsOfSlot } from '@/lib/stalwart/credentials';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { configuredJmapServerUrl, configuredJmapServers } from '@/lib/stalwart/upstream';
import { readCurrentStalwartAuthContext, rememberedSessionPastMaxAge } from '@/lib/stalwart/auth-context';

/**
 * Whether a login at `serverUrl` is one of this instance's own: the server is
 * configured, or none is and everybody types their own.
 */
export async function isInstanceServer(serverUrl: string): Promise<boolean> {
  if (await isTrustedJmapServerUrl(serverUrl)) return true;
  return !configuredJmapServerUrl() && configuredJmapServers().length === 0;
}

/**
 * Whether the caller of `request`, asking with the login `login`, may use what
 * is the organisation's: its services, the credentials the admin stored and
 * what it publishes to its users. `login` itself counts when it is at one of
 * this instance's servers. Beside a login at a typed server, a login at an
 * instance server that the mail server confirms, in any slot, does too.
 */
export async function mayUseOrganisation(request: NextRequest, login: { serverUrl: string; trusted?: boolean }): Promise<boolean> {
  if (login.trusted || await isInstanceServer(login.serverUrl)) return true;
  const jar = await cookies();
  const checks = requestChecks();
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const other = await stalwartCredentialsOfSlot(jar, slot, request);
    if (other?.trusted && (await slotLoginLiveness(request, jar, slot, other, checks)) === 'valid') return true;
  }
  return false;
}

/**
 * Whether a request may see details that fingerprint this instance: exact
 * versions, pending security advisories, installed plugins and the hosts
 * they talk to, push relays, sidebar app URLs, memory figures.
 *
 * Yes for anyone signed in here - a mailbox session (the per-slot auth
 * context, or the remembered session cookie before the context is restored
 * on a new browser session) or the admin dashboard, while within the
 * maximum session length and not refused by the mail server. A login the
 * server can't confirm right now still counts: a page must not lose its
 * rules and plugins in an outage. A login at a server the user typed in
 * doesn't count (isInstanceServer). Without a session secret no session can be
 * told apart server-side, so those deployments keep answering everyone as before.
 */
export async function canSeeInstanceDetails(request: NextRequest): Promise<boolean> {
  if (!hasSessionSecret()) return true;
  const checks = requestChecks();
  const jar = await cookies();
  const signsIn = async (slot: number, login: { serverUrl: string; authHeader: string }) =>
    await isInstanceServer(login.serverUrl)
    && (await slotLoginLiveness(request, jar, slot, login, checks)) !== 'refused';
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const context = await stalwartCredentialsOfSlot(jar, slot, request);
    if (context && await signsIn(slot, context)) return true;
    const session = jar.get(sessionCookieName(slot))?.value;
    const remembered = session ? decryptSession(session) : null;
    if (!remembered || await rememberedSessionPastMaxAge(remembered, request)) continue;
    const login = { serverUrl: remembered.serverUrl, authHeader: sessionAuthHeader(remembered) };
    if (await signsIn(slot, login)) return true;
  }
  const admin = jar.get(ADMIN_SESSION_COOKIE)?.value;
  return !!admin && (await verifyCurrentAdminSession(admin, false, request)) !== null;
}

/**
 * Who the request is signed in as, for answers that depend on the user:
 * `admin` for the admin dashboard, otherwise the address of the account
 * (lib/auth/policy-address.ts) of every mailbox
 * session in the browser (each slot's auth context and remembered cookie)
 * that is within the maximum session length and not refused by the mail
 * server. Only servers the admin configured count: one the user typed says
 * whatever its owner likes about whose address it is. Null when the server can't tell, because there is no session secret.
 */
export async function signedInIdentity(request?: NextRequest): Promise<{ admin: true } | { admin: false; addresses: string[] } | null> {
  if (!hasSessionSecret()) return null;
  const jar = await cookies();
  const admin = jar.get(ADMIN_SESSION_COOKIE)?.value;
  if (admin && (await verifyCurrentAdminSession(admin)) !== null) return { admin: true };

  const checks = requestChecks();
  const counts = async (slot: number, login: { serverUrl: string; authHeader: string }) =>
    await isTrustedJmapServerUrl(login.serverUrl) && (await slotLoginLiveness(request, jar, slot, login, checks)) !== 'refused';
  const addresses = new Set<string>();
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const context = await readCurrentStalwartAuthContext(jar, slot, request);
    if (context && await counts(slot, context)) addresses.add(await policyAddress(context, request));
    const session = jar.get(sessionCookieName(slot))?.value;
    const remembered = session ? decryptSession(session) : null;
    if (!remembered || await rememberedSessionPastMaxAge(remembered, request)) continue;
    const login = { ...remembered, authHeader: sessionAuthHeader(remembered) };
    if (await counts(slot, login)) addresses.add(await policyAddress(login, request));
  }
  return { admin: false, addresses: [...addresses].map((a) => a.trim().toLowerCase()).filter(Boolean) };
}
