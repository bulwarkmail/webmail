import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { buildCrossAccountIdPrefix, loginIds, loginKeys, resolveAccountClient, splitLoginId, stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { scopedId, scopedKeys, splitScopedId } from '@/lib/jmap/scoped-ids';

export function resolveCalendar(client: IJMAPClient, calendars: Calendar[], calendarId: string) {
  const cal = calendars.find(c => c.id === calendarId);
  return {
    cal,
    client: resolveAccountClient(client, cal?.localAccountId),
    realId: cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId),
    targetAccountId: cal?.accountId,
  };
}

// EVERY aggregated account is namespaced, including the active one. Leaving the
// active account's IDs raw made an entity's ID depend on *which* account is
// active, so switching accounts flipped the ID form and invalidated persisted
// references (selectedCalendarIds, colors, subscriptions) - the account-switch
// bug. The invariant is now: an entity is namespaced iff it carries a
// `localAccountId`; `originalId` always holds the raw JMAP ID. Mutation/consumer
// code already resolves the raw ID via `originalId || stripLocalAccountPrefix`,
// so it keeps working unchanged.
export function prefixCalendarsWithLocalAccount(calendars: Calendar[], localAccountId: string): Calendar[] {
  // Preserve each calendar's original `isShared` flag - it distinguishes
  // the user's own calendars on the other account from calendars shared
  // *into* that account by yet another user. The sidebar uses this split
  // to render "My Calendars" vs "Shared" sub-sections per account.
  return calendars.map((cal) => ({ ...cal, ...loginIds(cal, localAccountId) }));
}

export function prefixEventsWithLocalAccount(events: CalendarEvent[], localAccountId: string): CalendarEvent[] {
  return events.map((event) => ({
    ...event,
    ...loginIds(event, localAccountId),
    calendarIds: event.calendarIds && loginKeys(event.calendarIds, localAccountId),
  }));
}

/** An event goes into a calendar of another account, which no update can do: ids only count inside their own account. */
export class OtherAccountCalendarError extends Error {
  constructor() {
    super('The calendar belongs to another account');
    this.name = 'OtherAccountCalendarError';
  }
}

/**
 * Whether one of `calendarIds` (store ids) is in another account than the
 * event. Every Stalwart account's default calendar has the raw id "b", so the
 * server takes the raw id of the other account's calendar for the one the
 * event is in, and answers that all is well.
 */
export function isInOtherAccount(
  event: Pick<CalendarEvent, 'accountId' | 'localAccountId' | 'isShared'> & { calendarIds?: Record<string, boolean> },
  calendarIds: Record<string, boolean> | null | undefined,
  calendars: Calendar[],
  defaultLocalAccountId?: string | null,
): boolean {
  const eventLogin = event.localAccountId ?? defaultLocalAccountId ?? undefined;
  return Object.entries(calendarIds ?? {}).some(([id, included]) => {
    if (!included || event.calendarIds?.[id]) return false;
    const calendar = calendars.find((c) => c.id === id);
    if (!calendar) return false;
    const calLogin = calendar.localAccountId ?? defaultLocalAccountId ?? undefined;
    if (eventLogin && calLogin && eventLogin !== calLogin) return true;
    if (event.accountId && calendar.accountId) return calendar.accountId !== event.accountId;
    return Boolean(event.isShared) !== Boolean(calendar.isShared);
  });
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

/** The raw JMAP id, account and login a store id names. JMAP ids hold no colon, so every prefix can be told apart. */
export function splitStoreId(id: string): { rawId: string; accountId?: string; localAccountId?: string } {
  const { localAccountId, raw } = splitLoginId(id);
  const scoped = splitScopedId(raw);
  return {
    rawId: scoped?.id ?? raw,
    ...(scoped ? { accountId: scoped.accountId } : {}),
    ...(localAccountId ? { localAccountId } : {}),
  };
}

/**
 * An event read on its own (a link, a search hit), under the ids the range
 * load gives it. With its bare id, saving it would reach the event of that id
 * in the user's own calendar: ids repeat across accounts (#2476).
 * `localAccountId`: the login it was read through, when the calendar joins
 * several logins or that login isn't the active one.
 */
export function asStoreEvent(
  event: CalendarEvent,
  { accountId, ownAccountId, localAccountId }: { accountId?: string; ownAccountId?: string; localAccountId?: string | null },
): CalendarEvent {
  const isShared = !!accountId && accountId !== ownAccountId;
  const scoped: CalendarEvent = {
    ...event,
    id: isShared ? scopedId(accountId, event.id) : event.id,
    originalId: event.id,
    originalCalendarIds: event.calendarIds,
    calendarIds: isShared && event.calendarIds ? scopedKeys(event.calendarIds, accountId) : event.calendarIds,
    accountId: accountId ?? ownAccountId,
    isShared,
  };
  return localAccountId ? prefixEventsWithLocalAccount([scoped], localAccountId)[0] : scoped;
}
