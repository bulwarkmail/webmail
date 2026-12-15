import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mergeOnWriteStorage } from '@/lib/merge-on-write-storage';
import { displayNow } from '@/lib/timezone';
import { format } from 'date-fns';
import { calendarHooks } from '@/lib/plugin-hooks';
import {
  noteCalendarViewChange,
  registerCalendarSubscriptionSyncBridge,
  registerCalendarViewSyncBridge,
} from '@/stores/settings-sync';
import { onSettingsLoadSettled } from '@/stores/settings-owner';
import { useSettingsStore } from '@/stores/settings-store';
import type { CalendarViewMode, TaskCalendarKind, ICalSubscription, CalendarAccountClient, CalendarStore } from '@/stores/calendar/types';
import { bindCalendarStore } from '@/stores/calendar/store-handle';
import { withSyncedVisibility, migrateLocalVisibility, createVisibilitySlice } from '@/stores/calendar/slices/visibility';
import { createCalendarListSlice } from '@/stores/calendar/slices/calendar-list';
import { cancelEventLoads, createEventRangeSlice } from '@/stores/calendar/slices/event-range';
import { createCalendarsSlice } from '@/stores/calendar/slices/calendars';
import { createEventsSlice } from '@/stores/calendar/slices/events';
import { importEventsUnhooked } from '@/stores/calendar/event-import';
import { createSubscriptionsSlice } from '@/stores/calendar/slices/subscriptions';
import { createTeamSlice } from '@/stores/calendar/slices/team';
import { readTeams } from '@/lib/team-availability';

// Feed URLs entered as webcal or webcals need HTTPS for the server fetcher.
// Keep this conversion at the store boundary for both adds and edits (#903).
function subscriptionFeedUrl(url: string): string {
  return url.replace(/^webcals?:\/\//i, 'https://');
}

const CALENDAR_VIEW_MODES: CalendarViewMode[] = ['month', 'week', 'day', 'agenda', 'team-week', 'team-month', 'tasks'];

export function isCalendarViewMode(value: unknown): value is CalendarViewMode {
  return typeof value === 'string' && CALENDAR_VIEW_MODES.includes(value as CalendarViewMode);
}

const initialState = {
  calendars: [],
  events: [],
  selectedDate: displayNow(),
  selectedCalendarIds: [] as string[],
  calendarSelectionChosen: false,
  knownCalendarIds: null as string[] | null,
  hiddenTaskListIds: [] as string[],
  lastEventCalendarIds: {} as Record<string, string>,
  taskCalendarKinds: {} as Record<string, TaskCalendarKind>,
  accountClients: null as CalendarAccountClient[] | null,
  accountClientsActiveId: null as string | null,
  selectedEventId: null as string | null,
  isLoading: false,
  isLoadingEvents: false,
  supportsCalendar: false,
  participantIdentities: [],
  error: null as string | null,
  eventsLoadError: false,
  dateRange: null as { start: string; end: string } | null,
  icalSubscriptions: [] as ICalSubscription[],
  deletedSubscriptionIds: {} as Record<string, string>,
};

function getSafeCalendarViewMode(value: unknown): CalendarViewMode {
  return isCalendarViewMode(value) ? value : 'month';
}

// Several tabs share calendar-storage, and each writes its whole copy on any
// change: a tab still on month put month back over the week picked in another
// tab at its next event load (#1727).
const calendarStorage = mergeOnWriteStorage<Partial<CalendarStore>>();

export const useCalendarStore = create<CalendarStore>()(
  persist(
    (set, get) => ({
      ...initialState,
      viewMode: 'month' as CalendarViewMode,
      ...createVisibilitySlice(set, get),
      ...createCalendarListSlice(set, get),
      ...createEventRangeSlice(set, get),
      ...createCalendarsSlice(set, get),
      ...createEventsSlice(set, get),
      ...createSubscriptionsSlice(set, get, subscriptionFeedUrl),
      ...createTeamSlice(set, get),

      importEvents: async (client, events, calendarId, options) => {
        if (!(await calendarHooks.onBeforeEventsImport.intercept({ calendarId, count: events.length }))) return null;
        const imported = await importEventsUnhooked(client, events, calendarId, options);
        void calendarHooks.onEventsImport.emit({ calendarId, imported, skipped: Math.max(0, events.length - imported) });
        return imported;
      },

      setSelectedDate: (date) => {
        // Plugins get the shown day; a new time on the same day is no change.
        const previous = get().selectedDate;
        set({ selectedDate: date });
        if (Number.isNaN(date.getTime())) return;
        const day = format(date, 'yyyy-MM-dd');
        if (Number.isNaN(previous.getTime()) || format(previous, 'yyyy-MM-dd') !== day) {
          void calendarHooks.onCalendarDateChange.emit({ date: day });
        }
      },
      setViewMode: (mode) => {
        const view = getSafeCalendarViewMode(mode);
        const previous = get().viewMode;
        calendarStorage.claim('viewMode');
        set({ viewMode: view });
        if (previous !== view) {
          void calendarHooks.onCalendarViewChange.emit({ view });
          noteCalendarViewChange();
        }
      },

      showViewMode: (mode) => {
        const view = getSafeCalendarViewMode(mode);
        const previous = get().viewMode;
        calendarStorage.keep('viewMode', view);
        set({ viewMode: view });
        if (previous !== view) void calendarHooks.onCalendarViewChange.emit({ view });
      },

      clearState: () => {
        cancelEventLoads();
        // Preserve iCal subscriptions across the account-switch teardown.
        // They're now scoped per-account via sub.accountId - wiping them
        // here would lose them from localStorage on every switch.
        const preservedSubs = get().icalSubscriptions;
        const preservedTombstones = get().deletedSubscriptionIds;
        // Keyed by account, so a switch keeps each account's last pick.
        const preservedPicks = get().lastEventCalendarIds;
        // Keyed by login too.
        const preservedTaskKinds = get().taskCalendarKinds;
        set({
          ...initialState,
          selectedDate: displayNow(),
          icalSubscriptions: preservedSubs,
          deletedSubscriptionIds: preservedTombstones,
          lastEventCalendarIds: preservedPicks,
          taskCalendarKinds: preservedTaskKinds,
        });
        import('./calendar-notification-store').then(({ useCalendarNotificationStore }) => {
          useCalendarNotificationStore.getState().clearAll();
        }).catch(() => {});
      },
    }),
    {
      name: 'calendar-storage',
      storage: calendarStorage,
      merge: (persistedState, currentState) => {
        const mergedState = {
          ...currentState,
          ...(persistedState as Partial<CalendarStore> | undefined),
        };

        return {
          ...mergedState,
          selectedDate: displayNow(),
          viewMode: getSafeCalendarViewMode(mergedState.viewMode),
          lastEventCalendarIds: mergedState.lastEventCalendarIds && typeof mergedState.lastEventCalendarIds === 'object' && !Array.isArray(mergedState.lastEventCalendarIds)
            ? mergedState.lastEventCalendarIds
            : {},
          taskCalendarKinds: mergedState.taskCalendarKinds && typeof mergedState.taskCalendarKinds === 'object' && !Array.isArray(mergedState.taskCalendarKinds)
            ? mergedState.taskCalendarKinds
            : {},
          teamMembers: readTeams(mergedState.teamMembers),
        };
      },
      partialize: (state) => ({
        selectedCalendarIds: state.selectedCalendarIds,
        calendarSelectionChosen: state.calendarSelectionChosen,
        knownCalendarIds: state.knownCalendarIds,
        hiddenTaskListIds: state.hiddenTaskListIds,
        lastEventCalendarIds: state.lastEventCalendarIds,
        taskCalendarKinds: state.taskCalendarKinds,
        teamMembers: state.teamMembers,
        viewMode: state.viewMode,
        icalSubscriptions: state.icalSubscriptions,
        deletedSubscriptionIds: state.deletedSubscriptionIds,
      }),
    }
  )
);

bindCalendarStore(useCalendarStore);

/**
 * The calendar's view choices of an account whose session ran out (#1790). A
 * sign-out that keeps the local data removes calendar-storage with the rest;
 * when the same account signs in again, as an automatic SSO sign-in does right
 * away, it gets its hidden calendars and its view back, and the day it was on
 * when that's still today. Any other account signing in drops them.
 */
const KEPT_VIEW_KEY = 'calendar-kept-view';

interface KeptCalendarView {
  account: string;
  day: string;
  selectedCalendarIds: string[];
  calendarSelectionChosen: boolean;
  knownCalendarIds: string[] | null;
  hiddenTaskListIds: string[];
  viewMode: CalendarViewMode;
  selectedDate: string;
}

/** What setCalendarViewAside saves: read before the stores are cleared. */
export function readCalendarView(account: string): KeptCalendarView {
  const state = useCalendarStore.getState();
  return {
    account,
    day: format(displayNow(), 'yyyy-MM-dd'),
    selectedCalendarIds: [...state.selectedCalendarIds],
    calendarSelectionChosen: state.calendarSelectionChosen,
    knownCalendarIds: state.knownCalendarIds ? [...state.knownCalendarIds] : null,
    hiddenTaskListIds: [...state.hiddenTaskListIds],
    viewMode: state.viewMode,
    selectedDate: state.selectedDate.toISOString(),
  };
}

/** Keep `view` for its account's next sign-in. Runs after the sign-out's cleanup, which removes it otherwise. */
export function setCalendarViewAside(view: KeptCalendarView): void {
  try {
    localStorage.setItem(KEPT_VIEW_KEY, JSON.stringify(view));
  } catch {
    /* storage unavailable */
  }
}

/** At a sign-in: give `account` back what its last sign-out kept, and forget it either way. */
export function restoreCalendarViewSetAside(account: string): void {
  let kept: Partial<KeptCalendarView> | null = null;
  try {
    const text = localStorage.getItem(KEPT_VIEW_KEY);
    localStorage.removeItem(KEPT_VIEW_KEY);
    kept = text ? JSON.parse(text) as Partial<KeptCalendarView> : null;
  } catch {
    return;
  }
  if (!kept || kept.account !== account) return;
  const ids = (value: unknown): string[] | null => Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : null;
  const date = typeof kept.selectedDate === 'string' ? new Date(kept.selectedDate) : null;
  const sameDay = kept.day === format(displayNow(), 'yyyy-MM-dd') && date && !Number.isNaN(date.getTime());
  useCalendarStore.setState({
    selectedCalendarIds: ids(kept.selectedCalendarIds) ?? [],
    calendarSelectionChosen: kept.calendarSelectionChosen === true,
    knownCalendarIds: ids(kept.knownCalendarIds),
    hiddenTaskListIds: ids(kept.hiddenTaskListIds) ?? [],
    viewMode: getSafeCalendarViewMode(kept.viewMode),
    ...(sameDay ? { selectedDate: date } : {}),
  });
}

registerCalendarSubscriptionSyncBridge(
  {
    getSyncedState: () => ({
      icalSubscriptions: useCalendarStore.getState().icalSubscriptions,
      deletedSubscriptionIds: useCalendarStore.getState().deletedSubscriptionIds,
    }),
    applySyncedState: (subscriptions, deletedSubscriptionIds, opts) => {
      useCalendarStore.getState().applySyncedState(subscriptions, deletedSubscriptionIds, opts);
    },
  },
  // The calendar store changes on every navigation and event load; only a
  // change to the synced subscription state should schedule a settings push.
  (listener) => useCalendarStore.subscribe((state, prev) => {
    if (
      state.icalSubscriptions !== prev.icalSubscriptions ||
      state.deletedSubscriptionIds !== prev.deletedSubscriptionIds
    ) {
      listener();
    }
  })
);

// The view goes to the user's other devices with the synced settings (#1953).
registerCalendarViewSyncBridge({
  get: () => useCalendarStore.getState().viewMode,
  apply: (view) => {
    if (!isCalendarViewMode(view) || view === useCalendarStore.getState().viewMode) return;
    calendarStorage.claim('viewMode');
    useCalendarStore.setState({ viewMode: view });
    void calendarHooks.onCalendarViewChange.emit({ view });
  },
});

// Choices that arrive with the synced settings (a sign-in, an account's
// settings loaded) show and hide the calendars on screen (#1845).
useSettingsStore.subscribe((state, prev) => {
  if (state.calendarVisibility === prev.calendarVisibility) return;
  const { selectedCalendarIds, calendars } = useCalendarStore.getState();
  const next = withSyncedVisibility(selectedCalendarIds, calendars);
  if (next.length !== selectedCalendarIds.length || next.some((id, i) => id !== selectedCalendarIds[i])) {
    useCalendarStore.setState({ selectedCalendarIds: next });
  }
});
// After the sign-in turns syncing back on, which follows the load: made
// before, the carried-over choices waited for some other change to go up.
onSettingsLoadSettled(() => { setTimeout(migrateLocalVisibility, 0); });

/**
 * Drops the calendars, events and client of login `localAccountId` (the Pro
 * shell lists every login's): it was removed, or has no client for longer,
 * so nothing done to them could reach its server.
 */
export function forgetLoginCalendars(localAccountId: string): void {
  const ofLogin = (item: { localAccountId?: string }) => item.localAccountId === localAccountId;
  const state = useCalendarStore.getState();
  if (!state.calendars.some(ofLogin) && !state.events.some(ofLogin) && !state.accountClients?.some(ofLogin)) return;
  useCalendarStore.setState((s) => {
    const goneCalendars = new Set(s.calendars.filter(ofLogin).map((calendar) => calendar.id));
    const goneEvents = new Set(s.events.filter(ofLogin).map((event) => event.id));
    return {
      calendars: s.calendars.filter((calendar) => !ofLogin(calendar)),
      events: s.events.filter((event) => !ofLogin(event)),
      selectedCalendarIds: s.selectedCalendarIds.filter((id) => !goneCalendars.has(id)),
      selectedEventId: s.selectedEventId && goneEvents.has(s.selectedEventId) ? null : s.selectedEventId,
      accountClients: s.accountClients ? s.accountClients.filter((account) => !ofLogin(account)) : s.accountClients,
    };
  });
}
