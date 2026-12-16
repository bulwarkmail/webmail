// What a plugin's shouldShow said the last few times for a slot, per kind of
// place (the layout's device type). A slot whose plugin said yes every time
// lately starts its frame while the plugin is still being asked, with its
// place reserved and the frame hidden until the answer: the round trip to the
// plugin's background frame (200 ms on a desktop, over a second on a busy
// phone) no longer comes before the frame's own start.
//
// Kept per plugin in localStorage (`plugin-should-show:<id>`) for the bundle
// hash it was seen with, next to the remembered heights. Only yes and no are
// stored, nothing about the message. Removed with the plugin (loader.ts
// forgetSlotOffers).

const PREFIX = 'plugin-should-show:';
/** Answers kept per slot and kind. */
export const SHOULD_SHOW_HISTORY = 3;
/** Answers needed before a yes is counted on. */
export const SHOULD_SHOW_TRUSTED_AFTER = 2;
/** Slots kept per plugin. */
const MAX_ENTRIES = 32;

interface Record_ {
  hash: string;
  /** `<slot>|<kind>` → answers, oldest first, as 'y' and 'n'. */
  answers: Record<string, string>;
}

function read(pluginId: string, hash: string): Record_ | null {
  try {
    const raw = localStorage.getItem(PREFIX + pluginId);
    if (!raw) return null;
    const rec = JSON.parse(raw) as Partial<Record_>;
    if (rec.hash !== hash || !rec.answers || typeof rec.answers !== 'object') return null;
    return { hash, answers: rec.answers };
  } catch {
    return null;
  }
}

/** Whether the plugin said yes the last times (at least SHOULD_SHOW_TRUSTED_AFTER of them, all yes). */
export function likelyShown(pluginId: string, hash: string | undefined, slot: string, kind: string): boolean {
  if (!hash || typeof localStorage === 'undefined') return false;
  const seen = read(pluginId, hash)?.answers[`${slot}|${kind}`];
  return typeof seen === 'string' && seen.length >= SHOULD_SHOW_TRUSTED_AFTER && /^y+$/.test(seen);
}

/** Whether the plugin said no the last times (at least SHOULD_SHOW_TRUSTED_AFTER of them, all no). */
export function likelyHidden(pluginId: string, hash: string | undefined, slot: string, kind: string): boolean {
  if (!hash || typeof localStorage === 'undefined') return false;
  const seen = read(pluginId, hash)?.answers[`${slot}|${kind}`];
  return typeof seen === 'string' && seen.length >= SHOULD_SHOW_TRUSTED_AFTER && /^n+$/.test(seen);
}

/** Note what the plugin said. */
export function rememberShouldShow(pluginId: string, hash: string | undefined, slot: string, kind: string, shown: boolean): void {
  if (!hash || typeof localStorage === 'undefined') return;
  const rec = read(pluginId, hash) ?? { hash, answers: {} };
  const key = `${slot}|${kind}`;
  const before = typeof rec.answers[key] === 'string' ? rec.answers[key] : '';
  const next = (before + (shown ? 'y' : 'n')).slice(-SHOULD_SHOW_HISTORY);
  if (next === before) return;
  delete rec.answers[key];
  rec.answers[key] = next;
  const keys = Object.keys(rec.answers);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete rec.answers[old];
  try {
    localStorage.setItem(PREFIX + pluginId, JSON.stringify(rec));
  } catch {
    // Storage blocked or full: the slot just waits for the answer.
  }
}

/** Forget a plugin's answers (it was removed). */
export function forgetShouldShow(pluginId: string): void {
  try { localStorage.removeItem(PREFIX + pluginId); } catch { /* ignore */ }
}
