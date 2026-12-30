import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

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
  event: Pick<CalendarEvent, 'accountId' | 'localAccountId' | 'isShared'>,
  calendarIds: Record<string, boolean> | null | undefined,
  calendars: Calendar[],
  defaultLocalAccountId?: string | null,
): boolean {
  const eventLogin = event.localAccountId ?? defaultLocalAccountId ?? undefined;
  return Object.entries(calendarIds ?? {}).some(([id, included]) => {
    const calendar = included ? calendars.find((c) => c.id === id) : undefined;
    if (!calendar) return false;
    const calLogin = calendar.localAccountId ?? defaultLocalAccountId ?? undefined;
    if (eventLogin && calLogin && eventLogin !== calLogin) return true;
    if (event.accountId && calendar.accountId) return calendar.accountId !== event.accountId;
    return Boolean(event.isShared) !== Boolean(calendar.isShared);
  });
}
