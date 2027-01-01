import { debug } from '@/lib/debug';
import { expandRecurringEvents } from '@/lib/recurrence-expansion';
import { parseISO } from 'date-fns';
import { calendarHooks } from '@/lib/plugin-hooks';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { isCalendarEventArray, isFetchRange } from '@/lib/plugin-calendar-hooks';
import type { CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';
import { prefixEventsWithLocalAccount } from '@/stores/calendar/routing';
import { withoutDuplicateCalendarEvents } from '@/stores/calendar/slices/calendar-list';

// Re-runs the most recent range fetch. Synthetic occurrence ids are
// positional and reshuffle whenever a series' overrides change, so after
// mutating an occurrence (or a base event with occurrences in view) the
// visible range is reloaded to pick up the new ids; the optimistic store
// update stays in place until then. Only the account written to is
// reloaded: a reload of every calendar shared with the user took seconds
// after each save (#1857). Concurrent callers for one account share a fetch.
let refetchVisibleRange: ((accountId: string | undefined) => Promise<void>) | null = null;
let refetchVisibleRangeInFlight: { accountId: string | undefined; promise: Promise<void> } | null = null;

// Range loads overlap when the view moves on while one is still out. Only the
// latest writes the store - its events, its range and whether it failed; an
// earlier one that finishes after it, well or not, is dropped.
let rangeLoadSeq = 0;

/** `accountId`: the JMAP account the change was written to (undefined: the own one). */
export async function refetchAfterOccurrenceMutation(accountId: string | undefined): Promise<void> {
  if (!refetchVisibleRange) return;
  if (!refetchVisibleRangeInFlight || refetchVisibleRangeInFlight.accountId !== accountId) {
    const inFlight: { accountId: string | undefined; promise: Promise<void> } = {
      accountId,
      promise: refetchVisibleRange(accountId)
        .catch((error) => {
          debug.error('Failed to refresh events after an occurrence change:', error);
        })
        .finally(() => {
          if (refetchVisibleRangeInFlight === inFlight) refetchVisibleRangeInFlight = null;
        }),
    };
    refetchVisibleRangeInFlight = inFlight;
  }
  await refetchVisibleRangeInFlight.promise;
}

/**
 * The range to ask the server for, after onBeforeFetchEvents. A plugin that
 * returns something other than two dates gets the user's range, so a broken
 * plugin can't make the calendar load every event there is.
 */
async function pluginFetchRange(start: string, end: string): Promise<{ start: string; end: string }> {
  if (calendarHooks.onBeforeFetchEvents.size === 0) return { start, end };
  const range = await calendarHooks.onBeforeFetchEvents.transform({ start, end });
  if (isFetchRange(range)) return { start: range.start, end: range.end };
  debug.error('onBeforeFetchEvents returned an invalid range', range);
  return { start, end };
}

// Cross-tab notification when an event moves between accounts so another tab
// in the same browser refreshes both accounts immediately instead of waiting
// for a shared-account poll.
const CALENDAR_SYNC_CHANNEL = 'bulwark-calendar-sync';

export function notifyCalendarMoved(accountIds: string[]): void {
  if (typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(CALENDAR_SYNC_CHANNEL);
    channel.postMessage({ type: 'event-moved', accountIds });
    channel.close();
  } catch {
    // Ignore environments where BroadcastChannel is unavailable or closed.
  }
}

export function subscribeCalendarMoveBroadcast(onMove: (accountIds: string[]) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => {};
  try {
    const channel = new BroadcastChannel(CALENDAR_SYNC_CHANNEL);
    channel.onmessage = (e: MessageEvent) => {
      if (e.data?.type === 'event-moved' && Array.isArray(e.data.accountIds)) {
        onMove(e.data.accountIds as string[]);
      }
    };
    return () => { channel.close(); };
  } catch {
    return () => {};
  }
}

export function cancelEventLoads() {
  refetchVisibleRange = null;
  // A load still out for the account being left must not land.
  rangeLoadSeq++;
}

export function createEventRangeSlice(set: CalendarStoreSet, get: () => CalendarStore): Pick<CalendarStore,
  'fetchEvents' | 'fetchAllAccountsEvents'
> {
  return {
    fetchEvents: async (client, start, end, options) => {
      const merged = get().accountClients;
      if (merged) return get().fetchAllAccountsEvents(merged, start, end, options);
      const epoch = currentStoreEpoch();
      refetchVisibleRange = async (accountId) => get().fetchEvents(client, start, end, {
        silent: true,
        accountIds: [accountId ?? client.getCalendarsAccountId()],
      });
      // Some accounts only, when the events on screen are this range's
      // (after a failed load they are the range's before) and no plugin
      // adds to them.
      const range = get().dateRange;
      const accountIds = options?.accountIds && calendarHooks.onFetchingEvents.size === 0
        && range?.start === start && range.end === end && !get().eventsLoadError
        ? options.accountIds
        : undefined;
      const seq = ++rangeLoadSeq;
      set(options?.silent ? { error: null } : { isLoadingEvents: true, error: null });

      try {
        const serverRange = await pluginFetchRange(start, end);
        const rangeFilter = { after: serverRange.start, before: serverRange.end };
        let rawEvents = accountIds
          ? await client.queryAllCalendarEvents(rangeFilter, undefined, undefined, { accountIds })
          : await client.queryAllCalendarEvents(rangeFilter)
        const editedEvents = await calendarHooks.onFetchingEvents.transform(rawEvents);
        if(calendarHooks.onFetchingEvents.size > 0){
          if(!isCalendarEventArray(editedEvents)){
            debug.error('returned events by a plugin are not a valid CalendarEvent array', rawEvents);
          }else{
            rawEvents = editedEvents;
          }
        }
        if (seq !== rangeLoadSeq || currentStoreEpoch() !== epoch) return;
        // Filter out malformed events missing required 'start' field, or
        // whose start string fails to parse (would otherwise crash format()
        // calls in the rendering path - #316).
        const validEvents = rawEvents.filter(e =>
          typeof e.start === 'string' && e.start && !isNaN(parseISO(e.start).getTime())
        );
        const droppedEvents = rawEvents.length - validEvents.length;
        // Expand recurring series that came back unexpanded - from a server
        // without synthetic-id support (lib/recurrence-instances.ts) or one
        // that ignores expandRecurrences. Occurrences the server already
        // expanded pass through untouched.
        const events = expandRecurringEvents(validEvents, start, end);
        debug.log('calendar', 'Calendar fetchEvents completed', {
          start,
          end,
          rawCount: rawEvents.length,
          validCount: validEvents.length,
          expandedCount: events.length,
          droppedEvents,
        });
        if (droppedEvents > 0) {
          debug.warn('calendar', 'Calendar fetchEvents dropped malformed events without a start field', { droppedEvents });
        }
        if (accountIds) {
          const reloaded = new Set(accountIds);
          const primaryId = client.getCalendarsAccountId();
          // If a newly arrived event shares a uid with an event still cached
          // under another (non-reloaded) account, that event may have just
          // been moved out of the other account (e.g. a shared calendar that
          // gets no SSE push). Refetch those accounts silently right away so a
          // second browser doesn't show two copies until the next poll.
          const newUids = new Set(events.map((e) => e.uid).filter((u): u is string => Boolean(u)));
          const collidingAccounts = new Set<string>();
          if (!options?.fromUidCollision && newUids.size > 0) {
            for (const existing of get().events) {
              const acc = existing.accountId ?? primaryId;
              if (!reloaded.has(acc) && existing.uid && newUids.has(existing.uid)) {
                collidingAccounts.add(acc);
              }
            }
          }
          set((state) => ({
            events: [...state.events.filter((e) => !reloaded.has(e.accountId ?? primaryId)), ...events],
            isLoadingEvents: false,
            eventsLoadError: false,
          }));
          if (collidingAccounts.size > 0) {
            void get().fetchEvents(client, start, end, {
              silent: true,
              accountIds: Array.from(collidingAccounts),
              fromUidCollision: true,
            });
          }
          return;
        }
        set({ events, isLoadingEvents: false, eventsLoadError: false, dateRange: { start, end } });
      } catch (error) {
        if (currentStoreEpoch() !== epoch) return;
        debug.error('Failed to fetch events:', error);
        if (seq !== rangeLoadSeq) return;
        // Keep the events already on screen - an empty grid would read as
        // "no events" - and take the range as asked for, so a push or a
        // refresh reloads it rather than the one loaded before.
        set({ eventsLoadError: true, isLoadingEvents: false, dateRange: { start, end } });
      }
    },

    fetchAllAccountsEvents: async (accounts, start, end, options) => {
      const epoch = currentStoreEpoch();
      refetchVisibleRange = () => get().fetchAllAccountsEvents(accounts, start, end, { silent: true });
      const seq = ++rangeLoadSeq;
      set(options?.silent ? { error: null } : { isLoadingEvents: true, error: null });
      try {
        const serverRange = await pluginFetchRange(start, end);
        let failed = false;
        const results = await Promise.all(
          accounts.map(async ({ client, localAccountId }) => {
            try {
              let raw = await client.queryAllCalendarEvents({ after: serverRange.start, before: serverRange.end })
              const edited = await calendarHooks.onFetchingEvents.transform(raw);
              if(calendarHooks.onFetchingEvents.size > 0){
                if(!isCalendarEventArray(edited)){
                  debug.error('returned events by a plugin are not a valid CalendarEvent array', raw);
                }else{
                  raw = edited;
                }
              }
              const valid = raw.filter(e =>
                typeof e.start === 'string' && e.start && !isNaN(parseISO(e.start).getTime())
              );
              const expanded = expandRecurringEvents(valid, start, end);
              return prefixEventsWithLocalAccount(expanded, localAccountId);
            } catch (error) {
              debug.error(`Failed to fetch events for account ${localAccountId}:`, error);
              failed = true;
              // Keep what this account showed instead of blanking it.
              return get().events.filter(e => e.localAccountId === localAccountId);
            }
          }),
        );
        if (seq !== rangeLoadSeq || currentStoreEpoch() !== epoch) return;
        set({
          events: withoutDuplicateCalendarEvents(results.flat()),
          isLoadingEvents: false,
          eventsLoadError: failed,
          dateRange: { start, end },
        });
      } catch (error) {
        if (currentStoreEpoch() !== epoch) return;
        debug.error('Failed to fetch all-account events:', error);
        if (seq !== rangeLoadSeq) return;
        set({ eventsLoadError: true, isLoadingEvents: false, dateRange: { start, end } });
      }
    },
  };
}
