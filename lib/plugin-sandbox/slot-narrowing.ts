// Which of its declared slots a plugin offers right now
// (api.ui.setOfferedSlots). A plugin declares every slot it may draw in
// (exports.slots, read once at start); a setting can then decide which of
// them it uses, e.g. calendar-agenda in the sidebar or in a side panel. The
// plugin narrows its offers to a subset at start and whenever the setting
// changes, and the host takes the other slots down and puts them back
// without a page reload. The subset is kept per account (a setting of the
// account's, account-records.ts), so the next page load draws only those from
// the start, and another account signed in here draws what it chose.
//
// Narrowing only takes away: a slot the plugin didn't declare, or isn't
// allowed, never appears through it.

import { slotSpec } from '../plugin-slot-catalog';
import { SLOT_NARROWING_PREFIX } from './host-keys';
import { readAccountRecord, writeAccountRecord } from './account-records';
import { useAccountStore } from '@/stores/account-store';

export const MAX_OFFERED_SLOTS = 60;

const listeners = new Set<() => void>();
const parsed = new Map<string, { raw: string; slots: ReadonlySet<string> }>();

function notify(): void {
  for (const l of listeners) {
    try { l(); } catch { /* ignore */ }
  }
}

let accountWatched = false;
/** Another account's choice applies once it is the signed-in one. */
function watchAccount(): void {
  if (accountWatched || typeof useAccountStore.subscribe !== 'function') return;
  accountWatched = true;
  useAccountStore.subscribe((state, prev) => {
    if (state.activeAccountId !== prev.activeAccountId) notify();
  });
}

/** Per-browser records of before; taken out once read. */
const legacyCleared = new Set<string>();

function readNarrowing(pluginId: string): string | null {
  const legacy = legacyCleared.has(pluginId) ? undefined : SLOT_NARROWING_PREFIX + pluginId;
  legacyCleared.add(pluginId);
  return readAccountRecord(pluginId, 'slot-narrowing', legacy);
}

export function subscribeSlotNarrowing(listener: () => void): () => void {
  watchAccount();
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

/** The slots the plugin narrowed its offers to, or null when it offers all it declared. */
export function offeredSlotsOf(pluginId: string): ReadonlySet<string> | null {
  const raw = readNarrowing(pluginId);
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
  writeAccountRecord(pluginId, 'slot-narrowing', next === null ? null : JSON.stringify(next));
  parsed.delete(pluginId);
  notify();
}
