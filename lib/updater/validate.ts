/**
 * Checks for the updater files, on both sides of the contract: what the
 * agent wrote under `out/` (another program, so nothing is trusted until it
 * passed here) and the settings an admin sends before they go to `in/`.
 * No Node imports: the admin page checks a window with the same rules.
 */

import {
  UPDATER_ACTIONS, UPDATER_CHANNELS,
  type UpdaterAction, type UpdaterAvailable, type UpdaterChannel, type UpdaterHeartbeat, type UpdaterRun,
  type UpdaterSettings, type UpdaterStatus,
} from './types';

export const LOG_ID_PATTERN = /^[0-9]{8}T[0-9]{6}Z-[a-z-]+$/;
export const TIMEZONE_PATTERN = /^[A-Za-z0-9_+/-]{1,64}$/;
const TIME_PATTERN = /^([01][0-9]|2[0-3]):([0-5][0-9])$/;
const CODE_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;
const STATE_PATTERN = /^[a-z][a-z-]{0,31}$/;
/** The agent takes versions of up to 94 characters (a pre-release part of 64). */
const VERSION_PATTERN = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,127}$/;
const DIGEST_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;

export const WINDOW_MIN_MINUTES = 30;
export const WINDOW_MAX_MINUTES = 23 * 60;
export const MAX_HISTORY = 50;
/** The longest advisory text the agent passes on, in bytes; in UTF-16 units it is never longer. */
export const MAX_ADVISORY = 2048;

type Raw = Record<string, unknown>;

function isObject(v: unknown): v is Raw {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function isSeq(v: unknown): v is number {
  return typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
}

/**
 * A sequence number the agent reports. Agent 1.25.0 also takes ones above
 * what a JavaScript number counts to exactly; those read as the highest one,
 * which nothing can follow (see nextSeq in files.ts).
 */
function parseSeq(v: unknown): number | null {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < 0) return null;
  return Math.min(v, Number.MAX_SAFE_INTEGER);
}

function isTime(v: unknown): v is string {
  return typeof v === 'string' && v.length <= 64 && Number.isFinite(Date.parse(v));
}

function nullableTime(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  return isTime(v) ? v : undefined;
}

function isVersion(v: unknown): v is string {
  return typeof v === 'string' && VERSION_PATTERN.test(v);
}

function nullableVersion(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  return isVersion(v) ? v : undefined;
}

function nullableDigest(v: unknown): string | null | undefined {
  if (v === null || v === undefined || v === '') return null;
  return typeof v === 'string' && DIGEST_PATTERN.test(v) ? v : undefined;
}

function nullableCode(v: unknown): string | null | undefined {
  if (v === null || v === undefined) return null;
  return typeof v === 'string' && CODE_PATTERN.test(v) ? v : undefined;
}

function minutesOf(time: string): number {
  const m = TIME_PATTERN.exec(time)!;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** Length of a window in minutes, wrapping past midnight; null when a time is malformed. */
export function windowMinutes(start: string, end: string): number | null {
  if (!TIME_PATTERN.test(start) || !TIME_PATTERN.test(end)) return null;
  return (minutesOf(end) - minutesOf(start) + 24 * 60) % (24 * 60);
}

/** A time zone the agent accepts: "local" or an IANA name this runtime knows. */
export function isValidTimezone(tz: unknown, { checkKnown = true } = {}): tz is string {
  if (tz === 'local') return true;
  if (typeof tz !== 'string' || !TIMEZONE_PATTERN.test(tz)) return false;
  if (!checkKnown) return true;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

const SETTINGS_KEYS = ['channel', 'window', 'timezone', 'securityImmediately', 'osUpdates', 'osReboot'] as const;

/**
 * Settings an admin sent, checked against the contract: every field, no
 * other field, a window of 30 min to 23 h. The error says which field.
 */
export function validateSettingsInput(raw: unknown): { ok: true; settings: UpdaterSettings } | { ok: false; error: string } {
  if (!isObject(raw)) return { ok: false, error: 'settings must be an object' };
  for (const key of Object.keys(raw)) {
    if (!(SETTINGS_KEYS as readonly string[]).includes(key)) return { ok: false, error: `unknown field: ${key}` };
  }
  if (!(UPDATER_CHANNELS as readonly unknown[]).includes(raw.channel)) {
    return { ok: false, error: 'channel must be stable, beta or off' };
  }
  const window = raw.window;
  if (!isObject(window) || Object.keys(window).some((k) => k !== 'start' && k !== 'end')) {
    return { ok: false, error: 'window must be { start, end }' };
  }
  if (typeof window.start !== 'string' || typeof window.end !== 'string') {
    return { ok: false, error: 'window start and end must be HH:MM' };
  }
  const length = windowMinutes(window.start, window.end);
  if (length === null) return { ok: false, error: 'window start and end must be HH:MM' };
  if (length < WINDOW_MIN_MINUTES || length > WINDOW_MAX_MINUTES) {
    return { ok: false, error: 'the maintenance window must be between 30 minutes and 23 hours long' };
  }
  if (!isValidTimezone(raw.timezone)) return { ok: false, error: 'timezone must be "local" or a known IANA time zone' };
  for (const key of ['securityImmediately', 'osUpdates', 'osReboot'] as const) {
    if (typeof raw[key] !== 'boolean') return { ok: false, error: `${key} must be true or false` };
  }
  return {
    ok: true,
    settings: {
      channel: raw.channel as UpdaterChannel,
      window: { start: window.start, end: window.end },
      timezone: raw.timezone as string,
      securityImmediately: raw.securityImmediately as boolean,
      osUpdates: raw.osUpdates as boolean,
      osReboot: raw.osReboot as boolean,
    },
  };
}

export function isUpdaterAction(v: unknown): v is UpdaterAction {
  return (UPDATER_ACTIONS as readonly unknown[]).includes(v);
}

/** Settings as the agent reports them; a zone this runtime doesn't know still reads. */
function parseSettings(raw: unknown): UpdaterSettings | null {
  if (!isObject(raw) || !isObject(raw.window)) return null;
  if (!(UPDATER_CHANNELS as readonly unknown[]).includes(raw.channel)) return null;
  const { start, end } = raw.window;
  if (typeof start !== 'string' || typeof end !== 'string' || windowMinutes(start, end) === null) return null;
  if (!isValidTimezone(raw.timezone, { checkKnown: false })) return null;
  if (typeof raw.securityImmediately !== 'boolean' || typeof raw.osUpdates !== 'boolean' || typeof raw.osReboot !== 'boolean') return null;
  return {
    channel: raw.channel as UpdaterChannel,
    window: { start, end },
    timezone: raw.timezone as string,
    securityImmediately: raw.securityImmediately,
    osUpdates: raw.osUpdates,
    osReboot: raw.osReboot,
  };
}

export function parseRun(raw: unknown): UpdaterRun | null {
  if (!isObject(raw)) return null;
  if (typeof raw.id !== 'string' || !LOG_ID_PATTERN.test(raw.id)) return null;
  if (typeof raw.action !== 'string' || !STATE_PATTERN.test(raw.action)) return null;
  if (typeof raw.result !== 'string' || !STATE_PATTERN.test(raw.result)) return null;
  const from = nullableVersion(raw.from);
  const to = nullableVersion(raw.to);
  const reason = nullableCode(raw.reason);
  const finishedAt = nullableTime(raw.finishedAt);
  if (from === undefined || to === undefined || reason === undefined || finishedAt === undefined) return null;
  if (!isTime(raw.startedAt)) return null;
  const dataRestored = parseDataRestored(raw.dataRestored);
  if (dataRestored === undefined) return null;
  return { id: raw.id, action: raw.action, from, to, result: raw.result, reason, startedAt: raw.startedAt, finishedAt, dataRestored };
}

function parseDataRestored(raw: unknown): UpdaterRun['dataRestored'] | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw) || typeof raw.backup !== 'string' || !LOG_ID_PATTERN.test(raw.backup)) return undefined;
  if (!isTime(raw.from) || !isTime(raw.until)) return undefined;
  return { backup: raw.backup, from: raw.from, until: raw.until };
}

function parseAvailable(raw: unknown): UpdaterAvailable | null | undefined {
  if (raw === null || raw === undefined) return null;
  if (!isObject(raw) || !isVersion(raw.version)) return undefined;
  if (raw.severity !== 'normal' && raw.severity !== 'security') return undefined;
  const text = raw.advisory ?? null;
  if (text !== null && typeof text !== 'string') return undefined;
  // A text that is too long costs only the text, not the update it is about.
  const advisory = text !== null && text.length <= MAX_ADVISORY ? text : null;
  const releasedAt = nullableTime(raw.releasedAt);
  const autoInstallAt = nullableTime(raw.autoInstallAt);
  if (releasedAt === undefined || autoInstallAt === undefined) return undefined;
  if (typeof raw.held !== 'boolean') return undefined;
  return { version: raw.version, severity: raw.severity, advisory, releasedAt, autoInstallAt, held: raw.held };
}

/** out/status.json, or null when anything in it is malformed. */
export function parseStatus(raw: unknown): UpdaterStatus | null {
  if (!isObject(raw) || raw.schema !== 1) return null;
  if (!isVersion(raw.agentVersion)) return null;
  if (typeof raw.state !== 'string' || !STATE_PATTERN.test(raw.state)) return null;
  const settings = parseSettings(raw.settings);
  if (!settings) return null;
  const settingsSeq = parseSeq(raw.settingsSeq);
  const requestSeq = parseSeq(raw.requestSeq);
  if (settingsSeq === null || requestSeq === null) return null;
  const settingsError = nullableCode(raw.settingsError);
  const requestError = nullableCode(raw.requestError);
  if (settingsError === undefined || requestError === undefined) return null;

  if (!isObject(raw.current) || !isVersion(raw.current.version)) return null;
  const currentDigest = nullableDigest(raw.current.digest);
  const since = nullableTime(raw.current.since);
  if (currentDigest === undefined || since === undefined) return null;

  let previous: UpdaterStatus['previous'] = null;
  if (raw.previous !== null && raw.previous !== undefined) {
    if (!isObject(raw.previous) || !isVersion(raw.previous.version)) return null;
    const digest = nullableDigest(raw.previous.digest);
    if (digest === undefined) return null;
    previous = { version: raw.previous.version, digest };
  }

  const available = parseAvailable(raw.available);
  if (available === undefined) return null;
  const nextRun = nullableTime(raw.nextRun);
  if (nextRun === undefined) return null;
  if (typeof raw.rebootPending !== 'boolean') return null;

  let last: UpdaterRun | null = null;
  if (raw.last !== null && raw.last !== undefined) {
    last = parseRun(raw.last);
    if (!last) return null;
  }

  const skipped = Array.isArray(raw.skipped) ? raw.skipped.filter(isVersion).slice(0, 100) : [];
  const backups = Array.isArray(raw.backups)
    ? raw.backups.flatMap((b) => {
      if (!isObject(b) || typeof b.id !== 'string' || b.id.length > 128 || !isTime(b.at) || !isVersion(b.version) || !isSeq(b.bytes)) return [];
      return [{ id: b.id, at: b.at, version: b.version, bytes: b.bytes }];
    }).slice(0, 100)
    : [];

  return {
    schema: 1,
    agentVersion: raw.agentVersion,
    dev: raw.dev === true,
    state: raw.state,
    settings,
    settingsSeq,
    settingsError,
    requestSeq,
    requestError,
    current: { version: raw.current.version, digest: currentDigest, since },
    previous,
    available,
    nextRun,
    rebootPending: raw.rebootPending,
    last,
    skipped,
    backups,
  };
}

/** out/history.json: the runs that parse, newest first, at most 50. */
export function parseHistory(raw: unknown): UpdaterRun[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_HISTORY).flatMap((entry) => {
    const run = parseRun(entry);
    return run ? [run] : [];
  });
}

export function parseHeartbeat(raw: unknown): UpdaterHeartbeat | null {
  if (!isObject(raw) || raw.schema !== 1) return null;
  if (!isTime(raw.at) || !isVersion(raw.agentVersion)) return null;
  return { at: raw.at, agentVersion: raw.agentVersion };
}
