import { processState } from '@/lib/process-state';
import { createHash } from 'node:crypto';
import { loginClientAddress } from '@/lib/auth/client-address';
import { maxSessionHoursFor, someDomainLimitsSessions } from '@/lib/auth/session-age';
import { fetchJmapSessionIdentity, JmapAuthVerificationError, type JmapSessionIdentity } from '@/lib/auth/verify-jmap-auth';
import { noteCredentialWorked } from '@/lib/stalwart/credential-liveness';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { acquireStoredCredential } from '@/lib/stalwart/stored-credential-budget';
import { setBounded } from '@/lib/bounded-map';

/** A stored sign-in: the slot's context, its remembered session, an office editor token. */
export interface StoredLogin {
  serverUrl: string;
  authHeader: string;
  username: string;
  accountName?: string;
  /**
   * The address the mail server reported at the sign-in (reportedAddress),
   * empty when it reported none. Absent in sign-ins from before it was kept.
   */
  address?: string;
  /** The user the mail server named at the sign-in, empty when it named none. Absent like `address`. */
  sessionName?: string;
}

const FOUND_MS = 60 * 60 * 1000;
const NOT_FOUND_MS = 60 * 1000;
const MAX_CACHED = 5000;

interface Lookup {
  identity: Promise<JmapSessionIdentity | null>;
  until: number;
}

// On globalThis: one copy per process, not one per bundle.
const CACHE_KEY = Symbol.for('bulwark.policyAddresses');

const cache = () => processState<Map<string, Lookup>>(CACHE_KEY, () => new Map());

/** The login name; an impersonation login is `target%master`, and the policy is the target's. */
const loginName = (login: Pick<StoredLogin, 'username' | 'accountName'>) =>
  (login.accountName ?? login.username).split('%', 1)[0].trim().toLowerCase();

async function askServer(login: StoredLogin, request: Request | undefined): Promise<JmapSessionIdentity | null> {
  const pass = await acquireStoredCredential(login.authHeader);
  if (!pass) return null;
  try {
    const identity = await fetchJmapSessionIdentity(login.serverUrl, login.authHeader, {
      trusted: await isTrustedJmapServerUrl(login.serverUrl),
      clientIp: request && loginClientAddress(request, login.serverUrl),
    });
    pass.answered(200);
    noteCredentialWorked(login.serverUrl, login.authHeader);
    return identity;
  } catch (error) {
    if (error instanceof JmapAuthVerificationError && error.upstreamStatus !== undefined) pass.answered(error.upstreamStatus);
    else pass.failed();
    return null;
  }
}

/** Who the mail server says a stored sign-in is, asked about once an hour per credential; null when it can't be asked. */
async function serverIdentity(login: StoredLogin, request?: Request): Promise<JmapSessionIdentity | null> {
  const key = createHash('sha256').update(`${login.serverUrl.replace(/\/+$/, '')}\n${login.authHeader}`).digest('base64url');
  const entries = cache();
  const now = Date.now();
  let entry = entries.get(key);
  if (!entry || entry.until <= now) {
    const fresh: Lookup = { identity: askServer(login, request), until: now + FOUND_MS };
    setBounded(entries, key, fresh, MAX_CACHED);
    void fresh.identity.then((identity) => { if (!identity?.address) fresh.until = Date.now() + NOT_FOUND_MS; });
    entry = fresh;
  }
  return entry.identity;
}

/** The user the mail server names for a stored sign-in, empty when it names none; null when it can't be asked. */
export async function reportedName(login: StoredLogin, request?: Request): Promise<string | null> {
  return (await serverIdentity(login, request))?.username ?? null;
}

/**
 * The address the organisation's domain rules apply to for a stored sign-in:
 * the one the mail server reports for the account. A sign-in that doesn't
 * hold it yet has the server asked, about once an hour per credential, so it
 * needs no new sign-in. Where the server reports no address with a domain,
 * or can't be asked, it is the login name.
 *
 * `request` is the one from the browser this is for, so the question names
 * its address to the mail server (lib/auth/client-address.ts).
 */
export async function policyAddress(login: StoredLogin, request?: Request): Promise<string> {
  if (login.address !== undefined) return login.address || loginName(login);
  return (await serverIdentity(login, request))?.address || loginName(login);
}

/** The maximum session length (hours, 0 = none) for a stored sign-in. */
export async function maxSessionHoursOf(login: StoredLogin, request?: Request): Promise<number> {
  return maxSessionHoursFor(await someDomainLimitsSessions() ? await policyAddress(login, request) : loginName(login));
}
