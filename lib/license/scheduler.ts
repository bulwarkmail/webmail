import { logger } from '@/lib/logger';
import { loadState, updateState } from './state';
import { NO_LICENSE_ERROR, SYNC_OFF_ERROR, syncOnce } from './manage';

const DAY_MS = 24 * 60 * 60 * 1000;
const JITTER_MS = 2 * 60 * 60 * 1000;      // ± 2 hours, so instances don't all call at once
const FIRST_DELAY_MS = 5 * 60 * 1000;      // a sync that is due goes out 5 minutes after boot
const FAILURE_BACKOFF_MS = 60 * 60 * 1000; // after a failed sync, try again in an hour

// On globalThis: Next loads this module once per bundle (instrumentation,
// each route), and a stop must clear the timer the instrumentation copy
// started, not a copy of its own.
const TIMER_KEY = Symbol.for('bulwark.license.timer');
/**
 * `generation` goes up on every stop. A start or a tick captures it and
 * arms a timer only while it is unchanged, so a sync still in flight when
 * the scheduler stops (this replica lost the lead) can't set a new timer
 * afterwards.
 */
interface TimerState { current: NodeJS.Timeout | null; generation: number }
function timer(): TimerState {
  const g = globalThis as typeof globalThis & { [TIMER_KEY]?: TimerState };
  return (g[TIMER_KEY] ??= { current: null, generation: 0 });
}

function jitteredDelay(base: number): number {
  const j = (Math.random() * 2 - 1) * JITTER_MS;
  return Math.max(60_000, base + j);
}

async function scheduleNext(delayMs: number, generation: number): Promise<void> {
  const t = timer();
  if (t.generation !== generation) return; // stopped meanwhile
  if (t.current) clearTimeout(t.current);
  const at = new Date(Date.now() + delayMs).toISOString();
  // The timer first: a state write that fails (store down) must not end the chain.
  t.current = setTimeout(() => { void tick(generation); }, delayMs);
  // Don't keep the process alive just for this.
  t.current.unref?.();
  try {
    await updateState((state) => { state.nextScheduledAt = at; });
  } catch (err) {
    logger.warn('license: could not store the schedule', { error: err instanceof Error ? err.message : String(err) });
  }
}

async function tick(generation: number): Promise<void> {
  const result = await syncOnce({ reason: 'scheduled' }).catch((err: unknown) => ({
    ok: false as const, error: err instanceof Error ? err.message : String(err),
  }));
  // The timer keeps running without a licence and while sync is off, so
  // installing one or switching sync on needs no restart: the next tick syncs.
  const idle = result.error === NO_LICENSE_ERROR || result.error === SYNC_OFF_ERROR;
  await scheduleNext(result.ok || idle ? jitteredDelay(DAY_MS) : FAILURE_BACKOFF_MS, generation);
}

// Run by the scheduler leader (lib/scheduler-leader.ts). Idempotent.
export async function startScheduler(): Promise<void> {
  const generation = timer().generation;
  const state = await loadState();
  // After a restart the stored slot still counts, so restarts don't add syncs.
  let delay = FIRST_DELAY_MS;
  if (state.nextScheduledAt) {
    const remaining = new Date(state.nextScheduledAt).getTime() - Date.now();
    if (remaining > 0) delay = Math.min(remaining, DAY_MS + JITTER_MS);
  }
  await scheduleNext(delay, generation);
  logger.info('license: scheduler started', { nextInMs: delay, licensed: !!state.license });
}

export async function stopScheduler(): Promise<void> {
  const t = timer();
  t.generation++;
  if (t.current) clearTimeout(t.current);
  t.current = null;
}
