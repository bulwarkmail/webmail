// Which of its declared slots a plugin offers right now
// (api.ui.setOfferedSlots). A plugin declares every slot it may draw in
// (exports.slots, read once at start); a setting can then decide which of
// them it uses, e.g. calendar-agenda in the sidebar or in a side panel. The
// plugin narrows its offers to a subset at start and whenever the setting
// changes, and the host takes the other slots down and puts them back
// without a page reload. The subset is kept per account (a setting of the
// account's, account-records.ts), so the next page load draws only those from
// the start, and another account signed in here draws what it chose. After a
// switch to an account without a choice yet, a running plugin keeps what it
// offered last until it says otherwise, so no other place flashes up.
//
// Narrowing only takes away: a slot the plugin didn't declare, or isn't
// allowed, never appears through it.

import { slotSpec } from '../plugin-slot-catalog';
import { readAccountRecord, writeAccountRecord } from './account-records';
import { useAccountStore } from '@/stores/account-store';
import { createListeners } from '../listeners';

export const MAX_OFFERED_SLOTS = 60;

const listeners = createListeners();
const parsed = new Map<string, { raw: string; slots: ReadonlySet<string> }>();
/** Whether these show says something about the account (Connect hides once it is connected), so they never carry over hidden. */
const SETTINGS_SLOTS = ['settings-section', 'settings-page'];
/** What a running plugin offered before a switch to an account without a choice of its own. */
const carried = new Map<string, ReadonlySet<string>>();

let accountWatched = false;
/** Another account's choice applies once it is the signed-in one. */
function watchAccount(): void {
  if (accountWatched || typeof useAccountStore.subscribe !== 'function') return;
  accountWatched = true;
  useAccountStore.subscribe((state, prev) => {
    if (state.activeAccountId === prev.activeAccountId) return;
    for (const pluginId of [...parsed.keys()]) {
      const before = slotsFrom(pluginId, readAccountRecord(pluginId, 'slot-narrowing', undefined, prev.activeAccountId));
      if (before) carried.set(pluginId, new Set([...before, ...SETTINGS_SLOTS]));
      if (before === null || readAccountRecord(pluginId, 'slot-narrowing')) carried.delete(pluginId);
    }
    listeners.notify();
  });
}

export function subscribeSlotNarrowing(listener: () => void): () => void {
  watchAccount();
  return listeners.subscribe(listener);
}

/** The slots a record names; null when it says all of them, undefined without a record. */
function slotsFrom(pluginId: string, raw: string | null): ReadonlySet<string> | null | undefined {
  if (!raw) return undefined;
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

/** The slots the plugin narrowed its offers to, or null when it offers all it declared. */
export function offeredSlotsOf(pluginId: string): ReadonlySet<string> | null {
  const slots = slotsFrom(pluginId, readAccountRecord(pluginId, 'slot-narrowing'));
  return slots === undefined ? carried.get(pluginId) ?? null : slots;
}

/** The plugin stopped: at its next start only the account's own choice counts. */
export function forgetCarriedSlots(pluginId: string): void {
  parsed.delete(pluginId);
  carried.delete(pluginId);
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
  // "All of them" is kept too: it is a choice, unlike no record.
  const raw = JSON.stringify(next);
  if (readAccountRecord(pluginId, 'slot-narrowing') === raw) return;
  writeAccountRecord(pluginId, 'slot-narrowing', raw);
  forgetCarriedSlots(pluginId);
  slotsFrom(pluginId, raw);
  listeners.notify();
}
