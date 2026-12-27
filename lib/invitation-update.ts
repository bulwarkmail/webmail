import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent, InvitationTakeOver } from '@/lib/jmap/types';
import { sameRecurrenceId } from '@/lib/calendar-cancellation';
import { useCalendarStore } from '@/stores/calendar-store';

// The organizer's newer version of an invitation, on a server that puts it
// over the copy in the calendar when asked to (CalendarEvent/takeOver, Legacy
// Proxy). Stalwart does it by itself when the mail arrives: there the client
// answers null, and nothing here does anything. The server compares the
// sender with the organizer of the stored event; whether the sender can be
// believed is the caller's to judge (getInvitationTrustAssessment).

/** What `blobId`, the calendar part of a mail, is to the copy in the calendar; null when the server can't say. */
export async function checkInvitationUpdate(client: IJMAPClient, blobId: string): Promise<InvitationTakeOver | null> {
  try {
    return await client.takeOverInvitation(blobId, { onlyCheck: true });
  } catch {
    return null;
  }
}

/** The one of the copies of an invitation that `event`, as the mail has it, is about: that day, or the series or single event. */
export function copyOf(copies: CalendarEvent[], event: Partial<CalendarEvent>): CalendarEvent | null {
  const day = event.recurrenceId ? copies.find((copy) => sameRecurrenceId(copy, event)) : undefined;
  return day ?? copies.find((copy) => !copy.recurrenceId) ?? copies[0] ?? null;
}

/** The user's own copies of an invitation, read afresh, in the calendar store in place of the ones it held. */
async function reloadOwnCopies(client: IJMAPClient, event: Partial<CalendarEvent>, login: string | null): Promise<CalendarEvent | null> {
  const { uid } = event;
  const isOwn = (copy: CalendarEvent) =>
    copy.uid === uid && !copy.isShared && (!copy.localAccountId || copy.localAccountId === login);
  const found = (await client.queryCalendarEvents({ uid })).filter((copy) => copy.uid === uid && !copy.isShared);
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
