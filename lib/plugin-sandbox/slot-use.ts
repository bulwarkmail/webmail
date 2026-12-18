// Which plugin slots this browser's user saw in their last sessions, so
// frames are started ahead of need (prewarm.ts) only for slots they use: a
// reader banner of a plugin whose banner they never get isn't booted at idle
// on every page load.
//
// One record in localStorage (`plugin-slot-use`): per plugin, slot and kind of
// place (device type), the number of the last page load the slot drew
// something in. Page loads are counted in `plugin-session-seq`. No account
// data, only plugin ids and slot names. A plugin's entries go with its other
// remembered data (forgetSlotUse).

const USE_KEY = 'plugin-slot-use';
const SEQ_KEY = 'plugin-session-seq';
/** A slot counts as used when it drew something in one of the last this many page loads. */
export const RECENT_SESSIONS = 3;
/** Entries kept at most; the oldest go first. */
const MAX_ENTRIES = 200;

let session: number | null = null;
const notedThisSession = new Set<string>();

function currentSession(): number {
  if (session !== null) return session;
  let last = 0;
  try { last = Number(localStorage.getItem(SEQ_KEY)) || 0; } catch { /* storage blocked */ }
  session = last + 1;
  try { localStorage.setItem(SEQ_KEY, String(session)); } catch { /* storage blocked */ }
  return session;
}

function read(): Record<string, number> {
  try {
    const raw = localStorage.getItem(USE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as Record<string, number> : {};
  } catch {
    return {};
  }
}

const keyOf = (pluginId: string, slot: string, kind: string) => `${pluginId}|${slot}|${kind}`;

/** The slot drew something on this page load. Written once per slot and page load. */
export function noteSlotUsed(pluginId: string, slot: string, kind: string): void {
  if (typeof localStorage === 'undefined') return;
  const key = keyOf(pluginId, slot, kind);
  if (notedThisSession.has(key)) return;
  notedThisSession.add(key);
  const record = read();
  delete record[key];
  record[key] = currentSession();
  const keys = Object.keys(record);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_ENTRIES))) delete record[old];
  try { localStorage.setItem(USE_KEY, JSON.stringify(record)); } catch { /* storage full or blocked */ }
}

/** Whether the slot drew something in one of the last RECENT_SESSIONS page loads before this one. */
export function slotUsedRecently(pluginId: string, slot: string, kind: string): boolean {
  if (typeof localStorage === 'undefined') return false;
  // Counted first: a page load that asks counts as one, whatever it finds.
  const now = currentSession();
  const seen = read()[keyOf(pluginId, slot, kind)];
  return typeof seen === 'number' && now - seen <= RECENT_SESSIONS;
}

/** Forget a plugin's entries (it was removed). */
export function forgetSlotUse(pluginId: string): void {
  if (typeof localStorage === 'undefined') return;
  const record = read();
  let changed = false;
  for (const key of Object.keys(record)) {
    if (key.startsWith(`${pluginId}|`)) { delete record[key]; changed = true; }
  }
  if (changed) try { localStorage.setItem(USE_KEY, JSON.stringify(record)); } catch { /* ignore */ }
}

/** For tests. */
export function resetSlotUseSession(): void {
  session = null;
  notedThisSession.clear();
}
