// Which of its declared slots a plugin offers right now
// (api.ui.setOfferedSlots). A plugin declares every slot it may draw in
// (exports.slots, read once at start); a setting can then decide which of
// them it uses, e.g. calendar-agenda in the sidebar or in a side panel. The
// plugin narrows its offers to a subset at start and whenever the setting
// changes, and the host takes the other slots down and puts them back
// without a page reload. The subset is kept in this browser, so the next
// page load draws only those from the start.
//
// Narrowing only takes away: a slot the plugin didn't declare, or isn't
// allowed, never appears through it.

import { slotSpec } from '../plugin-slot-catalog';
import { SLOT_NARROWING_PREFIX } from './host-keys';

export const MAX_OFFERED_SLOTS = 60;

const listeners = new Set<() => void>();
const parsed = new Map<string, { raw: string; slots: ReadonlySet<string> }>();

function notify(): void {
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

export function subscribeSlotNarrowing(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The slots the plugin narrowed its offers to, or null when it offers all it declared. */
export function offeredSlotsOf(pluginId: string): ReadonlySet<string> | null {
  let raw: string | null = null;
  try { raw = localStorage.getItem(SLOT_NARROWING_PREFIX + pluginId); } catch { return null; }
  if (!raw) return null;
  const cached = parsed.get(pluginId);
  if (cached?.raw === raw) return cached.slots;
  try {
    const list: unknown = JSON.parse(raw);
    if (!Array.isArray(list)) return null;
    const slots = new Set(list.filter((s): s is string => typeof s === 'string'));
    parsed.set(pluginId, { raw, slots });
    return slots;
  } catch {
    return null;
  }
}

/** Whether the plugin offers `slot` now (it declared it; this only says whether it narrowed it away). */
export function offersNow(pluginId: string, slot: string): boolean {
  const slots = offeredSlotsOf(pluginId);
  return !slots || slots.has(slot);
}

/** `api.ui.setOfferedSlots(slots | null)`: null offers every declared slot again. */
export function setOfferedSlots(pluginId: string, value: unknown): void {
  let next: string[] | null;
  if (value === null || value === undefined) {
    next = null;
  } else {
    if (!Array.isArray(value)) throw new Error('ui.setOfferedSlots: pass a list of slot names or null');
    if (value.length > MAX_OFFERED_SLOTS) throw new Error(`ui.setOfferedSlots: at most ${MAX_OFFERED_SLOTS} slots`);
    for (const name of value) {
      if (typeof name !== 'string' || !slotSpec(name)) throw new Error(`ui.setOfferedSlots: "${String(name)}" is not a slot`);
    }
    next = [...new Set(value as string[])].sort();
  }
  const before = offeredSlotsOf(pluginId);
  const same = next === null ? before === null : !!before && before.size === next.length && next.every((s) => before.has(s));
  if (same) return;
  try {
    if (next === null) localStorage.removeItem(SLOT_NARROWING_PREFIX + pluginId);
    else localStorage.setItem(SLOT_NARROWING_PREFIX + pluginId, JSON.stringify(next));
  } catch {
    throw new Error('ui.setOfferedSlots: this browser keeps no data for the app');
  }
  parsed.delete(pluginId);
  notify();
}
