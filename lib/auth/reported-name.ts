import { createHash } from 'node:crypto';
import { loginClientAddress } from '@/lib/auth/client-address';
import { fetchJmapSessionIdentity, JmapAuthVerificationError } from '@/lib/auth/verify-jmap-auth';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { acquireStoredCredential } from '@/lib/stalwart/stored-credential-budget';

/** A stored sign-in: the slot's context, or its remembered session. */
export interface StoredLogin {
  serverUrl: string;
  authHeader: string;
  username: string;
  /** The user the mail server named at the sign-in, empty when it named none. Absent in sign-ins from before it was kept. */
  sessionName?: string;
}

const FOUND_MS = 60 * 60 * 1000;
const NOT_FOUND_MS = 60 * 1000;
const MAX_CACHED = 5000;

interface Lookup {
  name: Promise<string | null>;
  until: number;
}

// On globalThis: one copy per process, not one per bundle.
const CACHE_KEY = Symbol.for('bulwark.reportedNames');

function lookups(): Map<string, Lookup> {
  const store = globalThis as unknown as Record<symbol, Map<string, Lookup> | undefined>;
  return (store[CACHE_KEY] ??= new Map());
}

async function askServer(login: StoredLogin, request: Request | undefined): Promise<string | null> {
  const pass = await acquireStoredCredential(login.authHeader);
  if (!pass) return null;
  try {
    const { username } = await fetchJmapSessionIdentity(login.serverUrl, login.authHeader, {
      trusted: await isTrustedJmapServerUrl(login.serverUrl),
      clientIp: request && loginClientAddress(request, login.serverUrl),
    });
    pass.answered(200);
    return username;
  } catch (error) {
    if (error instanceof JmapAuthVerificationError && error.upstreamStatus !== undefined) pass.answered(error.upstreamStatus);
    else pass.failed();
    return null;
  }
}

/**
 * The user the mail server names for a stored sign-in, empty when it names
 * none; null when it can't be asked. Asked about once an hour per credential,
 * so a sign-in that doesn't hold the name yet needs no new one.
 *
 * `request` is the one from the browser this is for, so the question names
 * its address to the mail server (lib/auth/client-address.ts).
 */
export async function reportedName(login: StoredLogin, request?: Request): Promise<string | null> {
  const key = createHash('sha256').update(`${login.serverUrl.replace(/\/+$/, '')}\n${login.authHeader}`).digest('base64url');
  const entries = lookups();
  const now = Date.now();
  let entry = entries.get(key);
  if (!entry || entry.until <= now) {
    const fresh: Lookup = { name: askServer(login, request), until: now + FOUND_MS };
    if (!entries.has(key) && entries.size >= MAX_CACHED) entries.delete(entries.keys().next().value as string);
    entries.set(key, fresh);
    void fresh.name.then((name) => { if (!name) fresh.until = Date.now() + NOT_FOUND_MS; });
    entry = fresh;
  }
  return entry.name;
}
