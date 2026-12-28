/**
 * What one account's synced settings may hold on the server. A save is
 * merged into what is stored (templates, calendar subscriptions, plugin
 * settings), so the limits are on the merged result, not on the request.
 */

type Settings = Record<string, unknown>;

/** Largest settings blob stored per account (templates and signatures included). */
export const SETTINGS_MAX_BYTES = 2 * 1024 * 1024;
export const MAX_SYNCED_TEMPLATES = 500;
export const MAX_SYNCED_SUBSCRIPTIONS = 200;
/** Deletions remembered, of each kind; the newest stay. */
export const MAX_SYNCED_TOMBSTONES = 2000;
/**
 * A deletion dated further ahead than this counts as made now, so its 90
 * days end. Less is a device's clock running fast: moving that date could
 * put it before the deleted entry's own last edit and bring the entry back.
 */
const CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

const LISTS = { templates: MAX_SYNCED_TEMPLATES, icalSubscriptions: MAX_SYNCED_SUBSCRIPTIONS } as const;
const TOMBSTONES = ['deletedTemplateIds', 'deletedSubscriptionIds'] as const;

export class SettingsTooLargeError extends Error {
  constructor() {
    super('Settings are too large');
    this.name = 'SettingsTooLargeError';
  }
}

export function settingsBytes(settings: Settings | null): number {
  return settings ? Buffer.byteLength(JSON.stringify(settings)) : 0;
}

const count = (settings: Settings | null, field: string): number => {
  const list = settings?.[field];
  return Array.isArray(list) ? list.length : 0;
};

function boundTombstones(value: unknown, now: number): Record<string, string> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {};
  const entries: { id: string; at: string; time: number }[] = [];
  for (const [id, at] of Object.entries(value)) {
    const time = typeof at === 'string' ? Date.parse(at) : NaN;
    if (Number.isNaN(time)) continue;
    entries.push(time > now + CLOCK_SKEW_MS ? { id, at: new Date(now).toISOString(), time: now } : { id, at, time });
  }
  const kept = entries.length > MAX_SYNCED_TOMBSTONES
    ? entries.sort((a, b) => b.time - a.time).slice(0, MAX_SYNCED_TOMBSTONES)
    : entries;
  return Object.fromEntries(kept.map(({ id, at }) => [id, at]));
}

/**
 * `merged` as it may be stored over `stored`. Throws SettingsTooLargeError
 * when it is over a limit; an account that already was over it may save
 * whatever makes it no bigger, so it can get back under.
 */
export function boundStoredSettings(stored: Settings | null, merged: Settings, now = Date.now()): Settings {
  const out = { ...merged };
  for (const field of TOMBSTONES) {
    if (Object.hasOwn(out, field)) out[field] = boundTombstones(out[field], now);
  }
  for (const [field, max] of Object.entries(LISTS)) {
    const entries = count(out, field);
    if (entries > max && entries > count(stored, field)) throw new SettingsTooLargeError();
  }
  const bytes = settingsBytes(out);
  if (bytes > SETTINGS_MAX_BYTES && bytes > settingsBytes(stored)) throw new SettingsTooLargeError();
  return out;
}
