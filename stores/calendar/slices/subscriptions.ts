import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { feedChanged, feedFields } from '@/lib/calendar-feed-diff';
import { reconcileIcsUtcTimes } from '@/lib/ics-utc-times';
import { generateUUID } from '@/lib/uuid';
import { apiFetch } from '@/lib/browser-navigation';
import { explainServerAuthError } from '@/lib/server-auth-status';
import { sortCalendars } from '@/lib/calendar-sort';
import { calendarHooks } from '@/lib/plugin-hooks';
import { parseSyncedSubscriptions, parseSubscriptionTombstones, mergeSyncedSubscriptions } from '@/lib/calendar-subscription-sync';
import { noteRefreshed, oneTabChecks, refreshedInAnyTab } from '@/lib/ical-subscription-refresh';
import type { CalendarStoreSet, ICalSubscription, CalendarStore } from '@/stores/calendar/types';
import { isCalendarOfSubscription, subscriptionOwner } from '@/stores/calendar/calendar-kinds';
import { planEventRemoval } from '@/stores/calendar/event-removal';
import { withNextSortOrder } from '@/stores/calendar/slices/calendars';
import { importEventsUnhooked, reloadImportedEvents } from '@/stores/calendar/event-import';
import { publishFeedMirrorIds } from '@/lib/calendar-feed-mirrors';

// In-flight refresh dedup. Concurrent callers (auto-interval +
// manual refresh, two account-switch reloads, etc.) share the same
// promise instead of double-fetching and racing the diff/import phase.
const refreshInFlight = new Map<string, Promise<void>>();
// Subscriptions whose first fetch is running inside addICalSubscription.
const subscriptionsBeingAdded = new Set<string>();

/**
 * Whether `client` may act on `sub`: refresh it (a destructive diff of the
 * calendar's events), rename or delete its calendar. A subscription owned
 * by this login may. One with another owner may not. One without an owner
 * (created before owners were recorded) is adopted only when its calendar
 * id and name both exist in this account - a bare id match would name an
 * unrelated calendar in another account or on another server.
 */
async function claimSubscription(client: IJMAPClient, sub: ICalSubscription, set: CalendarStoreSet): Promise<boolean> {
  const owner = subscriptionOwner(client);
  if (sub.owner) return sub.owner === owner;
  if (sub.accountId && sub.accountId !== client.getAccountId()) return false;
  let calendars: Calendar[];
  try {
    calendars = await client.getCalendars();
  } catch {
    return false;
  }
  const found = calendars.some((c) => (c.originalId ?? c.id) === sub.calendarId && c.name === sub.name);
  if (!found) return false;
  set((state) => ({
    icalSubscriptions: state.icalSubscriptions.map((s) => (s.id === sub.id ? { ...s, owner } : s)),
  }));
  return true;
}

async function readSubscription(client: IJMAPClient, sub: ICalSubscription) {
  const response = await apiFetch('/api/fetch-ical', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ url: sub.url }),
  });

  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    throw new Error(explainServerAuthError(response.status, data.error, 'Failed to fetch calendar'));
  }

  const text = await response.text();
  const file = new File([text], 'subscription.ics', { type: 'text/calendar' });
  const uploaded = await client.uploadBlob(file);
  const accountId = client.getCalendarsAccountId();
  return reconcileIcsUtcTimes(await client.parseCalendarEvents(accountId, uploaded.blobId), text);
}

async function removeStaleEvents(client: IJMAPClient, sub: ICalSubscription, staleEvents: CalendarEvent[]) {
  const { idsToDelete, eventsToUnlink } = planEventRemoval(staleEvents, sub.calendarId);
  if (idsToDelete.length > 0) {
    const { failure } = await client.batchDeleteCalendarEvents(idsToDelete);
    if (failure) throw failure;
  }
  for (const { id, calendarIds } of eventsToUnlink) {
    try {
      await client.updateCalendarEvent(id, { calendarIds } as Partial<CalendarEvent>);
    } catch (err) {
      debug.warn('calendar', 'Failed to unlink stale event from subscription calendar:', err);
    }
  }
}

async function syncSubscription(
  client: IJMAPClient, sub: ICalSubscription, set: CalendarStoreSet, get: () => CalendarStore,
) {
  const subscriptionId = sub.id;
  const parsedEvents = await readSubscription(client, sub);
  // Fetch ALL server-side events and filter client-side for this calendar
  // (avoids relying on server-side inCalendars filter support)
  const allServerEvents = await client.getCalendarEvents();
  const serverEvents = allServerEvents.filter(e => e.calendarIds?.[sub.calendarId]);

  // Build a map of incoming UIDs for diffing
  const incomingUids = new Set(parsedEvents.map(e => e.uid).filter(Boolean));

  // Build a map of existing UIDs on server
  const existingByUid = new Map<string, CalendarEvent[]>();
  for (const e of serverEvents) {
    if (e.uid) {
      const list = existingByUid.get(e.uid) || [];
      list.push(e);
      existingByUid.set(e.uid, list);
    }
  }

  // Events no longer in the feed. If an event lives only in the
  // subscription calendar, delete it. If it is also linked to other
  // calendars (importEvents links by UID), only unlink the
  // subscription calendar so we don't cascade-delete the user's
  // personal copy.
  const staleEvents = serverEvents.filter(e => !e.uid || !incomingUids.has(e.uid));
  await removeStaleEvents(client, sub, staleEvents);

  // Events still in the feed take what the feed changed (time, title,
  // place, recurrence, ...). Only those in the subscription calendar
  // alone: one also linked to another calendar is the user's own
  // event with the same UID (see importEventsUnhooked) and stays.
  const keptUids = new Set(parsedEvents.map(e => e.uid).filter((uid): uid is string =>
    !!uid && !!existingByUid.get(uid)?.some(e => Object.keys(e.calendarIds || {}).length === 1)));
  if (keptUids.size > 0) {
    const stored = await client.queryCalendarEvents({ inCalendar: sub.calendarId });
    for (const incoming of parsedEvents) {
      if (!incoming.uid || !keptUids.delete(incoming.uid)) continue;
      const current = stored.find(e => e.uid === incoming.uid && Object.keys(e.calendarIds || {}).length === 1);
      if (!current || !feedChanged(incoming, current)) continue;
      try {
        await client.updateCalendarEvent(current.originalId || current.id, feedFields(incoming), false);
      } catch (err) {
        debug.warn('calendar', 'Failed to apply a feed change to a subscribed event:', err);
      }
    }
  }

  // Import only events that don't already exist on server
  const eventsToImport = parsedEvents.filter(e => !e.uid || !existingByUid.has(e.uid));

  // Import new events (importEvents will re-fetch all events at the end)
  if (eventsToImport.length > 0) {
    await importEventsUnhooked(client, eventsToImport, sub.calendarId);
  } else {
    // No new events to import, but stale ones may have been deleted
    // Re-fetch to reflect deletions
    await reloadImportedEvents(client);
  }

  // Update last refreshed timestamp, here and for the other tabs
  const refreshedAt = new Date();
  set((state) => ({
    icalSubscriptions: state.icalSubscriptions.map(s =>
      s.id === subscriptionId ? { ...s, lastRefreshed: refreshedAt.toISOString() } : s
    ),
  }));
  noteRefreshed(subscriptionId, refreshedAt.getTime(), get().icalSubscriptions.map((s) => s.id));
}

/** The ids under which the calendar of `sub`, a subscription of `client`'s login, is listed. */
function listedCalendarIds(state: CalendarStore, client: IJMAPClient, sub: ICalSubscription): Set<string> {
  const owner = subscriptionOwner(client);
  const otherLogins = new Set(
    (state.accountClients ?? []).filter((a) => subscriptionOwner(a.client) !== owner).map((a) => a.localAccountId),
  );
  return new Set([
    sub.calendarId,
    ...state.calendars
      .filter((c) => isCalendarOfSubscription(sub, c) && !(c.localAccountId && otherLogins.has(c.localAccountId)))
      .map((c) => c.id),
  ]);
}

export function createSubscriptionsSlice(
  set: CalendarStoreSet,
  get: () => CalendarStore,
  subscriptionFeedUrl: (url: string) => string,
): Pick<CalendarStore,
  'isSubscriptionCalendar' | 'addICalSubscription' | 'updateICalSubscription' | 'removeICalSubscription' | 'applySyncedState' | 'refreshICalSubscription' | 'refreshAllSubscriptions' | 'forgetICalSubscriptions' | 'clearICalSubscriptions'
> {
  return {
    // iCal subscriptions
    isSubscriptionCalendar: (calendarId) => {
      const subs = get().icalSubscriptions;
      // Fast path: exact match (single-account, or a sub stored with the same
      // id form as the query).
      if (subs.some((s) => s.calendarId === calendarId)) return true;
      // Aggregated: the query is a namespaced store id while subs store the raw
      // JMAP calendar id. Resolve the calendar and match by raw id, scoped to
      // the owning JMAP account so raw ids that collide across accounts (e.g.
      // Stalwart's "b"/"c") don't cause false positives.
      const cal = get().calendars.find((c) => c.id === calendarId);
      if (!cal) return false;
      return subs.some((s) => isCalendarOfSubscription(s, cal));
    },

    addICalSubscription: async (client, url, name, color, refreshInterval = 60) => {
      const normalizedUrl = subscriptionFeedUrl(url);

      let calendar: Calendar | null = null;
      try {
        calendar = await client.createCalendar(withNextSortOrder(client, get().calendars, {
          name,
          color,
          isVisible: true,
          isSubscribed: true,
        }));
        if (!calendar) throw new Error('Failed to create calendar');

        const now = new Date().toISOString();
        const subscription: ICalSubscription = {
          id: generateUUID(),
          url: normalizedUrl,
          calendarId: calendar.id,
          accountId: client.getAccountId(),
          owner: subscriptionOwner(client),
          name,
          color,
          refreshInterval,
          lastRefreshed: null,
          updatedAt: now,
        };

        set((state) => {
          const { [subscription.id]: _, ...remainingTombstones } = state.deletedSubscriptionIds;
          return {
            calendars: sortCalendars([...state.calendars, calendar!]),
            selectedCalendarIds: [...state.selectedCalendarIds, calendar!.id],
            icalSubscriptions: [...state.icalSubscriptions, subscription],
            deletedSubscriptionIds: remainingTombstones,
          };
        });

        // Initial fetch - roll back the calendar create if it fails so we
        // don't leave a phantom calendar around after a bad URL / 404 / etc.
        // Plugins hear "added" for it, not also "refreshed".
        subscriptionsBeingAdded.add(subscription.id);
        try {
          await get().refreshICalSubscription(client, subscription.id);
        } finally {
          subscriptionsBeingAdded.delete(subscription.id);
        }

        void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId: subscription.id, change: 'added' });
        const ownerKey = subscriptionOwner(client);
        const ownedIds = get().icalSubscriptions
          .filter((s) => (s.owner ? s.owner === ownerKey : (!s.accountId || s.accountId === client.getAccountId())))
          .map((s) => s.calendarId);
        void publishFeedMirrorIds(client, client.getAccountId(), ownedIds);
        return subscription;
      } catch (error) {
        debug.error('Failed to add iCal subscription:', error);
        if (calendar) {
          const calendarId = calendar.id;
          try {
            await client.deleteCalendar(calendarId);
          } catch (rollbackErr) {
            debug.warn('calendar', 'Rollback failed for subscription calendar:', rollbackErr);
          }
          set((state) => ({
            calendars: state.calendars.filter(c => c.id !== calendarId),
            selectedCalendarIds: state.selectedCalendarIds.filter(id => id !== calendarId),
            icalSubscriptions: state.icalSubscriptions.filter(s => s.calendarId !== calendarId),
            events: state.events.filter(e => !e.calendarIds?.[calendarId]),
          }));
        }
        // Rethrow so the dialog can show the server's reason (size limit,
        // 404, timeout) instead of a generic failure. (#692)
        throw error;
      }
    },

    updateICalSubscription: async (client, subscriptionId, updates) => {
      const sub = get().icalSubscriptions.find(s => s.id === subscriptionId);
      if (!sub) return;
      if (!(await claimSubscription(client, sub, set))) {
        debug.warn('calendar', 'Not updating a subscription of another account', { sub: sub.name });
        return;
      }

      const normalizedUpdates: typeof updates = updates.url
        ? { ...updates, url: subscriptionFeedUrl(updates.url) }
        : updates;

      // Update the calendar on the server if name or color changed
      if (normalizedUpdates.name || normalizedUpdates.color) {
        const calUpdates: Record<string, unknown> = {};
        if (normalizedUpdates.name) calUpdates.name = normalizedUpdates.name;
        if (normalizedUpdates.color) calUpdates.color = normalizedUpdates.color;
        await client.updateCalendar(sub.calendarId, calUpdates);
      }

      // Update local subscription record
      const updated: ICalSubscription = {
        ...sub,
        ...normalizedUpdates,
        updatedAt: new Date().toISOString(),
      };
      const listedIds = listedCalendarIds(get(), client, sub);
      set((state) => ({
        icalSubscriptions: state.icalSubscriptions.map(s => s.id === subscriptionId ? updated : s),
        calendars: sortCalendars(state.calendars.map(c => {
          if (!listedIds.has(c.id)) return c;
          return {
            ...c,
            ...(normalizedUpdates.name ? { name: normalizedUpdates.name } : {}),
            ...(normalizedUpdates.color ? { color: normalizedUpdates.color } : {}),
          };
        })),
      }));
      void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId, change: 'updated' });

      // If URL changed, refresh to fetch events from new source
      if (normalizedUpdates.url && normalizedUpdates.url !== sub.url) {
        await get().refreshICalSubscription(client, subscriptionId);
      }
    },

    removeICalSubscription: async (client, subscriptionId) => {
      const sub = get().icalSubscriptions.find(s => s.id === subscriptionId);
      if (!sub) return;

      // Only destroy the calendar in the account the subscription belongs
      // to: through another login its id names an unrelated calendar.
      if (await claimSubscription(client, sub, set)) {
        try {
          await client.deleteCalendar(sub.calendarId);
        } catch (error) {
          debug.error('Failed to delete subscription calendar:', error);
          // Continue removing subscription record even if calendar delete fails
        }
      }

      const now = new Date().toISOString();
      const listedIds = listedCalendarIds(get(), client, sub);
      set((state) => ({
        icalSubscriptions: state.icalSubscriptions.filter(s => s.id !== subscriptionId),
        deletedSubscriptionIds: { ...state.deletedSubscriptionIds, [subscriptionId]: now },
        calendars: state.calendars.filter(c => !listedIds.has(c.id)),
        selectedCalendarIds: state.selectedCalendarIds.filter(id => !listedIds.has(id)),
        events: state.events.filter(e => !Object.keys(e.calendarIds ?? {}).some(id => listedIds.has(id))),
      }));
      void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId, change: 'removed' });
      const ownerKey = subscriptionOwner(client);
      const ownedIds = get().icalSubscriptions
        .filter((s) => (s.owner ? s.owner === ownerKey : (!s.accountId || s.accountId === client.getAccountId())))
        .map((s) => s.calendarId);
      void publishFeedMirrorIds(client, client.getAccountId(), ownedIds, [sub.calendarId]);
    },

    applySyncedState: (subscriptions, deletedSubscriptionIds, opts) => {
      const parsed = parseSyncedSubscriptions(subscriptions);
      if (parsed === null) return;
      // A server blob speaks only for its own login. Older blobs may still
      // carry other logins' subscriptions; unowned ones stay and are
      // adopted by claimSubscription() only if their calendar is found.
      const parsedSubs = opts.owner
        ? parsed.filter((s) => !s.owner || s.owner === opts.owner)
        : parsed;
      const parsedTombstones = parseSubscriptionTombstones(deletedSubscriptionIds);

      if (opts.merge) {
        const merged = mergeSyncedSubscriptions(
          {
            icalSubscriptions: get().icalSubscriptions,
            deletedSubscriptionIds: get().deletedSubscriptionIds,
          },
          {
            icalSubscriptions: parsedSubs,
            deletedSubscriptionIds: parsedTombstones,
          }
        );
        set({
          icalSubscriptions: merged.icalSubscriptions,
          deletedSubscriptionIds: merged.deletedSubscriptionIds,
        });
      } else {
        set({
          icalSubscriptions: parsedSubs,
          deletedSubscriptionIds: parsedTombstones,
        });
      }
    },

    refreshICalSubscription: async (client, subscriptionId) => {
      const existing = refreshInFlight.get(subscriptionId);
      if (existing) return existing;

      const sub = get().icalSubscriptions.find(s => s.id === subscriptionId);
      if (!sub) return;

      // Skip unless the subscription belongs to this login - otherwise the
      // diff below would delete the events of whatever calendar in this
      // account happens to have the same id.
      if (!(await claimSubscription(client, sub, set))) {
        debug.warn('calendar', 'Skipping subscription refresh: account mismatch', { sub: sub.name });
        return;
      }

      const work = syncSubscription(client, sub, set, get);

      refreshInFlight.set(subscriptionId, work);
      try {
        await work;
        if (!subscriptionsBeingAdded.has(subscriptionId)) {
          void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId, change: 'refreshed' });
        }
      } catch (error) {
        debug.error('Failed to refresh iCal subscription:', sub.name, error);
        throw error;
      } finally {
        refreshInFlight.delete(subscriptionId);
      }
    },

    refreshAllSubscriptions: async (client) => {
      // One tab at a time, and one that finds a feed fetched by another
      // tab since leaves it (lib/ical-subscription-refresh).
      await oneTabChecks(async () => {
        const { icalSubscriptions } = get();
        const currentAccountId = client.getAccountId();
        const owner = subscriptionOwner(client);
        const now = Date.now();
        const ownedIds = icalSubscriptions
          .filter((s) => (s.owner ? s.owner === owner : (!s.accountId || s.accountId === currentAccountId)))
          .map((s) => s.calendarId);
        if (ownedIds.length > 0) {
          void publishFeedMirrorIds(client, currentAccountId, ownedIds);
        }

        for (const sub of icalSubscriptions) {
          // Only refresh subs of this login. Older ones without an owner
          // are checked (and adopted) by refreshICalSubscription.
          if (sub.owner ? sub.owner !== owner : (sub.accountId && sub.accountId !== currentAccountId)) continue;

          const lastRefreshed = Math.max(sub.lastRefreshed ? new Date(sub.lastRefreshed).getTime() : 0, refreshedInAnyTab(sub.id));
          const intervalMs = sub.refreshInterval * 60 * 1000;

          if (now - lastRefreshed >= intervalMs) {
            try {
              await get().refreshICalSubscription(client, sub.id);
            } catch {
              debug.warn('calendar', 'Failed to refresh subscription:', sub.name);
            }
          }
        }
      });
    },

    forgetICalSubscriptions: (owner) => {
      set((state) => ({ icalSubscriptions: state.icalSubscriptions.filter(s => s.owner !== owner) }));
    },

    clearICalSubscriptions: () => {
      set({ icalSubscriptions: [] });
    },
  };
}
