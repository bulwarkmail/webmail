import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { getClientByLocalAccountId } from '@/stores/client-registry';

/**
 * When the Pro shell aggregates calendars/events from every connected
 * account, the entity carries a `localAccountId` pointing back to the
 * owning JMAP client. Mutations need to use *that* client - the active
 * client (passed in by the page) could be on a different server entirely.
 * The active client is used when `localAccountId` is unset. When no client
 * is registered for it, this throws "Not connected": calendar and event ids
 * repeat across accounts, so through another login the same id is another
 * calendar or event.
 *
 * Lookup goes through `client-registry` (not a direct auth-store import)
 * to avoid a top-level cycle: auth-store already imports this module to
 * bootstrap feature stores after login.
 */
export function resolveAccountClient<T extends IJMAPClient>(active: T, localAccountId?: string | null): T {
  if (!localAccountId) return active;
  const lookup = getClientByLocalAccountId(localAccountId) as T | undefined;
  if (!lookup) throw new Error('Not connected');
  return lookup;
}

/**
 * Strip the local-account namespace prefix from an id (if present). Used
 * before passing ids back to a JMAP client, since the prefix only exists
 * to keep multi-account ids unique inside the client-side store.
 */
export function stripLocalAccountPrefix(id: string, localAccountId?: string): string {
  if (!localAccountId) return id;
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/**
 * Prefix used to namespace calendar/event IDs when the Pro shell aggregates
 * across accounts. EVERY aggregated account is namespaced (including the active
 * one) so an id stably identifies (account, entity) regardless of which account
 * is active - otherwise switching accounts flipped the id form. Single-account
 * (non-aggregated) code paths carry no localAccountId and keep raw ids.
 */
export const CROSS_ACCOUNT_ID_DELIMITER = '::';

export function buildCrossAccountIdPrefix(localAccountId: string): string {
  return `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}`;
}

export function splitLoginId(id: string): { localAccountId: string | null; raw: string } {
  const idx = id.indexOf(CROSS_ACCOUNT_ID_DELIMITER);
  return idx >= 0
    ? { localAccountId: id.slice(0, idx), raw: id.slice(idx + CROSS_ACCOUNT_ID_DELIMITER.length) }
    : { localAccountId: null, raw: id };
}

export function resolveCalendar(client: IJMAPClient, calendars: Calendar[], calendarId: string) {
  const cal = calendars.find(c => c.id === calendarId);
  return {
    cal,
    client: resolveAccountClient(client, cal?.localAccountId),
    realId: cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId),
    targetAccountId: cal?.accountId,
  };
}

export function prefixCalendarIds(ids: Record<string, boolean>, prefix: string) {
  return Object.fromEntries(Object.entries(ids).map(([id, value]) => [prefix + id, value]));
}

// EVERY aggregated account is namespaced, including the active one. Leaving the
// active account's IDs raw made an entity's ID depend on *which* account is
// active, so switching accounts flipped the ID form and invalidated persisted
// references (selectedCalendarIds, colors, subscriptions) - the account-switch
// bug. The invariant is now: an entity is namespaced iff it carries a
// `localAccountId`; `originalId` always holds the raw JMAP ID. Mutation/consumer
// code already resolves the raw ID via `originalId || stripLocalAccountPrefix`,
// so it keeps working unchanged.
export function prefixCalendarsWithLocalAccount(
  calendars: Calendar[],
  localAccountId: string,
): Calendar[] {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  // Preserve each calendar's original `isShared` flag - it distinguishes
  // the user's own calendars on the other account from calendars shared
  // *into* that account by yet another user. The sidebar uses this split
  // to render "My Calendars" vs "Shared" sub-sections per account.
  return calendars.map((cal) => ({
    ...cal,
    id: `${prefix}${cal.id}`,
    originalId: cal.originalId ?? cal.id,
    localAccountId,
  }));
}

export function prefixEventsWithLocalAccount(
  events: CalendarEvent[],
  localAccountId: string,
): CalendarEvent[] {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return events.map((event) => ({
    ...event,
    id: `${prefix}${event.id}`,
    originalId: event.originalId ?? event.id,
    localAccountId,
    calendarIds: event.calendarIds
      ? prefixCalendarIds(event.calendarIds, prefix)
      : event.calendarIds,
  }));
}

function mapCalendarIdsToStoreIds(
  calendarIds: Record<string, boolean> | undefined,
  calendars: Calendar[],
  targetAccountId?: string
): Record<string, boolean> | undefined {
  if (!calendarIds) {
    return undefined;
  }

  return Object.fromEntries(
    Object.entries(calendarIds).map(([calendarId, included]) => {
      const matchedCalendar = calendars.find((calendar) =>
        (calendar.originalId || calendar.id) === calendarId
        && (!targetAccountId || calendar.accountId === targetAccountId)
      );

      return [matchedCalendar?.id || calendarId, included];
    })
  );
}

export function mapServerEventToStoreEvent(
  event: CalendarEvent,
  calendars: Calendar[],
  targetAccountId?: string
): CalendarEvent {
  const mappedCalendarIds = mapCalendarIdsToStoreIds(event.calendarIds, calendars, targetAccountId) || event.calendarIds;
  const matchedCalendar = Object.keys(event.calendarIds || {})
    .map((calendarId) => calendars.find((calendar) =>
      (calendar.originalId || calendar.id) === calendarId
      && (!targetAccountId || calendar.accountId === targetAccountId)
    ))
    .find((calendar): calendar is Calendar => Boolean(calendar));
  const resolvedAccountId = matchedCalendar?.accountId || targetAccountId;
  const isShared = matchedCalendar?.isShared || false;
  // Namespace the event id with the owning account when the store is aggregated
  // (the matched calendar carries a localAccountId). `calendarIds` are already
  // mapped to store ids above; `originalId` keeps the raw id for mutations.
  const localAccountId = matchedCalendar?.localAccountId;
  const baseId = isShared && resolvedAccountId ? `${resolvedAccountId}:${event.id}` : event.id;

  return {
    ...event,
    id: localAccountId ? `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}${baseId}` : baseId,
    originalId: event.id,
    originalCalendarIds: event.calendarIds,
    calendarIds: mappedCalendarIds,
    accountId: resolvedAccountId,
    accountName: matchedCalendar?.accountName,
    localAccountId,
    isShared,
  };
}
