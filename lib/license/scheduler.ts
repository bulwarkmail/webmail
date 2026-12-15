import { logger } from '@/lib/logger';
import { loadState, updateState } from './state';
import { NO_LICENSE_ERROR, SYNC_OFF_ERROR, syncOnce } from './manage';
import { delayUntilSlot, jitteredDelay, persistedScheduler } from '@/lib/server/persisted-scheduler';
import { errorMessage } from '@/lib/error-message';

const DAY_MS = 24 * 60 * 60 * 1000;
const JITTER_MS = 2 * 60 * 60 * 1000;      // ± 2 hours, so instances don't all call at once
const FIRST_DELAY_MS = 5 * 60 * 1000;      // a sync that is due goes out 5 minutes after boot
const FAILURE_BACKOFF_MS = 60 * 60 * 1000; // after a failed sync, try again in an hour

const scheduler = persistedScheduler({
  timerKey: 'bulwark.license.timer',
  label: 'license',
  tick: (_slot, generation) => tick(generation),
  storeSlot: (at) => updateState((state) => { state.nextScheduledAt = at; }),
});

async function tick(generation: number): Promise<void> {
  const result = await syncOnce({ reason: 'scheduled' }).catch((err: unknown) => ({
    ok: false as const, error: errorMessage(err),
  }));
  // The timer keeps running without a licence and while sync is off, so
  // installing one or switching sync on needs no restart: the next tick syncs.
  const idle = result.error === NO_LICENSE_ERROR || result.error === SYNC_OFF_ERROR;
  await scheduler.schedule(result.ok || idle ? jitteredDelay(DAY_MS, JITTER_MS) : FAILURE_BACKOFF_MS, generation);
}

// Run by the scheduler leader (lib/scheduler-leader.ts). Idempotent.
export async function startScheduler(): Promise<void> {
  const generation = scheduler.generation();
  const state = await loadState();
  const delay = delayUntilSlot(state.nextScheduledAt, FIRST_DELAY_MS, DAY_MS + JITTER_MS);
  await scheduler.schedule(delay, generation);
  logger.info('license: scheduler started', { nextInMs: delay, licensed: !!state.license });
}

export async function stopScheduler(): Promise<void> {
  scheduler.stop();
}
