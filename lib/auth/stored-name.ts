import { cookies } from 'next/headers';
import { isBasicAuthHeader } from '@/lib/auth/password-sign-in';
import { reportedName, type StoredLogin } from '@/lib/auth/reported-name';
import { usernameMatchesSession } from '@/lib/auth/verify-jmap-auth';
import { IMPERSONATION_GRANT_COOKIE, openImpersonationGrant } from '@/lib/impersonation/grant-cookie';
import { logger } from '@/lib/logger';
import type { DocCollection } from '@/lib/shared-store/types';

export interface StoredName {
  /** What this server keeps for the person is filed under this name. */
  name: string;
  /** Other names of the same person, proven by the sign-in, that things may still lie under (takeOver). */
  earlier: string[];
  /** The sign-in used to file under one of the account's addresses. What lies there stays there. */
  renamed: boolean;
}

/** One spelling per name. Plain letters only: lowercasing others can turn one name into another. */
const spelled = (name: string) => name.replace(/[A-Z]/g, (letter) => letter.toLowerCase());

/** Whether the login was opened by an impersonation hand-off (GET /api/auth/impersonate), which always lands in slot 0. */
async function isSupportSession(login: StoredLogin & { slot: number }): Promise<boolean> {
  if (login.slot !== 0) return false;
  const grant = openImpersonationGrant((await cookies()).get(IMPERSONATION_GRANT_COOKIE)?.value);
  return !!grant && grant.mailbox === login.username && grant.serverUrl.replace(/\/+$/, '') === login.serverUrl.replace(/\/+$/, '');
}

let saidNameless = false;

/**
 * The name to file a person's data under: the one the mail server reports
 * for the credential, never the one the page claims.
 *
 * - `unavailable`: a sign-in that doesn't hold the server's name yet, and the
 *   server can't be asked now. Nothing may be read or written.
 * - null: the server names no user for a token, so nothing is kept for it. A
 *   password proves the name it was typed with, which then counts.
 * - A support session, or a master login (`target%master`), stays under the
 *   name it signed in with, apart from what the target keeps.
 */
export async function storedName(
  login: StoredLogin & { slot: number },
  request?: Request,
): Promise<StoredName | 'unavailable' | null> {
  const typed = login.username;
  const password = isBasicAuthHeader(login.authHeader);
  if (password && (typed.includes('%') || await isSupportSession(login))) {
    return { name: typed, earlier: [], renamed: false };
  }
  const reported = login.sessionName ?? await reportedName(login, request);
  if (reported === null) return 'unavailable';
  if (!reported && !password) {
    if (!saidNameless) logger.warn('The mail server names no user for a token sign-in: settings, connected accounts, the account list and devices are not kept for it');
    saidNameless = true;
    return null;
  }
  const name = spelled(reported || typed);
  // A bare name claimed with a token isn't one of them: on a server with
  // several domains it can be somebody else's (usernameMatchesSession).
  const proven = [reported, password || typed.toLowerCase() === reported.toLowerCase() ? typed : ''];
  return {
    name,
    earlier: [...new Set(proven)].filter((other) => other && other !== name),
    renamed: !password && !usernameMatchesSession(typed, reported),
  };
}

/**
 * Moves the first document found under one of the ids `from` to `to`. One
 * already there is never overwritten: then both stay as they are.
 * `rewrite` returns the data as the new id needs it, null for nothing usable.
 */
export async function takeOver(
  docs: DocCollection,
  to: string,
  from: string[],
  rewrite: (data: Buffer, id: string) => Buffer | string | null = (data) => data,
): Promise<void> {
  for (const id of from) {
    const old = await docs.get(id);
    const data = old && rewrite(old.data, id);
    if (data && (await docs.put(to, data, { ifVersion: null })).ok) await docs.delete(id, { ifVersion: old.version });
  }
}
