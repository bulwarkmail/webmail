import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import type { CalendarEvent, InvitationTakeOver } from '@/lib/jmap/types';
import { recurrenceIdInZoneOf, sameRecurrenceId } from '@/lib/calendar-cancellation';
import { resolveAccountClient } from '@/lib/cross-account-ids';
import { occurrenceOf } from '@/lib/recurrence-expansion';
import { isBrowserExpandedOccurrence, isServerRecurrenceInstance, storeIdBeside } from '@/lib/recurrence-instances';
import { useCalendarStore } from '@/stores/calendar-store';

// The organizer's newer version of an invitation, on a server that puts it
// over the copy in the calendar when asked to (CalendarEvent/takeOver, Legacy
// Proxy). Stalwart does it by itself when the mail arrives: there the client
// answers null, and nothing here does anything. The server compares the
// sender with the organizer of the stored event; whether the sender can be
// believed is the caller's to judge (getInvitationTrustAssessment).

/** Whether the server refused because the mail was deleted meanwhile. */
export const isMailGone = (error: unknown): boolean => jmapErrorType(error) === 'blobNotFound';

/**
 * What `blobId`, the calendar part of a mail, is to the copy in the calendar.
 * Null when the server has no such check, `gone` when the mail was deleted
 * and `failed` when it gave no answer: the copy may be an older version then.
 */
export async function checkInvitationUpdate(client: IJMAPClient, blobId: string): Promise<InvitationTakeOver | 'failed' | 'gone' | null> {
  try {
    return await client.takeOverInvitation(blobId, { onlyCheck: true });
  } catch (error) {
    return isMailGone(error) ? 'gone' : 'failed';
  }
}

/** Match the login and calendar account before comparing UIDs or dates. Untagged rows belong to the active login. */
export function inInvitationAccount(
  item: Pick<CalendarEvent, 'localAccountId' | 'isShared' | 'accountId'>, login: string | null, sharedAccount: string | null = null,
): boolean {
  return (!item.localAccountId || item.localAccountId === login)
    && (sharedAccount ? item.accountId === sharedAccount : !item.isShared);
}

/** The one of the copies of an invitation that `event`, as the mail has it, is about: that day, or the series or single event. */
export function copyOf(copies: CalendarEvent[], event: Partial<CalendarEvent>): CalendarEvent | null {
  const day = event.recurrenceId ? copies.find((copy) => sameRecurrenceId(copy, event)) : undefined;
  return day ?? copies.find((copy) => !copy.recurrenceId) ?? copies[0] ?? null;
}

/** The event as stored that `copy` belongs to: its series, or itself when it is no occurrence of one. */
async function storedEventOf(client: IJMAPClient, copy: CalendarEvent): Promise<CalendarEvent | null> {
  const byServer = isServerRecurrenceInstance(copy);
  if (!byServer && !isBrowserExpandedOccurrence(copy)) return copy;
  const rawId = byServer ? copy.baseEventId! : copy.originalId ?? copy.id;
  const id = storeIdBeside(copy, rawId);
  if (!id) return null;
  const series = await resolveAccountClient(client, copy.localAccountId).getCalendarEvent(rawId, copy.isShared ? copy.accountId : undefined);
  const { calendarIds, originalCalendarIds, accountId, accountName, isShared, localAccountId } = copy;
  return series && { ...series, id, originalId: rawId, calendarIds, originalCalendarIds, accountId, accountName, isShared, localAccountId };
}

/**
 * What the calendar holds of what `invitation` is about, out of `copies`, the
 * events with its uid: that one day, or the series or single event. Null when
 * it holds other days only, `noSuchDay` when it holds the series without it.
 */
export async function findInCalendar(
  client: IJMAPClient, copies: CalendarEvent[], invitation: Partial<CalendarEvent>,
): Promise<CalendarEvent | 'noSuchDay' | null> {
  const listed = invitation.recurrenceId ? copies.find((copy) => sameRecurrenceId(copy, invitation)) : undefined;
  if (listed) return listed;
  const copy = copies.find((c) => !c.recurrenceId) ?? copies[0];
  const stored = copy ? await storedEventOf(client, copy) : null;
  if (!stored || !invitation.recurrenceId) return stored;
  if (stored.recurrenceRules?.length) {
    const day = recurrenceIdInZoneOf(stored, invitation);
    return (day && occurrenceOf(stored, day)) || 'noSuchDay';
  }
  // Webmails up to 1.26.1 stored a day without saying which one it was.
  return stored.recurrenceId ? null : stored;
}

/** The same, null also for a day the series doesn't have. */
export async function versionInCalendar(
  client: IJMAPClient, copies: CalendarEvent[], invitation: Partial<CalendarEvent>,
): Promise<CalendarEvent | null> {
  const found = await findInCalendar(client, copies, invitation);
  return found === 'noSuchDay' ? null : found;
}

/** The day of the series `stored` that `invitation` is about, in the calendar store so that it can be answered. */
export async function dayToAnswer(client: IJMAPClient, stored: CalendarEvent, invitation: Partial<CalendarEvent>): Promise<CalendarEvent | null> {
  const sameCalendar = (event: CalendarEvent) => event.uid === stored.uid
    && event.accountId === stored.accountId && event.localAccountId === stored.localAccountId;
  const day = await versionInCalendar(client, [...useCalendarStore.getState().events.filter(sameCalendar), stored], invitation);
  if (day) useCalendarStore.setState((s) => (s.events.some((event) => event.id === day.id) ? s : { events: [...s.events, day] }));
  return day;
}

/** The user's own copies of an invitation, read afresh, in the calendar store in place of the ones it held. */
export async function reloadOwnCopies(client: IJMAPClient, event: Partial<CalendarEvent>, login: string | null): Promise<CalendarEvent | null> {
  const { uid } = event;
  const isOwn = (copy: CalendarEvent) => inInvitationAccount(copy, login) && copy.uid === uid;
  const found = (await client.queryCalendarEvents({ uid })).filter(isOwn);
  useCalendarStore.setState((s) => ({ events: s.events.filter((copy) => !isOwn(copy)) }));
  const { dateRange, fetchEvents } = useCalendarStore.getState();
  if (dateRange) await fetchEvents(client, dateRange.start, dateRange.end, { silent: true });
  // Outside the range the calendar shows, or it hasn't been opened yet.
  useCalendarStore.setState((s) => (s.events.some(isOwn) ? s : { events: [...s.events, ...found] }));
  return copyOf(found, event);
}

/**
 * Puts the version of the mail part `blobId` over the copy in the calendar
 * and returns that copy as it is now. Another tab or device may have done it
 * already, which is as good. Throws when the calendar didn't get it. With
 * `addDays`, for a calendar that holds single days of the series only, the
 * series goes next to them.
 */
export async function applyInvitationUpdate(
  client: IJMAPClient, blobId: string, invitation: Partial<CalendarEvent>, login: string | null, addDays = false,
): Promise<CalendarEvent> {
  const outcome = await client.takeOverInvitation(blobId, addDays ? { addDays } : {});
  if (outcome !== 'updated' && outcome !== 'current') throw new Error(`the event was not updated: ${outcome}`);
  const event = await reloadOwnCopies(client, invitation, login);
  if (!event) throw new Error('the updated event is not in the calendar');
  return event;
}
