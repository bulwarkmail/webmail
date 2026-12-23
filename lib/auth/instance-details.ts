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
import { getLiveStalwartCredentials, slotLoginLiveness } from '@/lib/stalwart/credentials';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { readCurrentStalwartAuthContext, rememberedSessionPastMaxAge } from '@/lib/stalwart/auth-context';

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
 * rules and plugins in an outage. Without a session secret no session can be told
 * apart server-side, so those deployments keep answering everyone as before.
 */
export async function canSeeInstanceDetails(request: NextRequest): Promise<boolean> {
  if (!hasSessionSecret()) return true;
  const checks = requestChecks();
  if (await getLiveStalwartCredentials(request, checks)) return true;

  const jar = await cookies();
  for (let slot = 0; slot < MAX_ACCOUNT_SLOTS; slot++) {
    const session = jar.get(sessionCookieName(slot))?.value;
    const remembered = session ? decryptSession(session) : null;
    if (!remembered || await rememberedSessionPastMaxAge(remembered, request)) continue;
    const login = { serverUrl: remembered.serverUrl, authHeader: sessionAuthHeader(remembered) };
    if ((await slotLoginLiveness(request, jar, slot, login, checks)) !== 'refused') return true;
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
