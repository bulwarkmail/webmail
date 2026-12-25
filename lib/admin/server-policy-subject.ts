/**
 * Who a request is for the domain and group scopes, worked out on the
 * server from the caller's own JMAP session: the address it reports for the account and the
 * group accounts in its session, as policySubjectForClient
 * (lib/admin/policy-subject.ts) does in the browser. Used where the server
 * must apply a group scope itself (company calendars by feed id), so a
 * browser can't claim a group it isn't in.
 */

import { createHash } from 'node:crypto';
import type { PolicySubject } from './policy-scopes';
import { reportedAddress } from '@/lib/auth/account-address';
import type { StalwartCredentials } from '@/lib/stalwart/credentials';
import { fetchJmapSession, postJmap, rebaseApiUrl } from '@/lib/stalwart/jmap-api';
import { UPSTREAM_JSON_MAX_BYTES, readJsonCapped } from '@/lib/security/capped-body';

const TTL_MS = 5 * 60 * 1000;
const PRINCIPALS = 'urn:ietf:params:jmap:principals';
const MAIL = 'urn:ietf:params:jmap:mail';

type Creds = Pick<StalwartCredentials, 'serverUrl' | 'authHeader' | 'accountName' | 'username' | 'address' | 'trusted'>;

interface SessionAccount {
  name?: string;
  isPersonal?: boolean;
}

// One cache per process, not per bundle copy.
const CACHE_KEY = Symbol.for('bulwark.serverPolicySubjects');
function cache(): Map<string, { at: number; subject: Promise<PolicySubject> }> {
  const g = globalThis as typeof globalThis & { [CACHE_KEY]?: Map<string, { at: number; subject: Promise<PolicySubject> }> };
  g[CACHE_KEY] ??= new Map();
  return g[CACHE_KEY];
}

/** The account's address when its session doesn't say one with a domain, or can't be read. */
const knownEmail = (creds: Creds) => (creds.address || creds.accountName || creds.username).trim().toLowerCase();

/** Rejects when the session can't be read. */
async function resolve(creds: Creds): Promise<PolicySubject> {
  const session = await fetchJmapSession(creds.serverUrl, creds.authHeader, { trusted: creds.trusted });
  if (!session) throw new Error('The JMAP session could not be read');
  const email = reportedAddress(session) || knownEmail(creds);
  if (!session.accounts) return { email, groups: [] };
  const primary = session.primaryAccounts?.[MAIL] ?? '';
  const shared = Object.entries(session.accounts as Record<string, SessionAccount>)
    .filter(([id, account]) => id !== primary && account?.isPersonal === false && typeof account.name === 'string' && account.name.includes('@'));
  if (shared.length === 0) return { email, groups: [] };

  // A mailbox another person shared is non-personal too: the principal type
  // tells groups apart. When the server won't say, every non-personal
  // account counts, as in the browser.
  let types: Record<string, string> | null = null;
  const apiUrl = rebaseApiUrl(session, creds.serverUrl);
  if (apiUrl && primary) {
    try {
      const response = await postJmap(apiUrl, creds.authHeader, JSON.stringify({
        using: ['urn:ietf:params:jmap:core', PRINCIPALS],
        methodCalls: [['Principal/get', { accountId: primary, ids: shared.map(([id]) => id), properties: ['id', 'type'] }, '0']],
      }), { trusted: creds.trusted });
      if (response.ok) {
        const body = await readJsonCapped<{ methodResponses?: [string, { list?: Array<{ id?: string; type?: string }> }, string][] }>(response, UPSTREAM_JSON_MAX_BYTES);
        const [method, result] = body?.methodResponses?.[0] ?? [];
        if (method === 'Principal/get') {
          types = {};
          for (const p of result?.list ?? []) if (p.id && p.type) types[p.id] = p.type;
        }
      }
    } catch {
      types = null;
    }
  }
  const groups = shared
    .filter(([id]) => !types || types[id] === 'group')
    .map(([, account]) => account.name!.trim().toLowerCase())
    .sort();
  return { email, groups };
}

/**
 * The caller's subject, kept for a few minutes per credential. Never rejects:
 * without the caller's session it is in no group, and the next call asks again.
 * A login at a server the user typed is in no domain and no group here: only
 * a server the admin configured can say whose address or group it is.
 */
export function serverPolicySubject(creds: Creds): Promise<PolicySubject> {
  if (!creds.trusted) return Promise.resolve({ email: '', groups: [] });
  const key = createHash('sha256').update(`${creds.serverUrl}\n${creds.authHeader}`).digest('hex');
  const entries = cache();
  const now = Date.now();
  const hit = entries.get(key);
  if (hit && now - hit.at < TTL_MS) return hit.subject;
  const subject = resolve(creds).catch((): PolicySubject => {
    if (entries.get(key)?.subject === subject) entries.delete(key);
    return { email: knownEmail(creds), groups: [] };
  });
  entries.set(key, { at: now, subject });
  if (entries.size > 1000) {
    for (const [k, v] of entries) if (now - v.at >= TTL_MS) entries.delete(k);
  }
  return subject;
}

/** For tests. */
export function clearServerPolicySubjects(): void {
  cache().clear();
}
