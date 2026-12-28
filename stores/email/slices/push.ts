import { isClientOnScreen } from "@/stores/email/routing";
import type { StateChange } from "@/lib/jmap/core/protocol";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { useAuthStore } from "@/stores/auth-store";
import { emailHooks } from "@/lib/plugin-hooks";
import { applyEmailDeltaNow, reportNewInboxMail } from "@/stores/email/delta-sync";
import { firstPageIn, readListInTurn } from "@/stores/email/list-requests";
import { fetchTagCountsForPush } from "@/stores/email/refresh-coalescing";
import { isUnscopedSearchActive } from "@/stores/email/search-helpers";
import type { EmailStore, StoreGet, StoreSet } from "@/stores/email/types";

/** Overlapping state-change runs share one syncing/idle cycle (onSyncStateChange). */
let syncRuns = 0;

/** The kinds of data that changed in one account, as a push names them. */
type AccountChanges = StateChange['changed'][string] | undefined;

/**
 * Mail changed: new mail for plugins, and the list on screen. A plain folder
 * list is first resolved as an Email/changes delta (RFC 8620 §5.2) against
 * the state it was loaded at - which also covers a shared folder whose owner
 * account changed - and only re-queried when the delta cannot be applied.
 */
async function followEmailChange(client: IJMAPClient, change: StateChange, accountId: string, get: StoreGet): Promise<void> {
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

  if (await followListChange(client, change, get)) fetchTagCountsForPush(client, change, get);
}

/**
 * The list one store shows, after a push of the login `client` is of: patched, or asked
 * for again. False when the change is about other mail.
 */
export async function followListChange(client: IJMAPClient, change: StateChange, get: StoreGet): Promise<boolean> {
  // A tag view and the sidebar tag badges span the own AND the group/shared
  // accounts (#1038), so an Email change in any of them concerns them.
  const anyEmailChanged = Object.values(change.changed).some((c) => c?.Email);
  if (!anyEmailChanged) return false;
  // A first page on its way may be older than this change or newer: once it
  // is in, its state tells whether there is anything left to ask for.
  await firstPageIn(get);
  const sync = get().emailListSync;
  const syncedAccountEmailState = sync ? change.changed[sync.accountId]?.Email : undefined;
  const tagViewChanged = !!get().selectedKeyword && anyEmailChanged;
  // So does an "All folders" search (#1082).
  const unscopedSearchChanged = isUnscopedSearchActive(get()) && anyEmailChanged;
  // And the unified and cross-account views, which include group and
  // shared accounts (#1350).
  const unifiedViewChanged = get().isUnifiedView && anyEmailChanged;
  if (!(change.changed[client.getAccountId()]?.Email || syncedAccountEmailState || tagViewChanged || unscopedSearchChanged || unifiedViewChanged)) return false;
  // A delta that could not be read falls back to the full refresh.
  const applied = syncedAccountEmailState
    ? await get().applyEmailDelta(client, syncedAccountEmailState).catch(() => false)
    : false;
  if (!applied) {
    await get().refreshCurrentMailbox(client);
  }
  return true;
}

/**
 * Folders changed: the folder list (own + delegated shared folders), so the
 * active account's and its shared folders' counters follow background activity.
 */
export async function followFolderChange(client: IJMAPClient, change: StateChange, get: StoreGet): Promise<void> {
  if (!Object.values(change.changed).some((c) => c?.Mailbox)) return;
  const applied = await get().applyMailboxDelta(client, change.changed);
  if (!applied) await get().fetchMailboxes(client);
}

/** Calendars or events changed: this account's events, the calendars when they changed, and the tasks shown. */
async function followCalendarChange(client: IJMAPClient, accountChanges: NonNullable<AccountChanges>, accountId: string): Promise<void> {
  const { useCalendarStore } = await import('@/stores/calendar-store');
  const calendarStore = useCalendarStore.getState();
  if (!calendarStore.supportsCalendar) return;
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

/**
 * Sharing notifications: someone changed this user's access to one of their
 * collections (RFC 9670 ShareNotification), or another participant invited
 * this user to, changed or cancelled an event (CalendarEventNotification).
 * The notifications are pulled; their toasters show them.
 */
async function followNotificationChanges(client: IJMAPClient, change: StateChange, get: StoreGet): Promise<void> {
  // Switched away while the rest of the push was followed: the toasters show the login on screen.
  if (!isClientOnScreen(get, client)) return;
  if (Object.values(change.changed).some((c) => c?.ShareNotification)) {
    const { useShareNotificationStore } = await import('@/stores/share-notification-store');
    void useShareNotificationStore.getState().fetch(client);
  }
  if (Object.values(change.changed).some((c) => c?.CalendarEventNotification)) {
    const { useCalendarEventNotificationStore } = await import('@/stores/calendar-event-notification-store');
    void useCalendarEventNotificationStore.getState().fetch(client);
  }
}

/** Sieve scripts changed: the filter rules, which the store holds for the active login only. */
async function followSieveChange(client: IJMAPClient): Promise<void> {
  const { useFilterStore } = await import('@/stores/filter-store');
  const filterStore = useFilterStore.getState();
  if (filterStore.isSupported && useAuthStore.getState().client === client) {
    filterStore.fetchFilters(client, undefined, { background: true }).catch((err) => {
      console.error('Failed to refresh filters:', err);
    });
  }
}

/**
 * Follows one push. Changes may arrive for the client's primary account OR
 * a delegated shared/group owner it has access to. Active-account *view*
 * concerns (scheduled, calendar, filters) key off the primary account only,
 * but the mailbox-COUNT refresh reacts to any changed account: the active
 * client's getAllMailboxes returns own + delegated folders, and the
 * unified-section counts project from that list. (#281)
 */
async function followStateChange(client: IJMAPClient, change: StateChange, get: StoreGet): Promise<void> {
  const accountId = client.getAccountId();
  const accountChanges = change.changed[accountId];

  await followEmailChange(client, change, accountId, get);

  if (accountChanges?.EmailSubmission) {
    await get().refreshScheduledMetadata(client);
    if (get().isScheduledView) {
      await get().fetchScheduledEmails(client);
    }
  }

  await followFolderChange(client, change, get);

  if (accountChanges?.Calendar || accountChanges?.CalendarEvent) {
    await followCalendarChange(client, accountChanges, accountId);
  }
  await followNotificationChanges(client, change, get);
  if (accountChanges?.SieveScript) {
    await followSieveChange(client);
  }
}

export function createPushSlice(set: StoreSet, get: StoreGet): Pick<EmailStore, 'setPushConnected' | 'applyEmailDelta' | 'handleStateChange' | 'handleNewEmailNotification' | 'clearNewEmailNotification'> {
  return {
    // Push notification handlers
    setPushConnected: (connected) => {
      set({ isPushConnected: connected });
    },

    applyEmailDelta: (client, newState) => {
      // A fetch through a login not on screen has nothing to show here (isClientOnScreen).
      if (!isClientOnScreen(get, client)) return Promise.resolve(false);
      // In turn: two pushes in quick succession must apply in order, each
      // against the sync state the previous one advanced to.
      return readListInTurn(get, () => applyEmailDeltaNow(client, newState, get, set));
    },

    handleStateChange: async (change, client) => {
      syncRuns += 1;
      if (syncRuns === 1) void emailHooks.onSyncStateChange.emit({ state: 'syncing' });
      let syncError: string | null = null;
      try {
        await followStateChange(client, change, get);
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
      set({ newEmailNotification: email });
    },

    clearNewEmailNotification: () => {
      set({ newEmailNotification: null });
    },
  };
}
