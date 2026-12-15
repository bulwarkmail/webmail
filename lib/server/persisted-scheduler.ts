import { logger } from '@/lib/logger';
import { errorMessage } from '@/lib/error-message';

/**
 * `generation` goes up on every stop. A start or a tick captures it and
 * arms a timer only while it is unchanged, so work still in flight when the
 * scheduler stops (this replica lost the lead) can't set a new timer
 * afterwards.
 */
interface TimerState { current: NodeJS.Timeout | null; generation: number }

export interface PersistedScheduler {
  /** The generation now. A start captures it before its first await. */
  generation(): number;
  /**
   * Run `tick` in `delayMs` and store when (the slot) through `storeSlot`.
   * Does nothing when the scheduler stopped since `generation`.
   */
  schedule(delayMs: number, generation: number): Promise<void>;
  stop(): void;
}

export interface PersistedSchedulerOptions {
  /** Symbol.for key of the timer on globalThis. */
  timerKey: string;
  /** Prefix of the log lines, e.g. 'telemetry'. */
  label: string;
  /** The scheduled work. `slot` is the time it was scheduled for. It schedules the next run itself. */
  tick: (slot: string, generation: number) => Promise<void>;
  /** Store the next slot (the state's nextScheduledAt), so a restart keeps it. */
  storeSlot: (at: string) => Promise<unknown>;
}

/**
 * A timer the scheduler leader (lib/scheduler-leader.ts) runs, whose next
 * slot is kept in stored state.
 *
 * On globalThis: Next loads a module once per bundle (instrumentation, each
 * route), and a reschedule or stop from a route must clear the timer the
 * instrumentation copy started, not a copy of its own.
 */
export function persistedScheduler(options: PersistedSchedulerOptions): PersistedScheduler {
  const { timerKey, label, tick, storeSlot } = options;
  const key = Symbol.for(timerKey);

  function timer(): TimerState {
    const g = globalThis as typeof globalThis & { [key: symbol]: TimerState | undefined };
    return (g[key] ??= { current: null, generation: 0 });
  }

  async function schedule(delayMs: number, generation: number): Promise<void> {
    const t = timer();
    if (t.generation !== generation) return; // stopped meanwhile
    if (t.current) clearTimeout(t.current);
    const at = new Date(Date.now() + delayMs).toISOString();
    // The timer first: a state write that fails (store down) must not end
    // the chain.
    t.current = setTimeout(() => { void tick(at, generation); }, delayMs);
    // Don't keep the process alive just for this.
    t.current.unref?.();
    try {
      await storeSlot(at);
    } catch (err) {
      logger.warn(`${label}: could not store the schedule`, { error: errorMessage(err) });
    }
  }

  function stop(): void {
    const t = timer();
    t.generation++;
    if (t.current) clearTimeout(t.current);
    t.current = null;
  }

  return { generation: () => timer().generation, schedule, stop };
}

/** `base` moved by up to `jitter` either way, and at least a minute. */
export function jitteredDelay(base: number, jitter: number): number {
  const j = (Math.random() * 2 - 1) * jitter;
  return Math.max(60_000, base + j);
}

/**
 * The delay until a stored slot still in the future, at most `cap` (so a
 * wildly-in-the-future timestamp can't silence the job); `fallback` when
 * there is none. After a restart the stored slot still counts, so restarts
 * don't add runs.
 */
export function delayUntilSlot(nextScheduledAt: string | null | undefined, fallback: number, cap: number): number {
  if (!nextScheduledAt) return fallback;
  const remaining = new Date(nextScheduledAt).getTime() - Date.now();
  return remaining > 0 ? Math.min(remaining, cap) : fallback;
}
