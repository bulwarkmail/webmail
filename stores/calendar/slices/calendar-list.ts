import type { Calendar } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { sortCalendars } from '@/lib/calendar-sort';
import { mailServerKey } from '@/lib/offline/state';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { sharedLoad } from '@/lib/shared-load';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';
import { buildCrossAccountIdPrefix } from '@/lib/cross-account-ids';
import { prefixCalendarsWithLocalAccount } from '@/stores/calendar/routing';
import { subscriptionOwner, withTaskKinds, prunedTaskKinds } from '@/stores/calendar/calendar-kinds';
import { loginOfClient } from '@/lib/account-utils';
import { useAccountStore } from '@/stores/account-store';
import { migrateLocalVisibility, visibleSelection } from '@/stores/calendar/slices/visibility';

function shareRightsScore(calendar: Calendar): number {
  const r = calendar.myRights;
  if (!r || r.mayWriteAll) return 3;
  if (r.mayWriteOwn) return 2;
  return 1;
}

/**
 * A calendar one login sees as shared that another signed-in login owns
 * shows once, under its owner (pim-12): listed twice, each of its events
 * showed twice in the grid. One shared with several signed-in logins and
 * owned by none (a group's calendar, #1676) shows once, keeping the copy
 * with the strongest write rights (and preserving order on a tie). `serverOf`
 * names a calendar's server: account ids repeat across servers.
 */
function withoutOwnedElsewhere(calendars: Calendar[], serverOf: (calendar: Calendar) => string = () => ''): Calendar[] {
  const key = (c: Calendar) => `${serverOf(c)}|${c.accountId}|${c.accountName ?? ''}|${c.originalId ?? c.id}`;
  const owned = new Set(calendars.filter((c) => !c.isShared && c.accountId).map(key));
  const bestShared = new Map<string, Calendar>();
  for (const cal of calendars) {
    if (!cal.isShared || !cal.accountId) continue;
    const k = key(cal);
    if (owned.has(k)) continue;
    const prev = bestShared.get(k);
    if (!prev || shareRightsScore(cal) > shareRightsScore(prev)) {
      bestShared.set(k, cal);
    }
  }
  return calendars.filter((c) => {
    if (!c.isShared || !c.accountId) return true;
    const k = key(c);
    return !owned.has(k) && bestShared.get(k) === c;
  });
}

// Ids and metadata of the calendars withoutOwnedElsewhere left out of the last
// load of several logins. Their events and tasks are the kept calendar's as
// another login sees them, so they stay out of the stores too: the grid hides
// them with the calendar, but tasks, reminders and search read every item.
let duplicateCalendarIds = new Set<string>();
let duplicateCalendarsById = new Map<string, Calendar>();

export function isDuplicateCalendarId(calendarId: string): boolean {
  return duplicateCalendarIds.has(calendarId);
}

export function getDuplicateCalendar(calendarId: string): Calendar | undefined {
  return duplicateCalendarsById.get(calendarId);
}

export function clearDuplicateCalendars(): void {
  duplicateCalendarIds = new Set();
  duplicateCalendarsById = new Map();
}

export function withoutDuplicateCalendarEvents<T extends { calendarIds?: Record<string, boolean> }>(items: T[]): T[] {
  if (duplicateCalendarIds.size === 0) return items;
  return items.filter((item) => {
    const ids = Object.keys(item.calendarIds ?? {});
    return ids.length === 0 || ids.some((id) => !duplicateCalendarIds.has(id));
  });
}

// Each calendar list load gets a number: only the latest one's answer is
// kept, so a one-login load that answers after the merged one (pim-12)
// doesn't put plain ids back.
let calendarsLoadSeq = 0;

// Each load also looks into every calendar for the ones that hold only tasks.
const loadList = sharedLoad((client: IJMAPClient, options: { background?: boolean }) => client.getAllCalendarsWithFailures(options));

/** The calendars listed before from accounts that could not be loaded this time: unknown, not gone. */
function notLoadedAgain(calendars: Calendar[], unloadedPrefixes: string[]): Calendar[] {
  return calendars.filter((c) => unloadedPrefixes.some((prefix) => c.id.startsWith(prefix)));
}

export function createCalendarListSlice(set: CalendarStoreSet, get: () => CalendarStore): Pick<CalendarStore,
  'setSupported' | 'setAccountClients' | 'fetchParticipantIdentities' | 'setDefaultParticipantIdentity' | 'fetchCalendars' | 'fetchAllAccountsCalendars'
> {
  return {
    setSupported: (supported) => set({ supportsCalendar: supported }),

    setAccountClients: (accounts, activeLocalAccountId) => {
      set({ accountClients: accounts && accounts.length > 0 ? accounts : null, accountClientsActiveId: activeLocalAccountId ?? null });
    },

    fetchParticipantIdentities: async (client) => {
      if (!client.getParticipantIdentities) return;
      try {
        set({ participantIdentities: await client.getParticipantIdentities() });
      } catch (error) {
        // Servers without ParticipantIdentity (pre-draft) reject the method;
        // the organizer then falls back to the login addresses.
        debug.log('calendar', 'ParticipantIdentity/get unavailable:', error);
      }
    },

    setDefaultParticipantIdentity: async (client, id) => {
      if (!client.setDefaultParticipantIdentity) return;
      await client.setDefaultParticipantIdentity(id);
      set((state) => ({
        participantIdentities: state.participantIdentities.map((i) => ({ ...i, isDefault: i.id === id })),
      }));
    },

    // Every fetch below captures the store epoch before awaiting the server
    // and drops its result once the stores were cleared for another account
    // (lib/store-epoch.ts): a slow answer for account A must not become
    // account B's calendar list or month view.
    fetchCalendars: async (client, options) => {
      const merged = get().accountClients;
      const { joinRunning, ...request } = options ?? {};
      if (merged) return get().fetchAllAccountsCalendars(merged, get().accountClientsActiveId, { joinRunning });
      const epoch = currentStoreEpoch();
      const seq = ++calendarsLoadSeq;
      set({ isLoading: true, error: null });
      // Identities are independent of the calendar list; load them
      // alongside without blocking the grid.
      void get().fetchParticipantIdentities(client);
      try {
        // Throws when the primary account fails, so a failed fetch leaves the
        // list and the selection as they were.
        const { calendars: fetched, failedAccountIds } = await loadList(client, request, { changed: joinRunning ? undefined : 'at once' });
        if (currentStoreEpoch() !== epoch || seq !== calendarsLoadSeq) return;
        // Shared calendars' ids are <accountId>:<id> (getAllCalendars).
        const unloadedPrefixes = failedAccountIds.map((accountId) => accountId + ':');
        const listed = [...fetched, ...notLoadedAgain(get().calendars, unloadedPrefixes)];
        // The login is only asked for when a calendar was made for tasks here.
        const knownKinds = get().taskCalendarKinds;
        const owner = Object.keys(knownKinds).length > 0 ? subscriptionOwner(client) : '';
        const taskCalendarKinds = owner ? prunedTaskKinds(knownKinds, [owner], listed, () => owner) : knownKinds;
        clearDuplicateCalendars();
        const calendars = sortCalendars(withTaskKinds(listed, taskCalendarKinds, () => owner));
        set({
          calendars,
          taskCalendarKinds,
          isLoading: false,
          ...visibleSelection(get(), calendars, unloadedPrefixes, loginOfClient(client, useAccountStore.getState().accounts)),
        });
        migrateLocalVisibility();
      } catch (error) {
        if (currentStoreEpoch() !== epoch || seq !== calendarsLoadSeq) return;
        debug.error('Failed to fetch calendars:', error);
        set({ error: 'Failed to load calendars', isLoading: false });
      }
    },

    fetchAllAccountsCalendars: async (accounts, activeLocalAccountId, options) => {
      const epoch = currentStoreEpoch();
      const seq = ++calendarsLoadSeq;
      // The error stays until a load works: while one account is out of reach, it is said once.
      set({ isLoading: true });
      try {
        let failed = false;
        // Id prefixes of the calendars that could not be loaded this time.
        const unloadedPrefixes: string[] = [];
        // The logins whose own calendars were listed, for the task kinds.
        // Only asked for when a calendar was made for tasks here.
        const knownKinds = get().taskCalendarKinds;
        const hasKinds = Object.keys(knownKinds).length > 0;
        const listedOwners: string[] = [];
        const owners = new Map(hasKinds ? accounts.map(({ client, localAccountId }) => [localAccountId, subscriptionOwner(client)]) : []);
        const ownerOf = (calendar: Calendar) => (calendar.localAccountId ? owners.get(calendar.localAccountId) : undefined);
        const results = await Promise.all(
          accounts.map(async ({ client, localAccountId }) => {
            const prefix = buildCrossAccountIdPrefix(localAccountId);
            try {
              const { calendars: list, failedAccountIds } = await loadList(client, {}, { changed: options?.joinRunning ? undefined : 'at once' });
              if (hasKinds) listedOwners.push(owners.get(localAccountId) ?? '');
              unloadedPrefixes.push(...failedAccountIds.map((accountId) => `${prefix}${accountId}:`));
              return prefixCalendarsWithLocalAccount(list, localAccountId);
            } catch (error) {
              debug.error(`Failed to fetch calendars for account ${localAccountId}:`, error);
              failed = true;
              unloadedPrefixes.push(prefix);
              return [] as Calendar[];
            }
          }),
        );
        if (currentStoreEpoch() !== epoch || seq !== calendarsLoadSeq) return;
        const servers = new Map(accounts.map(({ client, localAccountId }) => [localAccountId, mailServerKey(client.getServerUrl?.() ?? '')]));
        const all = [...results.flat(), ...notLoadedAgain(get().calendars, unloadedPrefixes)];
        const fetched = withoutOwnedElsewhere(all, (c) => servers.get(c.localAccountId ?? '') ?? '');
        const keptIds = new Set(fetched.map((c) => c.id));
        const dropped = all.filter((c) => !keptIds.has(c.id));
        duplicateCalendarIds = new Set(dropped.map((c) => c.id));
        duplicateCalendarsById = new Map(dropped.map((c) => [c.id, c]));
        if (duplicateCalendarIds.size > 0) {
          void import('@/stores/task-store').then(({ reloadTasksIfUsingDuplicateCalendars }) => {
            reloadTasksIfUsingDuplicateCalendars();
          });
        }
        const shownEvents = get().events;
        const events = withoutDuplicateCalendarEvents(shownEvents);
        const taskCalendarKinds = hasKinds ? prunedTaskKinds(knownKinds, listedOwners.filter(Boolean), fetched, ownerOf) : knownKinds;
        const calendars = sortCalendars(withTaskKinds(fetched, taskCalendarKinds, ownerOf));

        set({
          calendars,
          taskCalendarKinds,
          isLoading: false,
          error: failed ? 'Failed to load calendars' : null,
          ...(events.length !== shownEvents.length ? { events } : {}),
          ...visibleSelection(get(), calendars, unloadedPrefixes, activeLocalAccountId ?? null, activeLocalAccountId ?? undefined),
        });
        migrateLocalVisibility();
      } catch (error) {
        if (currentStoreEpoch() !== epoch || seq !== calendarsLoadSeq) return;
        debug.error('Failed to fetch all-account calendars:', error);
        set({ error: 'Failed to load calendars', isLoading: false });
      }
    },
  };
}
