import { createHmac } from 'node:crypto';
import type { cookies } from 'next/headers';
import { sessionKey } from '@/lib/auth/envelope';
import { getStore } from '@/lib/shared-store';
import { IMPERSONATION_SESSION_TTL_SEC } from './app-password';
import { IMPERSONATION_GRANT_COOKIE, openImpersonationGrant } from './grant-cookie';
import { readImpersonationConfig } from './master-config';

/**
 * Which credentials are the app passwords of support sessions
 * (GET /api/auth/impersonate). A support session opens one mailbox and
 * nothing the mailbox's owner may do elsewhere here, such as the admin
 * dashboard.
 *
 * The browser holds the app password and its own cookies, so the server
 * keeps its own record of each one it made, under an HMAC keyed from the
 * session secret, for as long as the app password lives. In local mode that
 * is this process's memory: after a restart the grant cookie decides.
 */
const storeKey = (authHeader: string) =>
  `imp-credential:${createHmac('sha256', sessionKey()).update('support-credential\0').update(authHeader).digest('base64url')}`;

/** Record the credential a hand-off just made. */
export async function rememberSupportCredential(authHeader: string): Promise<void> {
  await getStore().kv.set(storeKey(authHeader), '1', { ttlMs: IMPERSONATION_SESSION_TTL_SEC * 1000 });
}

/** Whether the login `creds` describes was opened by an impersonation hand-off. */
export async function isSupportSession(
  readCookies: () => ReturnType<typeof cookies>,
  creds: { slot: number; serverUrl: string; username: string; authHeader: string },
): Promise<boolean> {
  if (!readImpersonationConfig()) return false;
  if (creds.slot === 0) {
    const grant = openImpersonationGrant((await readCookies()).get(IMPERSONATION_GRANT_COOKIE)?.value);
    if (grant && grant.mailbox === creds.username && grant.serverUrl === creds.serverUrl) return true;
  }
  return (await getStore().kv.get(storeKey(creds.authHeader))) !== null;
}
