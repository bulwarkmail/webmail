import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { buildCrossAccountIdPrefix, resolveAccountClient, stripLocalAccountPrefix } from '@/lib/cross-account-ids';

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
    id: localAccountId ? `${buildCrossAccountIdPrefix(localAccountId)}${baseId}` : baseId,
    originalId: event.id,
    originalCalendarIds: event.calendarIds,
    calendarIds: mappedCalendarIds,
    accountId: resolvedAccountId,
    accountName: matchedCalendar?.accountName,
    localAccountId,
    isShared,
  };
}
