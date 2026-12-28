import { debug } from '@/lib/debug';

/** When each account's access token is renewed next, and the backoff after failed renewals. */

let refreshTimer: ReturnType<typeof setTimeout> | null = null;

const refreshTimers = new Map<string, ReturnType<typeof setTimeout>>();

/** Renewals in flight, per account; GLOBAL_REFRESH for a session with no account entry. */
const refreshPromises = new Map<string, Promise<string | null>>();

const GLOBAL_REFRESH = '__global__';

/** The renewal already running for the account, which a second caller waits for. */
export function refreshInFlight(accountId: string | null | undefined): Promise<string | null> | undefined {
  return refreshPromises.get(accountId ?? GLOBAL_REFRESH);
}

export function trackRefresh(accountId: string | null | undefined, renewal: Promise<string | null>): void {
  refreshPromises.set(accountId ?? GLOBAL_REFRESH, renewal);
}

export function refreshDone(accountId: string | null | undefined): void {
  refreshPromises.delete(accountId ?? GLOBAL_REFRESH);
}

// Retry backoff for transiently failed token refreshes (#588). The values
// are pseudo-expiries for scheduleRefresh - its "expiry - 60s" math turns
// them into delays of 30s, 1m, 2m and 5m (capped). Consecutive failures
// climb the ladder; any success resets it.
const TOKEN_REFRESH_RETRY_LADDER_SECONDS = [90, 120, 180, 360] as const;

const refreshFailureCounts = new Map<string, number>();

export function nextRefreshRetrySeconds(accountId?: string): number {
  const key = accountId ?? GLOBAL_REFRESH;
  const failures = refreshFailureCounts.get(key) ?? 0;
  refreshFailureCounts.set(key, failures + 1);
  return TOKEN_REFRESH_RETRY_LADDER_SECONDS[
    Math.min(failures, TOKEN_REFRESH_RETRY_LADDER_SECONDS.length - 1)
  ];
}

export function resetRefreshBackoff(accountId?: string): void {
  refreshFailureCounts.delete(accountId ?? GLOBAL_REFRESH);
  permanentRefreshFailureCounts.delete(accountId ?? GLOBAL_REFRESH);
}

// /api/auth/token answers 503 for an upstream outage (retry forever - the IdP
// may come back) but 500/502 for a Bulwark-side failure (misconfiguration,
// broken token response). The latter does not heal by waiting, so after this
// many consecutive answers the account is evicted and the user asked to sign
// in again instead of retrying silently forever. (#972)
export const MAX_PERMANENT_REFRESH_FAILURES = 5;

const permanentRefreshFailureCounts = new Map<string, number>();

function isPermanentRefreshFailure(status: number): boolean {
  return status === 500 || status === 502;
}

/** Records a 500/502 refresh answer; true once the consecutive cap is reached. */
export function recordPermanentRefreshFailure(status: number, accountId?: string): boolean {
  if (!isPermanentRefreshFailure(status)) return false;
  const key = accountId ?? GLOBAL_REFRESH;
  const failures = (permanentRefreshFailureCounts.get(key) ?? 0) + 1;
  permanentRefreshFailureCounts.set(key, failures);
  if (failures < MAX_PERMANENT_REFRESH_FAILURES) return false;
  permanentRefreshFailureCounts.delete(key);
  return true;
}

export function scheduleRefresh(expiresIn: number, refreshFn: () => Promise<string | null>, accountId?: string): void {
  if (accountId) {
    const existing = refreshTimers.get(accountId);
    if (existing) clearTimeout(existing);
    const refreshAt = Math.max((expiresIn - 60) * 1000, 10_000);
    refreshTimers.set(accountId, setTimeout(() => {
      refreshFn().catch((err) => {
        debug.error(`Scheduled token refresh failed for ${accountId}:`, err);
      });
    }, refreshAt));
  } else {
    if (refreshTimer) clearTimeout(refreshTimer);
    const refreshAt = Math.max((expiresIn - 60) * 1000, 10_000);
    refreshTimer = setTimeout(() => {
      refreshFn().catch((err) => {
        debug.error('Scheduled token refresh failed:', err);
      });
    }, refreshAt);
  }
}

export function clearRefreshTimer(accountId?: string): void {
  if (accountId) {
    const timer = refreshTimers.get(accountId);
    if (timer) {
      clearTimeout(timer);
      refreshTimers.delete(accountId);
    }
    refreshPromises.delete(accountId);
    resetRefreshBackoff(accountId);
  } else {
    if (refreshTimer) {
      clearTimeout(refreshTimer);
      refreshTimer = null;
    }
    resetRefreshBackoff();
    refreshPromises.delete(GLOBAL_REFRESH);
  }
}

export function clearAllRefreshTimers(): void {
  if (refreshTimer) { clearTimeout(refreshTimer); refreshTimer = null; }
  for (const timer of refreshTimers.values()) clearTimeout(timer);
  refreshTimers.clear();
  refreshPromises.clear();
  refreshFailureCounts.clear();
  permanentRefreshFailureCounts.clear();
}
