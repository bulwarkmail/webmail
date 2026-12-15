import { logger } from '@/lib/logger';
import {
  disabledByEnv, effectiveEndpoint, freshStatus, getCurrentVersion, isStatusStale, loadState, saveState,
  updateState, withVersionStatus,
} from './state';
import { isSharedMode } from '@/lib/shared-store';
import { fetchStatus } from './fetcher';
import type { UpdateStatus } from './types';
import { isNoThirdPartyTrafficOn } from '@/lib/admin/third-party-mode';
import { delayUntilSlot, jitteredDelay, persistedScheduler } from '@/lib/server/persisted-scheduler';
import { errorMessage } from '@/lib/error-message';

const HOUR_MS = 60 * 60 * 1000;
const JITTER_MS = 5 * 60 * 1000;       // ± 5 min, keeps containers from syncing
const FIRST_DELAY_MS = 30 * 1000;       // first check ~30s after boot
const FAILURE_BACKOFF_MS = 15 * 60 * 1000; // after a failed fetch, retry in 15 min

const scheduler = persistedScheduler({
  timerKey: 'bulwark.versionCheck.timer',
  label: 'version-check',
  tick: (_slot, generation) => tick(generation),
  storeSlot: (at) => updateState((state) => { state.nextScheduledAt = at; }),
});

/** What checkOnce reports while NO_THIRD_PARTY_TRAFFIC is on. */
export const NO_THIRD_PARTY_ERROR = 'off: no third-party traffic';

export async function checkOnce(opts?: { reason?: string }): Promise<{
  ok: boolean;
  status?: UpdateStatus;
  error?: string;
}> {
  if (disabledByEnv()) return { ok: false, error: 'disabled by env' };
  if (await isNoThirdPartyTrafficOn()) return { ok: false, error: NO_THIRD_PARTY_ERROR };

  const state = await loadState();
  const endpoint = effectiveEndpoint(state);
  if (!endpoint) return { ok: false, error: 'endpoint blank' };

  const current = getCurrentVersion();
  if (!current) return { ok: false, error: 'current version unset' };

  const now = new Date().toISOString();
  const result = await fetchStatus(endpoint, current);

  const shared = isSharedMode();
  await updateState((next) => {
    next.lastCheckedAt = now;
    if (result.ok) {
      next.lastSuccessAt = now;
      next.status = result.status;
      if (shared) next.statuses = withVersionStatus(next.statuses, result.status);
    }
  });

  logger.info('version-check: ran', {
    ok: result.ok,
    severity: result.ok ? result.status.severity : null,
    reason: opts?.reason ?? 'scheduled',
  });

  if (result.ok) return { ok: true, status: result.status };
  return { ok: false, error: result.error };
}

async function tick(generation: number): Promise<void> {
  const result = await checkOnce({ reason: 'scheduled' }).catch((err: unknown) => ({
    ok: false as const, error: errorMessage(err),
  }));
  // The scheduler keeps running while third-party traffic is off, so turning
  // the switch off at runtime resumes the checks; checkOnce skips meanwhile.
  const skipped = result.error === NO_THIRD_PARTY_ERROR;
  const delay = result.ok || skipped ? jitteredDelay(HOUR_MS, JITTER_MS) : FAILURE_BACKOFF_MS;
  await scheduler.schedule(delay, generation);
}

// Run by the scheduler leader (lib/scheduler-leader.ts). Idempotent - safe
// to call from instrumentation hot-reload in dev.
export async function startScheduler(): Promise<void> {
  const generation = scheduler.generation();
  if (disabledByEnv()) {
    logger.info('version-check: scheduler not started (disabled by env)');
    return;
  }
  const state = await loadState();
  if (!effectiveEndpoint(state)) {
    logger.info('version-check: scheduler not started (no endpoint)');
    return;
  }
  // State carried over from a previous build: the cached status is about a
  // version we no longer run, and its schedule would keep that stale answer
  // (e.g. "update available" for the version we just upgraded from) on screen
  // for up to an hour. Drop it and check promptly instead (#913).
  // With a shared store, replicas on another version may still be serving
  // that status: keep it, and only check promptly when there is none for
  // this version yet.
  const shared = isSharedMode();
  const stale = shared ? !freshStatus(state) && state.status !== null : isStatusStale(state.status);
  if (stale && !shared) {
    logger.info('version-check: discarding status from a previous version', {
      cached: state.status?.current ?? null,
      running: getCurrentVersion(),
    });
    state.status = null;
    state.nextScheduledAt = null;
    await saveState(state);
  }

  // If a previous schedule was still in the future, honor it (don't blast on
  // every restart).
  const delay = delayUntilSlot(stale ? null : state.nextScheduledAt, FIRST_DELAY_MS, HOUR_MS + JITTER_MS);
  await scheduler.schedule(delay, generation);
  logger.info('version-check: scheduler started', { nextInMs: delay });
}

export async function stopScheduler(): Promise<void> {
  scheduler.stop();
}
