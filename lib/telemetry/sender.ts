import { logger } from '@/lib/logger';
import { isSharedMode } from '@/lib/shared-store';
import { announceChange } from '@/lib/shared-store/changes';
import {
  effectiveConsent, endpointEnabled, loadState, loadStateVersioned, saveStateIfUnchanged, telemetryEndpoint, updateState,
} from './state';
import { buildPayload } from './payload';
import { fetchTelemetryTarget, resolveEndpointAllowed } from './endpoint-guard';
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { DESKTOP_RETRY_MS, desktopCatchUpMs } from '@/lib/desktop/desktop-telemetry';
import { delayUntilSlot, jitteredDelay, persistedScheduler } from '@/lib/server/persisted-scheduler';

const DAY_MS = 24 * 60 * 60 * 1000;
const JITTER_MS = 2 * 60 * 60 * 1000; // ± 2 hours
const FIRST_DELAY_MS = 60 * 60 * 1000;  // 1 hour after consent
/** A send this long before a scheduled slot already counts for that slot. */
const SLOT_SLACK_MS = 60 * 1000;
/**
 * With a shared store, a scheduled heartbeat this recent means the day's is
 * done. A new leader computes its own slot when the old one stalled past its
 * slot or died before storing the next one, so the slot alone can't tell.
 */
const SCHEDULED_GAP_MS = 20 * 60 * 60 * 1000;

const scheduler = persistedScheduler({
  timerKey: 'bulwark.telemetry.timer',
  label: 'telemetry',
  tick,
  storeSlot: (at) => updateState((state) => { state.nextScheduledAt = at; }),
});

type Claim =
  | { claimed: true; previous: string | null; previousScheduled: string | null | undefined; at: string; shared: boolean }
  | { claimed: false };

/**
 * Take the scheduled send for `slot` (its nextScheduledAt): set lastSentAt
 * with a compare-and-set on the state, unless a send at or after the slot is
 * already recorded. Of two leaders firing for one slot (a handover after a
 * long pause), only one gets it.
 */
async function claimSlot(slot: string): Promise<Claim> {
  const slotMs = new Date(slot).getTime();
  const shared = isSharedMode();
  for (let attempt = 0; attempt < 5; attempt++) {
    const { state, version } = await loadStateVersioned();
    if (version === null) return { claimed: false };
    const last = state.lastSentAt ? new Date(state.lastSentAt).getTime() : NaN;
    if (!Number.isNaN(last) && last >= slotMs - SLOT_SLACK_MS) return { claimed: false };
    if (shared && state.lastScheduledSentAt) {
      const scheduled = new Date(state.lastScheduledSentAt).getTime();
      if (!Number.isNaN(scheduled) && Date.now() - scheduled < SCHEDULED_GAP_MS) return { claimed: false };
    }
    const at = new Date().toISOString();
    const next = shared ? { ...state, lastSentAt: at, lastScheduledSentAt: at } : { ...state, lastSentAt: at };
    if (await saveStateIfUnchanged(next, version)) {
      return { claimed: true, previous: state.lastSentAt, previousScheduled: state.lastScheduledSentAt, at, shared };
    }
  }
  return { claimed: false };
}

/** Give a claimed slot back after a failed send, unless another send landed meanwhile. */
async function releaseSlot(claim: Extract<Claim, { claimed: true }>): Promise<void> {
  await updateState((state) => {
    if (state.lastSentAt === claim.at) state.lastSentAt = claim.previous;
    if (claim.shared && state.lastScheduledSentAt === claim.at) state.lastScheduledSentAt = claim.previousScheduled ?? null;
  }).catch(() => {});
}

/**
 * Send one heartbeat. A scheduled send passes its `slot` and is skipped
 * when another replica already sent for it; the admin's "send now" passes
 * none and always sends.
 */
export async function sendOnce(opts?: { reason?: string; slot?: string }): Promise<{
  ok: boolean;
  status?: number;
  error?: string;
}> {
  // effectiveConsent() is off in the no-third-party mode, so this also stops
  // a manual "send now" before any request (#903).
  const { consent, source, state } = await effectiveConsent();
  if (consent !== 'on') return { ok: false, error: `consent ${consent} (source ${source})` };
  // A cleared collector URL is stored as '' and switches sending off; only a
  // state file without the field at all gets the project's collector.
  const endpoint = telemetryEndpoint(state);
  if (!endpointEnabled(endpoint)) return { ok: false, error: 'endpoint blank' };

  // Re-check at fetch time: defeats DNS rebinding, and catches the case
  // where state.json was edited out-of-band to bypass the admin API.
  const guard = await resolveEndpointAllowed(endpoint);
  if (!guard.ok) {
    logger.warn('telemetry: endpoint blocked', { reason: guard.reason });
    return { ok: false, error: `endpoint blocked: ${guard.reason}` };
  }

  let claim: Claim | null = null;
  if (opts?.slot) {
    claim = await claimSlot(opts.slot);
    if (!claim.claimed) {
      logger.info('telemetry: heartbeat skipped, already sent for this slot', { slot: opts.slot });
      return { ok: false, error: 'already sent' };
    }
  }

  try {
    // Inside the try: a payload that can't be built (store down) gives the
    // claimed slot back instead of losing the day's heartbeat.
    const payload = await buildPayload();
    // Never follows redirects: the endpoint guard only vetted the URL we
    // were given, so a 3xx to an internal host would bypass it.
    const res = await fetchTelemetryTarget(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(5000),
    });
    const ok = res.ok;
    if (ok && !claim) {
      const at = new Date().toISOString();
      await updateState((next) => { next.lastSentAt = at; });
    }
    if (!ok && claim?.claimed) await releaseSlot(claim);
    logger.info('telemetry: heartbeat', {
      ok, status: res.status, reason: opts?.reason ?? 'scheduled',
    });
    return { ok, status: res.status };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    logger.warn('telemetry: heartbeat failed', { error: msg });
    if (claim?.claimed) await releaseSlot(claim);
    return { ok: false, error: msg };
  }
}

async function tick(slot: string, generation: number): Promise<void> {
  let failed = false;
  try {
    const result = await sendOnce({ reason: 'scheduled', slot });
    // A 4xx says the collector won't take this, and an hour from now it still won't.
    const refused = result.status !== undefined && result.status >= 400 && result.status < 500 && result.status !== 429;
    failed = !result.ok && result.error !== 'already sent' && !refused;
  } catch (err) {
    failed = true;
    logger.warn('telemetry: heartbeat failed', { error: err instanceof Error ? err.message : String(err) });
  }
  // A laptop that woke up offline shouldn't lose the day.
  await scheduler.schedule(IS_DESKTOP_BUILD && failed ? DESKTOP_RETRY_MS : jitteredDelay(DAY_MS, JITTER_MS), generation);
}

// Run by the scheduler leader (lib/scheduler-leader.ts). Idempotent.
export async function startScheduler(): Promise<void> {
  const generation = scheduler.generation();
  const { consent } = await effectiveConsent();
  if (consent !== 'on') {
    logger.info('telemetry: scheduler not started', { consent });
    return;
  }
  const state = await loadState();
  const endpoint = telemetryEndpoint(state);
  if (!endpointEnabled(endpoint)) {
    logger.info('telemetry: scheduler not started', { consent, endpoint: 'blank' });
    return;
  }
  // If we have a next-scheduled time in the future use it; otherwise schedule
  // FIRST_DELAY_MS out. This means after a restart we don't fire immediately.
  // A desktop app isn't a server: quit within the hour on every start, and it would
  // never send. So what's due goes out soon after a start, at a random delay.
  const delay = delayUntilSlot(state.nextScheduledAt, IS_DESKTOP_BUILD ? desktopCatchUpMs() : FIRST_DELAY_MS, DAY_MS + JITTER_MS);
  await scheduler.schedule(delay, generation);
  logger.info('telemetry: scheduler started', {
    nextInMs: delay,
    endpoint,
  });
}

export async function stopScheduler(): Promise<void> {
  scheduler.stop();
}

// Called when consent flips on/off or the collector URL changes via the UI.
// The replica that runs the jobs (any replica's change reaches it) restarts
// the timer from the stored state; in local mode that is this process, at once.
export async function reschedule(): Promise<void> {
  await announceChange('telemetry');
}
