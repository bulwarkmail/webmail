import { rememberSharedDefault, writableCollection } from '@/stores/collection-defaults';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { sortCalendars, sortOrderUpdates } from '@/lib/calendar-sort';
import { getClientByLocalAccountId } from '@/stores/client-registry';
import { calendarHooks } from '@/lib/plugin-hooks';
import { takesEvents } from '@/lib/calendar-targets';
import type { TaskCalendarKind, CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';
import { resolveAccountClient, stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { resolveCalendar, prefixCalendarsWithLocalAccount } from '@/stores/calendar/routing';
import { subscriptionOwner, taskKindKey } from '@/stores/calendar/calendar-kinds';
import { CalendarPartlyClearedError, planEventRemoval } from '@/stores/calendar/event-removal';

/**
 * A new calendar without a sortOrder gets 0 and, once the user has reordered
 * the account's calendars (1, 2, 3...), would jump to the top. Give it the
 * next number instead, so it lands after the user's own calendars.
 */
export function withNextSortOrder<T extends Partial<Calendar>>(client: IJMAPClient, calendars: Calendar[], calendar: T): T {
  if (calendar.sortOrder !== undefined) return calendar;
  const highest = Math.max(0, ...calendars
    .filter((c) => !c.isShared && (c.localAccountId ? getClientByLocalAccountId(c.localAccountId) : client) === client)
    .map((c) => c.sortOrder ?? 0));
  return highest > 0 ? { ...calendar, sortOrder: highest + 1 } : calendar;
}

export function createCalendarsSlice(set: CalendarStoreSet, get: () => CalendarStore): Pick<CalendarStore,
  'updateCalendar' | 'setCalendarSubscribed' | 'reorderCalendars' | 'setDefaultCalendar' | 'shareCalendar' | 'createCalendar' | 'removeCalendar' | 'countCalendarEvents' | 'clearCalendarEvents'
> {
  return {
    updateCalendar: async (client, calendarId, updates) => {
      set({ error: null });
      try {
        const { realId, targetAccountId, client: owner } = resolveCalendar(client, get().calendars, calendarId);
        client = owner;
        await client.updateCalendar(realId, updates, targetAccountId);
        set((state) => ({
          calendars: sortCalendars(state.calendars.map(c =>
            c.id === calendarId ? { ...c, ...updates } : c
          )),
        }));
        void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
      } catch (error) {
        debug.error('Failed to update calendar:', error);
        set({ error: 'Failed to update calendar' });
        throw error;
      }
    },

    setCalendarSubscribed: async (client, calendarId, isSubscribed) => {
      const cal = get().calendars.find(c => c.id === calendarId);
      if (!cal) return;
      const previous = cal.isSubscribed;
      const patch = (value: boolean) => set((state) => ({
        calendars: state.calendars.map(c => c.id === calendarId ? { ...c, isSubscribed: value } : c),
      }));
      patch(isSubscribed);
      try {
        const realId = cal.originalId || stripLocalAccountPrefix(calendarId, cal.localAccountId);
        await resolveAccountClient(client, cal.localAccountId).updateCalendar(realId, { isSubscribed }, cal.accountId);
        void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
      } catch (error) {
        patch(previous);
        debug.error('Failed to change the calendar subscription:', error);
        throw error;
      }
    },

    reorderCalendars: async (client, orderedIds) => {
      const updates = sortOrderUpdates(get().calendars, orderedIds);
      if (updates.length === 0) return;
      const before = get().calendars;
      const withSortOrders = (sortOrders: Map<string, number>) => sortCalendars(before.map((c) =>
        sortOrders.has(c.id) ? { ...c, sortOrder: sortOrders.get(c.id)! } : c
      ));
      // Optimistic, so the list moves at once.
      set({ error: null, calendars: withSortOrders(new Map(updates.map((u) => [u.id, u.sortOrder]))) });
      const saved = new Map<string, number>();
      try {
        for (const { id, sortOrder } of updates) {
          const cal = before.find(c => c.id === id);
          const realId = cal?.originalId || stripLocalAccountPrefix(id, cal?.localAccountId);
          await resolveAccountClient(client, cal?.localAccountId).updateCalendar(realId, { sortOrder }, cal?.accountId);
          saved.set(id, sortOrder);
        }
      } catch (error) {
        debug.error('Failed to reorder calendars:', error);
        // Show the order the server now holds: the moves saved before the
        // failure stay, the rest are undone.
        set({ error: 'Failed to reorder calendars', calendars: withSortOrders(saved) });
        throw error;
      } finally {
        for (const calendarId of saved.keys()) {
          void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
        }
      }
    },

    setDefaultCalendar: async (client, calendarId) => {
      set({ error: null });
      try {
        const { cal, realId, targetAccountId, client: owner } = resolveCalendar(client, get().calendars, calendarId);
        client = owner;
        if (cal && (!writableCollection(cal) || cal.isCompany || !takesEvents(cal, get().calendars) || get().isSubscriptionCalendar(cal.id))) {
          throw new Error('Failed to set default calendar');
        }
        if (cal?.isShared) {
          rememberSharedDefault('calendar', cal);
          return;
        }
        await client.setDefaultCalendar(realId, targetAccountId);
        if (cal) {
          rememberSharedDefault('calendar', cal);
          get().rememberEventCalendar(cal);
        }
        set((state) => ({
          calendars: state.calendars.map(c => {
            if (c.id === calendarId) return { ...c, isDefault: true };
            // Only one default per account - clear the flag on siblings of
            // the same local account / shared-account scope.
            if (
              c.isDefault
              && (c.localAccountId ?? null) === (cal?.localAccountId ?? null)
              && (c.accountId ?? null) === (cal?.accountId ?? null)
            ) {
              return { ...c, isDefault: false };
            }
            return c;
          }),
        }));
        void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
      } catch (error) {
        debug.error('Failed to set default calendar:', error);
        set({ error: 'Failed to set default calendar' });
        throw error;
      }
    },

    shareCalendar: async (client, calendarId, principalId, rights) => {
      set({ error: null });
      try {
        const { realId, targetAccountId, client: owner } = resolveCalendar(client, get().calendars, calendarId);
        client = owner;
        await client.setCalendarShare(realId, principalId, rights, targetAccountId);
        set((state) => ({
          calendars: state.calendars.map(c => {
            if (c.id !== calendarId) return c;
            const next = { ...(c.shareWith ?? {}) };
            if (rights === null) delete next[principalId];
            else next[principalId] = rights;
            return { ...c, shareWith: next };
          }),
        }));
        void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
      } catch (error) {
        debug.error('Failed to share calendar:', error);
        set({ error: 'Failed to share calendar' });
        throw error;
      }
    },

    createCalendar: async (client, calendar, options, targetAccountId) => {
      set({ error: null });
      try {
        // A shared account (a group's, managed from Settings) when one is
        // named; the login's own calendar account otherwise.
        const sharedAccountId = targetAccountId && targetAccountId !== client.getCalendarsAccountId() ? targetAccountId : null;
        // The user's own order doesn't reach into another account's calendars.
        const made = sharedAccountId
          ? await client.createCalendar(calendar, sharedAccountId, options)
          : await client.createCalendar(withNextSortOrder(client, get().calendars, calendar), undefined, options);
        // A calendar asked to hold tasks is one from now on, though it is
        // empty and the server won't say so (#1595). One for tasks alone
        // stays off the grid, as it will once it holds a task. Only the
        // user's own calendars are marked (withTaskKinds).
        const components = sharedAccountId ? [] : options?.components ?? [];
        const kind: TaskCalendarKind | null = components.includes('VTODO')
          ? (components.includes('VEVENT') ? 'both' : 'tasks')
          : null;
        let created: Calendar = kind
          ? { ...made, takesTasks: true, ...(kind === 'tasks' ? { isTasksOnly: true, refusesEvents: true } : {}) }
          : made;
        if (sharedAccountId) {
          // As getAllCalendars() lists it: under its account, and with an id
          // that can't be one of the user's own calendars' (ids repeat
          // across accounts).
          created = {
            ...made,
            id: `${sharedAccountId}:${made.id}`,
            originalId: made.id,
            accountId: sharedAccountId,
            accountName: client.getAccountInfo(sharedAccountId)?.name || sharedAccountId,
            isShared: true,
          };
          const localAccountId = get().accountClients?.find((a) => a.client === client)?.localAccountId;
          if (localAccountId) created = prefixCalendarsWithLocalAccount([created], localAccountId)[0];
        } else if (!created.accountId) {
          created = { ...created, accountId: client.getCalendarsAccountId?.() };
        }
        // The user's own one is added with its raw id; the next aggregated
        // refetch namespaces it and reconcileSelectedIds() remaps the
        // selection so it stays visible.
        set((state) => ({
          calendars: sortCalendars([...state.calendars, created]),
          selectedCalendarIds: created.isTasksOnly ? state.selectedCalendarIds : [...state.selectedCalendarIds, created.id],
          ...(kind ? { taskCalendarKinds: { ...state.taskCalendarKinds, [taskKindKey(subscriptionOwner(client), made.id)]: kind } } : {}),
        }));
        void calendarHooks.onCalendarChange.emit({ calendarId: created.id, change: 'created' });
        return created;
      } catch (error) {
        debug.error('Failed to create calendar:', error);
        set({ error: 'Failed to create calendar' });
        return null;
      }
    },

    removeCalendar: async (client, calendarId) => {
      set({ error: null });
      try {
        const { realId, targetAccountId, client: owner } = resolveCalendar(client, get().calendars, calendarId);
        client = owner;
        await client.deleteCalendar(realId, targetAccountId);
        set((state) => ({
          calendars: state.calendars.filter(c => c.id !== calendarId),
          selectedCalendarIds: state.selectedCalendarIds.filter(id => id !== calendarId),
          events: state.events.filter(e => !e.calendarIds?.[calendarId]),
        }));
        void calendarHooks.onCalendarChange.emit({ calendarId, change: 'removed' });
      } catch (error) {
        debug.error('Failed to delete calendar:', error);
        set({ error: 'Failed to delete calendar' });
        throw error;
      }
    },

    countCalendarEvents: async (client, calendarId) => {
      const { realId, targetAccountId, client: owner } = resolveCalendar(client, get().calendars, calendarId);
      // As clearCalendarEvents finds them.
      const events = await owner.getCalendarEvents(undefined, targetAccountId);
      return events.filter((event) => event.calendarIds?.[realId]).length;
    },

    clearCalendarEvents: async (client, calendarId) => {
      set({ error: null });
      // Raw ids of what is gone from the calendar, for a failure part way.
      const removed = new Set<string>();
      try {
        const { realId: realCalId, targetAccountId, client: owner } = resolveCalendar(client, get().calendars, calendarId);
        client = owner;
        let totalRemoved = 0;
        let firstRefusalMessage = '';
        // Loop to handle pagination (getCalendarEvents has a 1000 limit)
        let hasMore = true;
        while (hasMore) {
          // Query all events and filter client-side by calendarId
          // to avoid relying on server-side inCalendars filter support
          const allEvents = await client.getCalendarEvents(undefined, targetAccountId);
          const calendarEvents = allEvents.filter(e => e.calendarIds?.[realCalId]);
          if (calendarEvents.length === 0) break;

          const { idsToDelete, eventsToUnlink } = planEventRemoval(calendarEvents, realCalId);

          let removedThisPass = 0;
          if (idsToDelete.length > 0) {
            // Rejects on a method-level error or when nothing could be
            // destroyed; partial refusals are reported once below. (#434)
            const { destroyed, notDestroyed, failure } = await client.batchDeleteCalendarEvents(idsToDelete, targetAccountId);
            for (const id of destroyed) removed.add(id);
            if (failure) throw failure;
            removedThisPass += destroyed.length;
            const firstRefusal = Object.values(notDestroyed)[0];
            if (firstRefusal && !firstRefusalMessage) {
              firstRefusalMessage = firstRefusal.description || firstRefusal.type || 'server refused the request';
            }
          }
          for (const { id, calendarIds } of eventsToUnlink) {
            try {
              await client.updateCalendarEvent(id, { calendarIds } as Partial<CalendarEvent>, undefined, targetAccountId);
              removed.add(id);
              removedThisPass++;
            } catch (err) {
              debug.warn('calendar', 'Failed to unlink event from cleared calendar:', err);
            }
          }
          totalRemoved += removedThisPass;

          // If we couldn't remove anything, stop to avoid infinite loop -
          // and say why, instead of reporting "0 events cleared". (#434)
          if (removedThisPass === 0) {
            debug.warn('calendar', 'Could not clear any events, stopping. Remaining:', calendarEvents.length);
            throw new Error(
              firstRefusalMessage
                ? `Failed to clear calendar events: ${firstRefusalMessage}`
                : 'Failed to clear calendar events: the server did not remove any of them',
            );
          }

          // If we got fewer than the limit, we've fetched everything
          if (allEvents.length < 1000) hasMore = false;
        }

        set((state) => ({
          events: state.events.filter(e => !e.calendarIds?.[calendarId]),
        }));
        return totalRemoved;
      } catch (error) {
        debug.error('Failed to clear calendar events:', error);
        const message = error instanceof Error ? error.message : 'Failed to clear calendar events';
        set((state) => ({
          error: message,
          ...(removed.size > 0 && {
            events: state.events.filter((e) => !e.calendarIds?.[calendarId]
              || !(removed.has(e.originalId ?? e.id) || (e.baseEventId && removed.has(e.baseEventId)))),
          }),
        }));
        if (removed.size > 0) throw new CalendarPartlyClearedError(message, removed.size);
        throw error;
      }
    },
  };
}
