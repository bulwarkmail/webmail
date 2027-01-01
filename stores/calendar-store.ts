import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import { onSealedStorageBack } from '@/lib/app-lock/sealed-stores';
import {
  consumePendingCalendarView,
  getSafeCalendarViewMode,
  isCalendarViewMode,
  registerCalendarCleanupHooks,
} from '@/stores/calendar/persisted-cleanup';
export { isCalendarViewMode };
import { persist } from 'zustand/middleware';
import { mergeOnWriteStorage } from '@/lib/merge-on-write-storage';
import { displayNow } from '@/lib/timezone';
import { useCalendarNotificationStore } from '@/stores/calendar-notification-store';
import { format } from 'date-fns';
import { calendarHooks } from '@/lib/plugin-hooks';
import { debug } from '@/lib/debug';
import {
  noteCalendarViewChange,
  registerCalendarSubscriptionSyncBridge,
  registerCalendarViewSyncBridge,
} from '@/stores/settings-sync';
import { onSettingsLoadSettled } from '@/stores/settings-owner';
import { useSettingsStore } from '@/stores/settings-store';
import type { CalendarViewMode, TaskCalendarKind, ICalSubscription, CalendarAccountClient, CalendarStore } from '@/stores/calendar/types';
import { bindCalendarStore } from '@/stores/calendar/store-handle';
import { withEventsShown, withSyncedVisibility, migrateLocalVisibility, createVisibilitySlice } from '@/stores/calendar/slices/visibility';
import { clearDuplicateCalendars, createCalendarListSlice } from '@/stores/calendar/slices/calendar-list';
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

// Several tabs share calendar-storage, and each writes its whole copy on any
// change: a tab still on month put month back over the week picked in another
// tab at its next event load (#1727).
// The user's own view while this tab shows another one (showViewMode): a
// link's, or the one a phone keeps for itself. It is what gets stored and synced.
let ownViewMode: CalendarViewMode | null = null;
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
        ownViewMode = null;
        set({ viewMode: view });
        if (previous !== view) {
          void calendarHooks.onCalendarViewChange.emit({ view });
          noteCalendarViewChange();
        }
      },

      showViewMode: (mode) => {
        const view = getSafeCalendarViewMode(mode);
        const previous = get().viewMode;
        ownViewMode ??= previous;
        set({ viewMode: view });
        if (previous !== view) void calendarHooks.onCalendarViewChange.emit({ view });
      },

      clearState: () => {
        cancelEventLoads();
        clearDuplicateCalendars();
        // Preserve iCal subscriptions across the account-switch teardown.
        // They're now scoped per-account via sub.accountId - wiping them
        // here would lose them from localStorage on every switch.
        const preservedSubs = get().icalSubscriptions;
        const preservedTombstones = get().deletedSubscriptionIds;
        // Keyed by account, so a switch keeps each account's last pick.
        const preservedPicks = get().lastEventCalendarIds;
        // Keyed by login too.
        const preservedTaskKinds = get().taskCalendarKinds;
        // Restore the user's saved view before clearing ownViewMode so
        // partialize never persists a temporary link or phone view.
        const savedView = ownViewMode ?? get().viewMode;
        ownViewMode = null;
        set({
          ...initialState,
          viewMode: savedView,
          selectedDate: displayNow(),
          icalSubscriptions: preservedSubs,
          deletedSubscriptionIds: preservedTombstones,
          lastEventCalendarIds: preservedPicks,
          taskCalendarKinds: preservedTaskKinds,
        });
        // At once: a late write would put an entry back into storage a wipe has just emptied.
        useCalendarNotificationStore.getState().clearAll();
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
        viewMode: ownViewMode ?? state.viewMode,
        icalSubscriptions: state.icalSubscriptions,
        deletedSubscriptionIds: state.deletedSubscriptionIds,
      }),
    }
  )
);

bindCalendarStore(useCalendarStore);

useCalendarStore.subscribe((state, prev) => {
  if (state.events === prev.events && state.calendars === prev.calendars) return;
  const shown = withEventsShown(state);
  if (shown) useCalendarStore.setState(shown);
});

{
  const pendingView = consumePendingCalendarView();
  if (pendingView) {
    useCalendarStore.setState(pendingView);
  }
}

registerCalendarCleanupHooks({
  readViewState: () => {
    const s = useCalendarStore.getState();
    return {
      selectedCalendarIds: s.selectedCalendarIds,
      calendarSelectionChosen: s.calendarSelectionChosen,
      knownCalendarIds: s.knownCalendarIds,
      hiddenTaskListIds: s.hiddenTaskListIds,
      viewMode: ownViewMode ?? s.viewMode,
      selectedDate: s.selectedDate,
    };
  },
  applyRestoredView: ({ viewMode, ...view }) => {
    if (ownViewMode === null) useCalendarStore.setState({ ...view, viewMode });
    else {
      ownViewMode = viewMode;
      useCalendarStore.setState(view);
    }
  },
  clearSubscriptions: () => useCalendarStore.getState().clearICalSubscriptions(),
  forgetSubscriptions: (owner) => useCalendarStore.getState().forgetICalSubscriptions(owner),
});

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
  get: () => ownViewMode ?? useCalendarStore.getState().viewMode,
  apply: (view) => {
    if (!isCalendarViewMode(view)) return;
    if (ownViewMode !== null) {
      // Arrives after the page was opened from a link with a view: that one
      // stays on screen, and the synced one is stored.
      if (view === ownViewMode) return;
      ownViewMode = view;
      calendarStorage.claim('viewMode');
      useCalendarStore.setState({});
      return;
    }
    if (view === useCalendarStore.getState().viewMode) return;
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
  clearDuplicateCalendars();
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

onSealedStorageBack(() => useCalendarStore.persist.rehydrate());

registerAccountStore('calendar', {
  snapshot: () => {
    const s = useCalendarStore.getState();
    return {
      calendars: [...s.calendars],
      events: [...s.events],
      selectedCalendarIds: [...s.selectedCalendarIds],
      calendarSelectionChosen: s.calendarSelectionChosen,
      knownCalendarIds: s.knownCalendarIds,
      hiddenTaskListIds: [...s.hiddenTaskListIds],
      viewMode: s.viewMode,
      ownViewMode,
      supportsCalendar: s.supportsCalendar,
    };
  },
  restore: (snapshot) => {
    const { ownViewMode: savedOwn, ...rest } = snapshot as Partial<CalendarStore> & { ownViewMode?: CalendarViewMode | null };
    ownViewMode = savedOwn ?? null;
    useCalendarStore.setState(rest);
  },
  clear: () => useCalendarStore.getState().clearState(),
  forgetLogin: forgetLoginCalendars,
  initFeature: (client, background) => {
    if (client.supportsCalendars()) {
      const calendarStore = useCalendarStore.getState();
      calendarStore.setSupported(true);
      calendarStore.fetchCalendars(client, { background, joinRunning: true }).catch((err) => debug.error('Failed to fetch calendars:', err));
    }
  },
});
