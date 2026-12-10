import { useCalendarStore } from "@/stores/calendar-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { applyEmailDeltaNow, reportNewInboxMail } from "@/stores/email/delta-sync";
import { fetchTagCountsForPush } from "@/stores/email/refresh-coalescing";
import { isUnscopedSearchActive } from "@/stores/email/search-helpers";
import { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

export let emailDeltaQueue: Promise<void> = Promise.resolve();

/** Overlapping state-change runs share one syncing/idle cycle (onSyncStateChange). */
export let syncRuns = 0;

export function createPushSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setPushConnected' | 'applyEmailDelta' | 'handleStateChange' | 'handleNewEmailNotification' | 'clearNewEmailNotification'> {
  return {
    // Push notification handlers
    setPushConnected: (connected) => {
      set({ isPushConnected: connected });
    },

    applyEmailDelta: (client, newState) => {
      // Serialise deltas: two pushes in quick succession must apply in order,
      // each against the sync state the previous one advanced to.
      const run = emailDeltaQueue.then(() => applyEmailDeltaNow(client, newState, get, set), () => applyEmailDeltaNow(client, newState, get, set));
      emailDeltaQueue = run.then(() => undefined, () => undefined);
      return run;
    },

    handleStateChange: async (change, client) => {
      syncRuns += 1;
      if (syncRuns === 1) void emailHooks.onSyncStateChange.emit({ state: 'syncing' });
      let syncError: string | null = null;
      try {
        // Update last push update timestamp
        set({ lastPushUpdate: Date.now() });

        // Get the current account ID from the client (assuming primary account)
        const accountId = client.getAccountId();

        // New mail for plugins. Read the list's baseline before the delta
        // below moves it past the new messages.
        const pushedEmailState = change.changed[accountId]?.Email;
        if (pushedEmailState) {
          const listSync = get().emailListSync;
          void reportNewInboxMail(
            client, accountId, pushedEmailState,
            listSync?.accountId === accountId ? listSync.state : undefined,
            get,
          );
        }

        // Changes may arrive for the client's primary account OR a delegated
        // shared/group owner it has access to. Active-account *view* concerns
        // (current email list, scheduled, calendar, filters) key off the primary
        // account only, but the mailbox-COUNT refresh must react to any changed
        // account: the active client's getAllMailboxes returns own + delegated
        // folders, and the unified-section counts project from that list. (#281)
        const accountChanges = change.changed[accountId];
        const anyMailboxChanged = Object.values(change.changed).some((c) => c?.Mailbox);

        // Handle Email state changes. A plain folder list is first resolved as
        // an Email/changes delta (RFC 8620 §5.2) against the state it was
        // loaded at - which also covers a shared folder whose owner account
        // changed - and only re-queried when the delta cannot be applied.
        const sync = get().emailListSync;
        const syncedAccountEmailState = sync ? change.changed[sync.accountId]?.Email : undefined;
        // A tag view and the sidebar tag badges span the own AND the group/shared
        // accounts (#1038), so an Email change in any of them concerns them.
        const anyEmailChanged = Object.values(change.changed).some((c) => c?.Email);
        const tagViewChanged = !!get().selectedKeyword && anyEmailChanged;
        // So does an "All folders" search (#1082).
        const unscopedSearchChanged = isUnscopedSearchActive(get()) && anyEmailChanged;
        // And the unified and cross-account views, which include group and
        // shared accounts (#1350).
        const unifiedViewChanged = get().isUnifiedView && anyEmailChanged;
        if (accountChanges?.Email || syncedAccountEmailState || tagViewChanged || unscopedSearchChanged || unifiedViewChanged) {
          // A delta that could not be read falls back to the full refresh.
          const applied = syncedAccountEmailState
            ? await get().applyEmailDelta(client, syncedAccountEmailState).catch(() => false)
            : false;
          if (!applied) {
            await get().refreshCurrentMailbox(client);
          }
          if (anyEmailChanged) {
            fetchTagCountsForPush(client, change, get);
          }
        }

        if (accountChanges?.EmailSubmission) {
          await get().refreshScheduledMetadata(client);
          if (get().isScheduledView) {
            await get().fetchScheduledEmails(client);
          }
        }

        // Handle Mailbox state changes - refresh mailbox list (own + delegated
        // shared folders), so both the active account's and its shared folders'
        // counters follow background activity.
        if (anyMailboxChanged) {
          const applied = await get().applyMailboxDelta(client, change.changed);
          if (!applied) {
            await get().fetchMailboxes(client);
          }
        }

        // Handle Calendar/CalendarEvent state changes - refresh calendar data
        if (accountChanges?.Calendar || accountChanges?.CalendarEvent) {
          const calendarStore = useCalendarStore.getState();
          if (calendarStore.supportsCalendar) {
            // A changed event reloads this account's events only, not the list
            // of calendars or the calendars shared with the user (#1857).
            if (accountChanges.Calendar) calendarStore.fetchCalendars(client);
            const { dateRange, selectedCalendarIds } = calendarStore;
            if (dateRange && selectedCalendarIds.length > 0) {
              if (accountChanges.Calendar) calendarStore.fetchEvents(client, dateRange.start, dateRange.end);
              else calendarStore.fetchEvents(client, dateRange.start, dateRange.end, { accountIds: [accountId] });
            }
            // Refresh tasks when calendar events change (e.g. task created via CalDAV)
            const { useTaskStore } = await import('@/stores/task-store');
            const taskStore = useTaskStore.getState();
            if (taskStore.tasks.length > 0 || calendarStore.viewMode === 'tasks') {
              taskStore.fetchTasks(client);
            }
          }
        }

        // Someone changed this user's access to one of their collections
        // (RFC 9670 ShareNotification): pull the notifications, the toaster
        // shows them and refreshes the affected list.
        if (Object.values(change.changed).some((c) => c?.ShareNotification)) {
          const { useShareNotificationStore } = await import('@/stores/share-notification-store');
          void useShareNotificationStore.getState().fetch(client);
        }

        // Another participant invited this user to, changed or cancelled an
        // event (CalendarEventNotification): same pull-and-toast flow.
        if (Object.values(change.changed).some((c) => c?.CalendarEventNotification)) {
          const { useCalendarEventNotificationStore } = await import('@/stores/calendar-event-notification-store');
          void useCalendarEventNotificationStore.getState().fetch(client);
        }

        // Handle SieveScript state changes - refresh filter rules
        if (accountChanges?.SieveScript) {
          const { useFilterStore } = await import('@/stores/filter-store');
          const filterStore = useFilterStore.getState();
          if (filterStore.isSupported) {
            filterStore.fetchFilters(client).catch((err) => {
              console.error('Failed to refresh filters:', err);
            });
          }
        }
      } catch (error) {
        console.error('Failed to handle state change:', error);
        syncError = error instanceof Error ? error.message : "Failed to handle push notification";
        set({ error: syncError });
      } finally {
        syncRuns -= 1;
        if (syncError !== null) {
          void emailHooks.onSyncStateChange.emit({ state: 'error', error: syncError });
        } else if (syncRuns === 0) {
          void emailHooks.onSyncStateChange.emit({ state: 'idle' });
        }
      }
    },

    handleNewEmailNotification: (email) => {
      // Set the new email notification state
      // This can be consumed by a toast component
      set({ newEmailNotification: email });
    },

    clearNewEmailNotification: () => {
      set({ newEmailNotification: null });
    },
  };
}
