import type { Calendar } from '@/lib/jmap/types';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { calendarHooks } from '@/lib/plugin-hooks';
import { isSettingsLoadSettled } from '@/stores/settings-owner';
import { useSettingsStore } from '@/stores/settings-store';
import { applyVisibilityChoices, choicesFromLocalSelection, visibilityKeyOf, withVisibilityChoice } from '@/lib/calendar-visibility';
import { takesEvents } from '@/lib/calendar-targets';
import type { CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';
import { calendarState } from '@/stores/calendar/store-handle';
import { stripLocalAccountPrefix, CROSS_ACCOUNT_ID_DELIMITER, buildCrossAccountIdPrefix, splitLoginId } from '@/lib/cross-account-ids';

/**
 * Reconcile persisted selectedCalendarIds against a freshly fetched calendars
 * list. A selected id can be stale in id-*form* (not existence): the raw->
 * namespaced transition (aggregation switched on, an account switch, or a
 * just-created calendar added with its raw id) changes the id string while the
 * calendar is the same. Remap by raw identity so the selection survives instead
 * of silently resetting to "all". Keeps BIRTHDAY_CALENDAR_ID and ids starting
 * with one of `unloadedPrefixes` (calendars of an account that failed to load
 * are unknown, not deleted); drops ids that resolve to no calendar. A raw id
 * names a calendar of `rawOwner` (the login a single-account load was for)
 * when it has one: raw ids repeat across accounts.
 */
export function reconcileSelectedIds(
  selectedCalendarIds: string[],
  calendars: Calendar[],
  unloadedPrefixes: string[] = [],
  rawOwner?: string,
): string[] {
  const byStoreId = new Set(calendars.map((c) => c.id));
  const rawToStoreId = new Map<string, string>();
  for (const c of calendars) {
    const raw = c.originalId ?? stripLocalAccountPrefix(c.id, c.localAccountId);
    if (!rawToStoreId.has(raw)) rawToStoreId.set(raw, c.id);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of selectedCalendarIds) {
    let mapped: string | undefined;
    if (id === BIRTHDAY_CALENDAR_ID || byStoreId.has(id)) mapped = id;
    // Before the raw remap: another account may hold the same raw id.
    else if (unloadedPrefixes.some((prefix) => id.startsWith(prefix))) mapped = id;
    else if (rawOwner && !id.includes(CROSS_ACCOUNT_ID_DELIMITER) && byStoreId.has(buildCrossAccountIdPrefix(rawOwner) + id)) {
      mapped = buildCrossAccountIdPrefix(rawOwner) + id;
    }
    else mapped = rawToStoreId.get(splitLoginId(id).raw);
    if (mapped && !seen.has(mapped)) {
      out.push(mapped);
      seen.add(mapped);
    }
  }
  return out;
}

/**
 * The selection to keep after a calendars fetch: the reconciled one, or the
 * default when no real calendar is left in it. The virtual birthday calendar
 * always survives reconciliation, so it must not count - counting it pinned
 * the selection to "birthdays only" once the real calendars had dropped out.
 * A selection the user emptied by hiding every calendar (`chosen`) stays
 * empty; one that named calendars which are gone now falls back.
 */
function selectionAfterFetch(
  selectedCalendarIds: string[],
  calendars: Calendar[],
  defaultSelected: string[],
  unloadedPrefixes?: string[],
  rawOwner?: string,
  chosen = false,
): string[] {
  const reconciled = reconcileSelectedIds(selectedCalendarIds, calendars, unloadedPrefixes, rawOwner);
  if (reconciled.some((id) => id !== BIRTHDAY_CALENDAR_ID)) return reconciled;
  if (chosen && !selectedCalendarIds.some((id) => id !== BIRTHDAY_CALENDAR_ID)) return reconciled;
  return reconciled.includes(BIRTHDAY_CALENDAR_ID) ? [...defaultSelected, BIRTHDAY_CALENDAR_ID] : defaultSelected;
}

/**
 * Add the calendars that appeared since the last fetch, such as one just
 * shared with the user or made in another client (#1372). They start shown
 * when the default selection would hold them and the server doesn't say
 * isVisible: false; a calendar the user hid is known and stays hidden.
 * Nothing recorded yet (`known` null) counts every calendar as known.
 * One that holds only tasks is never recorded: the grid doesn't show it, and
 * it counts as new once it holds an event.
 * Returns the selection and the calendars known from now on.
 */
function isHiddenFromEventGrid(calendar: Calendar, calendars: Calendar[]): boolean {
  return Boolean(calendar.isTasksOnly && (!calendar.isShared || !takesEvents(calendar, calendars)));
}

function withNewCalendars(
  selection: string[],
  known: string[] | null,
  calendars: Calendar[],
  defaultSelected: string[],
  unloadedPrefixes?: string[],
  rawOwner?: string,
): { selectedCalendarIds: string[]; knownCalendarIds: string[] } {
  const tasksOnly = new Set(calendars.filter((c) => isHiddenFromEventGrid(c, calendars)).map((c) => c.id));
  const ids = calendars.map((c) => c.id).filter((id) => !tasksOnly.has(id));
  if (!known) return { selectedCalendarIds: selection, knownCalendarIds: ids };
  const seen = new Set(reconcileSelectedIds(known, calendars, unloadedPrefixes, rawOwner));
  const eligible = new Set(defaultSelected);
  const added = calendars
    .filter((c) => !seen.has(c.id) && eligible.has(c.id) && c.isVisible !== false && !selection.includes(c.id))
    .map((c) => c.id);
  return {
    selectedCalendarIds: added.length > 0 ? [...selection, ...added] : selection,
    knownCalendarIds: [...new Set([...seen, ...ids])].filter((id) => id !== BIRTHDAY_CALENDAR_ID && !tasksOnly.has(id)),
  };
}

/**
 * The login whose calendars carry no `<login>::` prefix: the one a
 * single-login load was for. Their shown/hidden choices are kept under it
 * (lib/calendar-visibility).
 */
let unprefixedLogin: string | null = null;

/** `selection` with the shown/hidden choices synced with the settings (#1845). */
export function withSyncedVisibility(selection: string[], calendars: Calendar[]): string[] {
  return applyVisibilityChoices(selection, calendars, useSettingsStore.getState().calendarVisibility, unprefixedLogin);
}

/**
 * Before the choices were synced, the calendars a browser hid were kept in
 * that browser only. Once a login's synced settings are loaded and have no
 * choices for it, the calendars this browser hides become its choices, so
 * they survive the next sign-out and reach the login's other browsers.
 */
export function migrateLocalVisibility(): void {
  const { calendars, selectedCalendarIds, knownCalendarIds, calendarSelectionChosen } = calendarState();
  if (!calendarSelectionChosen || !knownCalendarIds || calendars.length === 0) return;
  const settled = calendars.filter((calendar) => {
    const at = visibilityKeyOf(calendar, unprefixedLogin);
    return !!at && isSettingsLoadSettled(at.login);
  });
  const settings = useSettingsStore.getState();
  const next = choicesFromLocalSelection(settings.calendarVisibility, selectedCalendarIds, knownCalendarIds, settled, unprefixedLogin);
  if (next !== settings.calendarVisibility) settings.updateSetting('calendarVisibility', next);
}

export function visibleSelection(
  state: CalendarStore, calendars: Calendar[], unloadedPrefixes: string[],
  login: string | null, activeLocalAccountId?: string,
) {
  unprefixedLogin = login;
  // Tasks-only calendars stay out of the event grid; shared calendars that
  // still take events stay selected even while holding only tasks so far.
  const defaultSelected = calendars.filter((c) => !isHiddenFromEventGrid(c, calendars)).map((c) => c.id);
  const selection = withNewCalendars(
    selectionAfterFetch(
      state.selectedCalendarIds, calendars, defaultSelected, unloadedPrefixes,
      activeLocalAccountId, state.calendarSelectionChosen,
    ),
    state.knownCalendarIds, calendars, defaultSelected, unloadedPrefixes, activeLocalAccountId,
  );
  return { ...selection, selectedCalendarIds: withSyncedVisibility(selection.selectedCalendarIds, calendars) };
}

/**
 * A tasks-only calendar that just got an event is an events calendar from now
 * on: the grid shows it, unless the user hid it. Without this the event saved
 * there stayed out of sight. Null when there is nothing to change.
 */
export function withEventsShown(state: CalendarStore): Pick<CalendarStore, 'calendars' | 'selectedCalendarIds'> | null {
  if (!state.calendars.some((c) => c.isTasksOnly)) return null;
  const holding = new Set(state.events.flatMap((event) => Object.keys(event.calendarIds ?? {})));
  const changed = state.calendars.filter((c) => c.isTasksOnly && !c.refusesEvents && holding.has(c.id)).map((c) => c.id);
  if (changed.length === 0) return null;
  return {
    calendars: state.calendars.map((c) => (changed.includes(c.id) ? { ...c, isTasksOnly: false } : c)),
    selectedCalendarIds: withSyncedVisibility([...new Set([...state.selectedCalendarIds, ...changed])], state.calendars),
  };
}

export function createVisibilitySlice(set: CalendarStoreSet, get: () => CalendarStore): Pick<CalendarStore,
  'toggleCalendarVisibility' | 'toggleTaskListVisibility' | 'rememberEventCalendar' | 'setSelectedEventId'
> {
  return {
    toggleCalendarVisibility: (calendarId) => {
      const visible = !get().selectedCalendarIds.includes(calendarId);
      set((state) => ({
        selectedCalendarIds: visible
          ? [...state.selectedCalendarIds, calendarId]
          : state.selectedCalendarIds.filter(id => id !== calendarId),
        // Showing birthdays is a setting, not a pick of calendars.
        calendarSelectionChosen: state.calendarSelectionChosen || calendarId !== BIRTHDAY_CALENDAR_ID,
        // A calendar hidden before the next fetch recorded it stays hidden.
        knownCalendarIds: state.knownCalendarIds && !state.knownCalendarIds.includes(calendarId) && calendarId !== BIRTHDAY_CALENDAR_ID
          ? [...state.knownCalendarIds, calendarId]
          : state.knownCalendarIds,
      }));
      // Kept with the synced settings, so it stays after a sign-out and in other browsers (#1845).
      const calendar = get().calendars.find((c) => c.id === calendarId);
      if (calendar) {
        const settings = useSettingsStore.getState();
        const next = withVisibilityChoice(settings.calendarVisibility, calendar, unprefixedLogin, visible);
        if (next !== settings.calendarVisibility) settings.updateSetting('calendarVisibility', next);
      }
      void calendarHooks.onCalendarVisibilityToggle.emit({ calendarId, visible });
    },

    toggleTaskListVisibility: (calendarId) => {
      set((state) => ({
        hiddenTaskListIds: state.hiddenTaskListIds.includes(calendarId)
          ? state.hiddenTaskListIds.filter((id) => id !== calendarId)
          : [...state.hiddenTaskListIds, calendarId],
      }));
    },

    rememberEventCalendar: (calendar) => {
      const key = calendar.localAccountId ?? '';
      if (get().lastEventCalendarIds[key] === calendar.id) return;
      set((state) => ({ lastEventCalendarIds: { ...state.lastEventCalendarIds, [key]: calendar.id } }));
    },

    setSelectedEventId: (id) => set({ selectedEventId: id }),
  };
}
