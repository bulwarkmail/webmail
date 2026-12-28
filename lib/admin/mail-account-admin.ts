import { createHash } from 'node:crypto';
import { cookies } from 'next/headers';
import type { NextRequest } from 'next/server';
import { configuredServerUrls, isListedAdminAccount, readAdminAccounts, type AdminAccountEntry } from '@/lib/admin/admin-accounts';
import { matchAdminGroup, readAdminGroups, readAdminGroupsClaim } from '@/lib/admin/admin-groups';
import { configManager } from '@/lib/admin/config-manager';
import { enabled as delegationEnabled, getDelegation, readAccess, type Delegation } from '@/lib/admin/delegation';
import { grantsAdminAccess, normalizeUrl } from '@/lib/admin/jmap-servers';
import { holdsProviderToken, providerGroups } from '@/lib/admin/provider-groups';
import { getStalwartAdminAccessMode, type StalwartAdminAccessMode } from '@/lib/admin/stalwart-admin-access';
import type { AdminSessionPayload, AdminSignInRoute } from '@/lib/admin/types';
import { forwardedClientHeaders, loginClientAddress } from '@/lib/auth/client-address';
import { isSupportSession } from '@/lib/impersonation/support-credential';
import { logger } from '@/lib/logger';
import { isMailProxyUrl } from '@/lib/mail-proxy/client';
import { refreshTokenCookieName } from '@/lib/oauth/tokens';
import { getStore } from '@/lib/shared-store';
import { getStalwartCredentials, stalwartCredentialsOfSlot, type StalwartCredentials } from '@/lib/stalwart/credentials';
import type { JmapInvocation } from '@/lib/stalwart/jmap-api';
import { isBudgetRefusal, isStoredCredentialRefused, storedCredentialRefusedLately, storedCredentialWorkedLately } from '@/lib/stalwart/stored-credential-budget';
import { fetchJmapServerWithin } from '@/lib/stalwart/timed-fetch';
import { configuredJmapServerUrl, configuredJmapServers } from '@/lib/stalwart/upstream';
import { envFlag } from '@/lib/env-flag';

/**
 * Whether a mail account may open the admin dashboard without the admin
 * password: at sign-in (/api/admin/auth), and again while a session it
 * opened is in use (lib/admin/session.ts).
 *
 * Superusers are found by attempting an admin-only JMAP method call.
 * Stalwart has no REST management API (no /api/account permissions endpoint)
 * and exposes all administration through JMAP under the `urn:stalwart:jmap`
 * capability.
 *
 * `x:Tenant/query` requires `sysTenantQuery`, which Stalwart's default roles
 * grant to the server-wide superuser only. The dashboard configures the
 * whole instance, and Bulwark has no notion of tenants, so an admin of one
 * tenant must not pass: `x:Account/query` (the probe this replaced) also
 * answers for tenant admins, whose role carries `sysAccount*`
 * (GHSA-v6hr). A result means superuser; a method error (typically
 * `forbidden`) means anyone else.
 *
 * An account the admin listed in `adminAccounts` for this server passes too.
 * It is matched on the names the JMAP session reports for the credential,
 * never on the username the caller put in the sign-in context.
 *
 * So does a member of one of the identity provider's `adminGroups`, on a
 * server whose superusers count. The provider is asked about the credential
 * only after the mail server accepted it (lib/admin/provider-groups.ts).
 *
 * A support session (lib/impersonation) is never an admin, whoever's mailbox
 * it opened: it is for that mailbox alone, and the audit log would name the
 * mailbox's owner for what someone else did.
 *
 * What the server said is cached briefly per (server, credential): the
 * admin panel's layout and dashboard page between them trigger this three
 * times on every navigation, every admin request checks its session, and
 * admin status does not change on that timescale. Per instance (#1066): a
 * demoted Stalwart admin keeps an open session for up to 60 s on each. A
 * sign-in is only let through on an answer the server gives then, and a
 * request the server didn't answer counts for open sessions only. A
 * credential the mail server refused (401) is answered "not an admin" for
 * ADMIN_CHECK_REFUSED_CACHE_MS instead. The list, the groups and the mode are
 * checked against the current config on every call, so a change to them takes
 * effect at once. At most ADMIN_CHECK_CACHE_MAX entries, so one entry per
 * credential that ever asked can't grow it without bound.
 *
 * The probe replays the stored credential like every other cookie-authed
 * route, so it goes through the same failure budget (fetchJmapServer, see
 * lib/stalwart/stored-credential-budget.ts) and names the client's address
 * upstream: a credential the mail server refused is not sent again, and past
 * the ceiling of refusals across all credentials only credentials that
 * worked recently are. Each refusal is a failed login at the mail server,
 * counted against the address it comes from.
 */
const ADMIN_CHECK_CACHE_MS = 60_000;
const ADMIN_CHECK_REFUSED_CACHE_MS = 15 * 60_000;
const ADMIN_CHECK_CACHE_MAX = 1000;
const ADMIN_CHECK_TIMEOUT_MS = 10_000;
/**
 * How long a request with an open session waits for the mail server or the
 * provider. A slower answer still reaches the cache for the next request.
 */
const SESSION_CHECK_WAIT_MS = 3000;
/** How long an open session goes on after the mail server refused its access token, for the page to renew it. */
const TOKEN_RENEWAL_GRACE_MS = 5 * 60_000;

/** What the mail server said about one credential. */
interface StalwartSessionFacts {
  /**
   * How it answered the session request: `refused` is a 401, `forbidden` a
   * 403, `none` no answer that says anything about the credential.
   */
  answer: 'accepted' | 'refused' | 'forbidden' | 'none';
  /** Whether the superuser probe passed; null when it got no answer. */
  superuser: boolean | null;
  /** The JMAP session's `username`. */
  username?: string;
  /** The `name` of the session's primary mail account. */
  accountName?: string;
  /** No answer because Bulwark's own limit on refused credentials held the request back. */
  held?: true;
}

const NO_ANSWER: StalwartSessionFacts = { answer: 'none', superuser: null };

/** `refused`: the mail server refused the credential (the 15-minute entries). */
const adminCheckCache = new Map<string, { value: StalwartSessionFacts; expires: number; refused: boolean }>();
/** Checks still out, by the same key: requests that come together share one. */
const pendingChecks = new Map<string, Promise<StalwartSessionFacts>>();

function rememberAdminCheck(key: string, value: StalwartSessionFacts, ttlMs: number): void {
  const now = Date.now();
  adminCheckCache.delete(key);
  if (adminCheckCache.size >= ADMIN_CHECK_CACHE_MAX) {
    for (const [k, entry] of adminCheckCache) if (entry.expires <= now) adminCheckCache.delete(k);
  }
  // Still full: the oldest entries go first.
  while (adminCheckCache.size >= ADMIN_CHECK_CACHE_MAX) adminCheckCache.delete(adminCheckCache.keys().next().value!);
  adminCheckCache.set(key, { value, expires: now + ttlMs, refused: ttlMs === ADMIN_CHECK_REFUSED_CACHE_MS });
}

/**
 * Why the request counts as a Stalwart admin, and the account's name as the
 * mail server reported it (never the one the sign-in context claims).
 */
export interface MailAccountAdmin {
  caseIdentity?: { issuer: string; account: string };
  delegation?: Delegation;
  via: AdminSignInRoute;
  name?: string;
  /** The admin group that let the account in, when one did. */
  group?: string;
}

/** What a scheduled delegation decided, for the audit log. */
export type ScheduleCheck = {
  decision?: {
    issuer: string;
    account: string;
    via: Delegation['via'];
    counts: { denied: number; wouldDeny: number };
  };
};

const ADMIN_NAME_MAX_LENGTH = 256;

/** The account name an admin session carries. */
export function adminSessionName(name: string | undefined): string | undefined {
  return name?.trim().slice(0, ADMIN_NAME_MAX_LENGTH) || undefined;
}

function namedBy(facts: StalwartSessionFacts): string | undefined {
  return facts.username || facts.accountName || undefined;
}

/** Whether Bulwark reaches `serverUrl` through the mail proxy, which speaks for IMAP servers. */
function isMailProxyServer(serverUrl: string): boolean {
  const target = normalizeUrl(serverUrl);
  const main = configuredJmapServerUrl();
  const internal = main && normalizeUrl(main) === target
    ? configManager.get<string>('jmapInternalServerUrl', '')
    : configuredJmapServers().find((s) => normalizeUrl(s.url) === target)?.internalUrl;
  return isMailProxyUrl(internal || serverUrl);
}

/** What the current config says about the admins of `serverUrl`. */
function adminRules(serverUrl: string): { superuserCounts: boolean; entries: AdminAccountEntry[]; groups: string[]; claim: string } {
  // Only the instance's own server, or one the admin marked with
  // `adminAccess`, makes its superusers admins here: another listed server
  // may be run by someone else, whose superuser would get this whole console.
  // The mail proxy has no superusers: only accounts the admin listed count.
  const superuserCounts = grantsAdminAccess(serverUrl, configuredJmapServerUrl(), configuredJmapServers())
    && !isMailProxyServer(serverUrl);
  return {
    superuserCounts,
    // An account the admin listed counts on the server its entry names.
    entries: readAdminAccounts(
      configManager.get<unknown>('adminAccounts', []),
      configuredServerUrls(configManager.get<unknown>('jmapServerUrl', ''), configManager.get<unknown>('jmapServers', [])),
    ),
    // A group makes its members admins only where a superuser would be one.
    groups: superuserCounts ? readAdminGroups(configManager.get<unknown>('adminGroups', [])) : [],
    claim: readAdminGroupsClaim(configManager.get<unknown>('adminGroupsClaim', '')),
  };
}

function clientHeadersOf(request: Request | undefined): Record<string, string> {
  return request ? forwardedClientHeaders(loginClientAddress(request)) : {};
}

/**
 * What the mail server says about `creds`, from the cache while it is fresh.
 * `asked` is true when this call got the answer from the server.
 */
async function mailServerFacts(
  creds: StalwartCredentials,
  clientHeaders: Record<string, string>,
  options: { again?: boolean } = {},
): Promise<{ facts: StalwartSessionFacts; asked: boolean }> {
  // Key on a hash of the actual authHeader, not the cookie-claimed username.
  // The username field is caller-supplied in /api/auth/stalwart-context and
  // can be spoofed independently of the credential; keying on it would let
  // any user ride an admin's recent cache entry by sending a cookie with
  // username="admin@host" plus their own authHeader.
  const credHash = createHash('sha256').update(creds.authHeader).digest('base64url');
  const cacheKey = `${creds.serverUrl}\0${credHash}`;
  const cached = adminCheckCache.get(cacheKey);
  if (cached && cached.expires > Date.now() && !options.again) {
    // A refusal is kept 15 minutes, but not past a new sign-in with the same
    // credential that worked (the sign-in records it with the budget).
    if (!cached.refused || !(await storedCredentialWorkedLately(creds.authHeader))) return { facts: cached.value, asked: false };
    adminCheckCache.delete(cacheKey);
  }

  // Refused recently (here or by any other route), or the ceiling across
  // all credentials is reached: not asked, and not cached, so the answer
  // follows the budget once it lets the credential through again.
  if (await isStoredCredentialRefused(creds.authHeader)) {
    const refused = await storedCredentialRefusedLately(creds.authHeader);
    return { facts: refused ? { answer: 'refused', superuser: false } : { ...NO_ANSWER, held: true }, asked: false };
  }

  let pending = pendingChecks.get(cacheKey);
  if (!pending) {
    pending = askMailServer(creds, clientHeaders)
      .then(({ facts, ttlMs }) => {
        if (ttlMs !== null) rememberAdminCheck(cacheKey, facts, ttlMs);
        return facts;
      })
      .finally(() => pendingChecks.delete(cacheKey));
    pendingChecks.set(cacheKey, pending);
  }
  return { facts: await pending, asked: true };
}

/**
 * Whether the mail login of `request` is an admin here. With `signIn`, the
 * answer opens a session, so a yes from the cache is asked again: an account
 * deleted at the mail server a moment ago opens none.
 */
export async function checkMailAccountAdmin(
  request: NextRequest,
  mode: StalwartAdminAccessMode,
  options: { creds?: StalwartCredentials | null; schedule?: ScheduleCheck; signIn?: boolean } = {},
): Promise<MailAccountAdmin | null> {
  // Operators who keep Stalwart and Bulwark administration separate (#870)
  // turn the check off entirely: no shield, no auto-login, and nothing
  // about the Stalwart account influences the Bulwark admin dashboard.
  if (mode === 'off') return null;

  // When users may connect to arbitrary JMAP servers, the cookie-stored
  // serverUrl is attacker-controllable — trusting an admin-status response
  // from such a server would let anyone mint an admin session by standing
  // up a JMAP-shaped endpoint. Require the password login in that mode.
  await configManager.ensureLoaded();
  if (configManager.get<boolean>('allowCustomJmapEndpoint', false)) return null;

  const creds = options.creds === undefined ? await getStalwartCredentials(request) : options.creds;
  if (!creds) return null;
  // The switch above only reflects today's config. A context cookie minted
  // while custom endpoints were on keeps naming the server it was minted
  // for, so ask only a server the admin configured.
  if (!creds.trusted) return null;

  const server = normalizeUrl(creds.serverUrl);
  const rules = adminRules(creds.serverUrl);
  // A server that can make no one an admin here is not asked at all.
  if (!rules.superuserCounts && !rules.entries.some((e) => normalizeUrl(e.serverUrl) === server)) return null;

  if (await isSupportSession(cookies, creds)) return null;

  const clientHeaders = clientHeadersOf(request);
  let first = await mailServerFacts(creds, clientHeaders);
  // Kept from a moment the server didn't answer: it says nothing about now.
  if (!first.asked && (first.facts.answer === 'none' || first.facts.superuser === null)) {
    first = await mailServerFacts(creds, clientHeaders, { again: true });
  }
  const admin = await adminByFacts(first.facts, creds, mode, rules, options.schedule);
  if (!admin || !options.signIn || first.asked) return admin;
  const again = await mailServerFacts(creds, clientHeaders, { again: true });
  return adminByFacts(again.facts, creds, mode, rules, options.schedule);
}

async function adminByFacts(
  facts: StalwartSessionFacts,
  creds: StalwartCredentials,
  mode: StalwartAdminAccessMode,
  { superuserCounts, entries, groups, claim }: ReturnType<typeof adminRules>,
  schedule?: ScheduleCheck,
): Promise<MailAccountAdmin | null> {
  const server = normalizeUrl(creds.serverUrl);
  const identity = envFlag('ADMIN_DISCOVERY_CASES') && facts.username && facts.username.length <= 256
    ? { caseIdentity: { issuer: server, account: facts.username } } : {};
  if (facts.superuser && superuserCounts) return { ...identity, via: 'superuser', name: namedBy(facts) };

  // For the same reason, only the names the server reported count here.
  if (isListedAdminAccount(entries, creds.serverUrl, [facts.username, facts.accountName])) {
    logger.info('Stalwart admin check (account list)', { username: facts.username, isAdmin: true });
    return { ...identity, via: 'account_list', name: namedBy(facts) };
  }

  // The provider is asked only about a credential the mail server accepted
  // and named: one it refused carries no names, and its token goes nowhere.
  if (!namedBy(facts)) return null;
  const delegated = mode === 'auto' && superuserCounts && delegationEnabled() && facts.username ? await readAccess() : null;
  const now = Math.floor(Date.now() / 1000);
  const groupGrants = delegated?.policy.assignments.some(a =>
    a.kind === 'idp' && a.issuer === server && (!a.expires || a.expires > now));
  const reported = groups.length || groupGrants ? await providerGroups(creds, claim) : null;
  const group = reported ? matchAdminGroup(groups, reported) : undefined;
  if (!group && delegated && facts.username) {
    const delegation = await getDelegation({
      issuer: server, account: facts.username, groups: [], providerGroups: reported ?? [],
    }, now, delegated, schedule ? async (counts, via) => {
      schedule.decision = { issuer: server, account: facts.username!, via, counts };
    } : undefined);
    if (delegation) return { via: delegation.via, name: facts.username, delegation };
  }
  if (!group) return null;
  logger.info('Stalwart admin check (group)', { username: facts.username, isAdmin: true });
  return { ...identity, via: 'group', name: namedBy(facts), group };
}

/** `promise`, or `late` when it takes longer than a request with an open session waits. */
async function withinSessionWait<T>(promise: Promise<T>, late: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const waited = new Promise<T>((resolve) => { timer = setTimeout(() => resolve(late), SESSION_CHECK_WAIT_MS); });
  try {
    return await Promise.race([promise, waited]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where the time a session was first left unconfirmed is kept. */
const refusalKey = (payload: AdminSessionPayload) => `admin-token-refused:${payload.sid}`;

/**
 * Whether the session is still within the time a refused access token has to
 * be renewed. The time starts at the first refusal, or the first request
 * Bulwark held back by its own limit, which counts like one. It ends only when
 * the mail server accepts a login that is still an admin's
 * (mailLoginStillAdmin). A server that gives no answer leaves a renewed token
 * alone.
 */
async function awaitsRenewal(
  payload: AdminSessionPayload,
  authHeader: string,
  { answer, held }: StalwartSessionFacts,
): Promise<boolean> {
  if (answer === 'accepted') return true;
  const key = refusalKey(payload);
  const kv = getStore().kv;
  const credHash = createHash('sha256').update(authHeader).digest('base64url');
  let mark = await kv.get(key);
  if (!mark && (answer === 'refused' || held)) {
    mark = `${Date.now()} ${credHash}`;
    await kv.set(key, mark, { ttlMs: Math.max(1, payload.exp * 1000 - Date.now()), ifAbsent: true });
  }
  if (!mark) return true;
  const [since, refused] = mark.split(' ');
  if (answer === 'none' && !held && refused !== credHash) return true;
  return Date.now() - Number(since) < TOKEN_RENEWAL_GRACE_MS;
}

/**
 * Whether the mail login that opened an admin session would still be let in:
 * its cookie slot holds the same login on the same server, mail accounts
 * open the dashboard, and the account is a superuser, listed, or in an admin
 * group. The settings are compared as they are now; the mail server and the
 * provider answer from the caches above and in provider-groups.ts.
 *
 * No answer from either keeps the session for as long as it runs, by what
 * let it in and what the settings still say, so an outage signs nobody out.
 * An access token that ran out has TOKEN_RENEWAL_GRACE_MS for the page to
 * renew it, and as long goes a check Bulwark holds back itself. A password or
 * a pasted token the mail server refuses ends it.
 *
 * Sessions opened with the admin password have no slot and always pass. A
 * delegated session has checks of its own (activeDelegation) and ends within
 * minutes.
 */
export async function mailLoginStillAdmin(payload: AdminSessionPayload, request?: Request): Promise<boolean> {
  if (payload.slot === undefined || payload.delegation) return true;
  await configManager.ensureLoaded();
  if ((await getStalwartAdminAccessMode()) !== 'auto') return false;
  if (configManager.get<boolean>('allowCustomJmapEndpoint', false)) return false;

  const cookieStore = await cookies();
  const creds = await stalwartCredentialsOfSlot(cookieStore, payload.slot, request);
  if (!creds || !creds.trusted) return false;
  if (payload.server && payload.server !== normalizeUrl(creds.serverUrl)) return false;
  if (await isSupportSession(cookies, creds)) return false;

  const { facts } = await withinSessionWait(
    mailServerFacts(creds, clientHeadersOf(request)),
    { facts: NO_ANSWER, asked: false },
  );
  if (facts.answer === 'forbidden') return false;
  if (facts.answer === 'refused') {
    const renewable = !!cookieStore.get(refreshTokenCookieName(payload.slot))?.value;
    if (!/^bearer /i.test(creds.authHeader) || !renewable) return false;
  }
  if (!(await awaitsRenewal(payload, creds.authHeader, facts))) return false;

  const admin = await stillCounts(payload, creds, facts);
  if (admin && facts.answer === 'accepted' && facts.superuser !== null) await getStore().kv.del(refusalKey(payload));
  return admin;
}

/** Whether the account behind `creds` is the session's and still an admin, by what the mail server said. */
async function stillCounts(
  payload: AdminSessionPayload,
  creds: StalwartCredentials,
  facts: StalwartSessionFacts,
): Promise<boolean> {
  const name = adminSessionName(namedBy(facts));
  if (name && payload.name) {
    if (name !== payload.name) return false;
  } else if (payload.login !== undefined && payload.login !== creds.username) {
    return false;
  }

  const { superuserCounts, entries, groups, claim } = adminRules(creds.serverUrl);
  if (isListedAdminAccount(entries, creds.serverUrl, name ? [facts.username, facts.accountName] : [payload.name])) return true;
  if (!superuserCounts) return false;
  if (facts.superuser) return true;
  // Unanswered: what let the session in goes on counting. Sessions of older
  // versions may not say what that was.
  if (!name || facts.superuser === null) {
    if (payload.via === undefined || payload.via === 'superuser') return true;
  }
  if (groups.length === 0) return false;
  // The login in the slot is no longer one the provider signed in.
  if (name && !(await holdsProviderToken(creds))) return false;
  const reported = name ? await withinSessionWait(providerGroups(creds, claim), null) : null;
  if (reported) return matchAdminGroup(groups, reported) !== undefined;
  return payload.via === 'group' && (payload.group === undefined || groups.includes(payload.group));
}

/** JMAP method errors that say the server couldn't answer, not that the caller may not ask. */
const PROBE_UNANSWERED = new Set(['serverUnavailable', 'serverFail', 'serverPartialFail', 'limit']);

async function askMailServer(
  creds: { serverUrl: string; authHeader: string; username: string; trusted: boolean },
  clientHeaders: Record<string, string>,
): Promise<{ facts: StalwartSessionFacts; ttlMs: number | null }> {
  const facts: StalwartSessionFacts = { ...NO_ANSWER };
  // The budget's own refusal (another request with this credential was just
  // refused, or the ceiling is reached) is not cached, like the check above.
  // A credential the mail server refused carries no names: it signs no one
  // in through the account list either.
  const notAdmin = (response?: Response): { facts: StalwartSessionFacts; ttlMs: number | null } => {
    if (response && isBudgetRefusal(response)) return { facts: { ...facts, held: true }, ttlMs: null };
    if (response?.status === 401) return { facts: { answer: 'refused', superuser: false }, ttlMs: ADMIN_CHECK_REFUSED_CACHE_MS };
    return { facts, ttlMs: ADMIN_CHECK_CACHE_MS };
  };
  try {
    const sessionRes = await fetchJmapServerWithin(ADMIN_CHECK_TIMEOUT_MS, `${creds.serverUrl}/.well-known/jmap`, {
      method: 'GET',
      headers: { ...clientHeaders, 'Authorization': creds.authHeader },
    }, creds.trusted);
    if (!sessionRes.ok) {
      logger.info('Stalwart admin check (session)', { username: creds.username, status: sessionRes.status, tokenCanAdmin: false });
      if (sessionRes.status === 403) Object.assign(facts, { answer: 'forbidden', superuser: false });
      return notAdmin(sessionRes);
    }

    const session = await sessionRes.json() as {
      username?: unknown;
      primaryAccounts?: Record<string, string>;
      accounts?: Record<string, { name?: unknown } | undefined>;
    };
    facts.answer = 'accepted';
    if (typeof session.username === 'string') facts.username = session.username;
    const mailAccountId = session.primaryAccounts?.['urn:ietf:params:jmap:mail'];
    const mailAccountName = mailAccountId ? session.accounts?.[mailAccountId]?.name : undefined;
    if (typeof mailAccountName === 'string') facts.accountName = mailAccountName;

    const accountId = session.primaryAccounts?.['urn:stalwart:jmap']
      ?? mailAccountId
      ?? (session.primaryAccounts ? Object.values(session.primaryAccounts)[0] : undefined);
    if (!accountId) {
      logger.info('Stalwart admin check (no account)', { username: creds.username, tokenCanAdmin: false });
      facts.superuser = false;
      return notAdmin();
    }

    // Hit the externally-reachable URL, not session.apiUrl — Stalwart
    // advertises its internal bind address (e.g. http://host:8080/jmap/)
    // which may not be routable from this process.
    const jmapRes = await fetchJmapServerWithin(ADMIN_CHECK_TIMEOUT_MS, `${creds.serverUrl}/jmap/`, {
      method: 'POST',
      headers: {
        ...clientHeaders,
        'Authorization': creds.authHeader,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        using: ['urn:ietf:params:jmap:core', 'urn:stalwart:jmap'],
        methodCalls: [['x:Tenant/query', { accountId, limit: 1 }, '0']],
      }),
    }, creds.trusted);

    if (!jmapRes.ok) {
      logger.info('Stalwart admin check (jmap)', { username: creds.username, status: jmapRes.status, tokenCanAdmin: false });
      // A server without this method refuses the request; a busy or broken one says nothing.
      if (jmapRes.status >= 400 && jmapRes.status < 500 && jmapRes.status !== 408 && jmapRes.status !== 429) facts.superuser = false;
      return notAdmin(jmapRes);
    }

    const data = await jmapRes.json() as {
      methodResponses?: JmapInvocation[];
    };
    const first = data.methodResponses?.[0];
    const unanswered = !first || (first[0] === 'error' && PROBE_UNANSWERED.has(String(first[1]?.type)));
    facts.superuser = unanswered ? null : first[0] === 'x:Tenant/query';
    // Says what this sign-in's token may do, not what the account is: since
    // Stalwart 1.0.3 a superuser's webmail token carries only the data
    // scopes and is refused here too (#1611).
    logger.info('Stalwart admin check', { username: creds.username, tokenCanAdmin: facts.superuser === true });
    return { facts, ttlMs: ADMIN_CHECK_CACHE_MS };
  } catch (error) {
    logger.debug('Stalwart admin check error', { error: error instanceof Error ? error.message : 'Unknown' });
    return notAdmin();
  }
}
