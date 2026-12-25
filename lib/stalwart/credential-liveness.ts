import { createHash } from 'node:crypto';
import { forwardedClientHeaders } from '@/lib/auth/client-address';
import { isBasicAuthHeader } from '@/lib/auth/password-sign-in';
import { errorMessage } from '@/lib/error-message';
import { withoutTrailingSlashes } from '@/lib/http-url';
import { logger } from '@/lib/logger';
import { sessionRedirectAllowed } from '@/lib/stalwart/jmap-api';
import { isTrustedJmapServerUrl } from '@/lib/stalwart/server-fetch';
import { acquireStoredCredential, isStoredCredentialRefused, storedCredentialRefusedLately, storedCredentialWorkedLately } from '@/lib/stalwart/stored-credential-budget';
import { fetchJmapServerWithin } from '@/lib/stalwart/timed-fetch';

/**
 * What the mail server says about a stored credential right now. `refused`
 * only when the server itself said no; `unreachable` when there is no answer
 * that says anything about this credential.
 */
export type CredentialLiveness = 'valid' | 'refused' | 'unreachable';

export interface LivenessOptions {
  /** Address of the client the request came from, named to the mail server with the credential. */
  clientIp?: string;
  /**
   * The login can renew its access token (its slot holds a refresh token).
   * A token that ran out while the page was closed is then `unreachable` at
   * first: the page renews it within moments, and must not lose its rules
   * and plugins until it has. One still in the cookie RENEWAL_GRACE_MS after
   * the server first refused it is refused.
   */
  renewable?: boolean;
  /** Shared by the checks of one request that goes through several logins (requestChecks). */
  checks?: RequestChecks;
}

/**
 * What one request may still ask. After a few refusals nothing more is sent
 * for it, so a browser with many stale logins can't cause a row of failed
 * logins; the next request asks about the next ones. A login not asked about
 * is `unreachable`, unless it is a token the server refused when it was last
 * asked. A server that didn't answer isn't waited for again.
 */
export interface RequestChecks {
  refusalsLeft: number;
  silent: Set<string>;
}

/** A token that worked is asked about again after this, or when it says it ends. */
const TOKEN_VALID_MS = 15 * 60 * 1000;
/** A refusal the budget doesn't keep (a token, a 403) is asked again after this. */
const REFUSED_MS = 60 * 1000;
/** No answer: how long the next requests go without asking. */
const UNREACHABLE_MS = 15 * 1000;
const RENEWAL_GRACE_MS = 15 * 60 * 1000;
const CHECK_TIMEOUT_MS = 5000;
const MAX_REDIRECTS = 3;
const MAX_TRACKED = 5000;
/** Failed logins one request may cause (RequestChecks). */
const REFUSALS_PER_REQUEST = 3;

interface Check {
  answer: CredentialLiveness;
  until: number;
  /** When the server first refused this credential, for as long as it keeps doing so. */
  refusedSince?: number;
}

interface LivenessState {
  checks: Map<string, Check>;
  /** Checks still out: requests that come together share one. */
  pending: Map<string, Promise<CredentialLiveness>>;
}

// On globalThis: one copy per process, not one per bundle.
const STATE_KEY = Symbol.for('bulwark.credentialLiveness');

function state(): LivenessState {
  const g = globalThis as typeof globalThis & { [STATE_KEY]?: LivenessState };
  g[STATE_KEY] ??= { checks: new Map(), pending: new Map() };
  return g[STATE_KEY];
}

const checkKey = (serverUrl: string, authHeader: string) =>
  createHash('sha256').update(`${withoutTrailingSlashes(serverUrl)}\n${authHeader}`).digest('base64url');

function remember(key: string, answer: CredentialLiveness, now: number, ttlMs: number): void {
  const { checks } = state();
  const refusedSince = checks.get(key)?.refusedSince;
  checks.delete(key);
  if (checks.size >= MAX_TRACKED) {
    const oldest = checks.keys().next().value;
    if (oldest !== undefined) checks.delete(oldest);
  }
  checks.set(key, {
    answer,
    until: now + ttlMs,
    ...(answer === 'refused' ? { refusedSince: refusedSince ?? now }
      : answer === 'unreachable' && refusedSince !== undefined ? { refusedSince } : {}),
  });
}

/** When a token says it ends: a JWT's `exp`, read without checking (it only shortens a wait). */
function tokenEnds(authHeader: string): number {
  const parts = authHeader.replace(/^\S+\s+/, '').split('.');
  if (parts.length !== 3) return Infinity;
  try {
    const { exp } = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')) as { exp?: unknown };
    return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : Infinity;
  } catch {
    return Infinity;
  }
}

function rememberValid(key: string, authHeader: string, now: number): void {
  // A password that works is kept by the budget, which every replica shares.
  if (isBasicAuthHeader(authHeader)) state().checks.delete(key);
  else remember(key, 'valid', now, Math.max(REFUSED_MS, Math.min(TOKEN_VALID_MS, tokenEnds(authHeader) - now)));
}

/** A sign-in route just saw `authHeader` work: the next check doesn't ask again. */
export function noteCredentialWorked(serverUrl: string, authHeader: string, now = Date.now()): void {
  rememberValid(checkKey(serverUrl, authHeader), authHeader, now);
}

/** For LivenessOptions.checks, made once per request. */
export function requestChecks(): RequestChecks {
  return { refusalsLeft: REFUSALS_PER_REQUEST, silent: new Set() };
}

/**
 * Whether the credential kept in a cookie still signs in, for routes that
 * take the cookie as proof of identity without contacting the mail server
 * themselves. Without this, a cookie would outlive a revoked app password, a
 * changed password or a closed account (GHSA-pgpj-r2xr-985r).
 *
 * One seen working within 15 minutes is taken as is, so this costs at most
 * one session request per window: a password in the stored-credential budget
 * (any replica with a shared store), a token in this process. A password the
 * server refused lately is refused without asking again; any other is
 * checked with a session request that goes through that budget like every
 * replayed credential. One the budget holds back though nobody refused it is
 * `unreachable`: that says nothing about it.
 */
export async function storedCredentialLiveness(
  serverUrl: string,
  authHeader: string,
  options: LivenessOptions = {},
): Promise<CredentialLiveness> {
  const answer = await currentAnswer(serverUrl, authHeader, options);
  if (answer !== 'refused' || !options.renewable || isBasicAuthHeader(authHeader)) return answer;
  const since = state().checks.get(checkKey(serverUrl, authHeader))?.refusedSince;
  return since !== undefined && Date.now() - since < RENEWAL_GRACE_MS ? 'unreachable' : 'refused';
}

async function currentAnswer(serverUrl: string, authHeader: string, options: LivenessOptions): Promise<CredentialLiveness> {
  if (isBasicAuthHeader(authHeader)) {
    // First: known in this process most of the time, and a refusal clears it.
    if (await storedCredentialWorkedLately(authHeader)) return 'valid';
    if (await storedCredentialRefusedLately(authHeader)) return 'refused';
    if (await isStoredCredentialRefused(authHeader)) return 'unreachable';
  }
  const { checks, pending } = state();
  const key = checkKey(serverUrl, authHeader);
  const known = checks.get(key);
  if (known && known.until > Date.now()) return known.answer;
  const running = pending.get(key);
  if (running) return running;
  const { checks: request } = options;
  if (request?.silent.has(withoutTrailingSlashes(serverUrl))) return 'unreachable';
  if (request && request.refusalsLeft <= 0) {
    // Which passwords were refused is the budget's to say, above.
    return known?.refusedSince !== undefined && !isBasicAuthHeader(authHeader) ? 'refused' : 'unreachable';
  }

  const check = ask(serverUrl, authHeader, options.clientIp)
    .then((answer) => {
      const now = Date.now();
      if (answer === 'valid') rememberValid(key, authHeader, now);
      else remember(key, answer, now, answer === 'refused' ? REFUSED_MS : UNREACHABLE_MS);
      return answer;
    })
    .finally(() => pending.delete(key));
  pending.set(key, check);
  const answer = await check;
  if (request && answer === 'refused') request.refusalsLeft--;
  if (request && answer === 'unreachable') request.silent.add(withoutTrailingSlashes(serverUrl));
  return answer;
}

/**
 * One session request, answered by where its redirects end: Stalwart sends
 * /.well-known/jmap on to its session URL before it looks at the credential,
 * so only the last answer says something about it and reaches the budget.
 */
async function ask(serverUrl: string, authHeader: string, clientIp: string | undefined): Promise<CredentialLiveness> {
  const base = withoutTrailingSlashes(serverUrl);
  const pass = await acquireStoredCredential(authHeader);
  if (!pass) return (await storedCredentialRefusedLately(authHeader)) ? 'refused' : 'unreachable';
  try {
    const trusted = await isTrustedJmapServerUrl(base);
    let url = new URL(`${base}/.well-known/jmap`);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const response = await fetchJmapServerWithin(CHECK_TIMEOUT_MS, url.toString(), {
        headers: { Authorization: authHeader, ...forwardedClientHeaders(clientIp) },
        // By hand: fetch drops the credential on the way from http to https.
        redirect: 'manual',
      }, trusted, { storedCredential: false });
      // The body isn't needed; release the connection.
      await response.body?.cancel().catch(() => {});
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      const next = location ? new URL(location, url) : null;
      if (next && sessionRedirectAllowed(url, next, trusted)) {
        url = next;
        continue;
      }
      pass.answered(response.status);
      if (response.status === 401 || response.status === 403) return 'refused';
      return response.ok ? 'valid' : 'unreachable';
    }
    pass.failed();
  } catch (error) {
    pass.failed();
    logger.warn('Stored credential check failed: mail server unreachable', {
      error: errorMessage(error),
    });
  }
  return 'unreachable';
}

export function resetCredentialLivenessForTests(): void {
  const g = globalThis as typeof globalThis & { [STATE_KEY]?: LivenessState };
  delete g[STATE_KEY];
}
