import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent, InvitationTakeOver } from '@/lib/jmap/types';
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
    return await client.takeOverInvitation(blobId, true);
  } catch {
    return null;
  }
}

/** The user's own copies of `uid`, read afresh, in the calendar store in place of the ones it held. */
async function reloadOwnCopies(client: IJMAPClient, uid: string, login: string | null): Promise<CalendarEvent | null> {
  const isOwn = (event: CalendarEvent) =>
    event.uid === uid && !event.isShared && (!event.localAccountId || event.localAccountId === login);
  const found = (await client.queryCalendarEvents({ uid })).filter((event) => event.uid === uid && !event.isShared);
  useCalendarStore.setState((s) => ({ events: s.events.filter((event) => !isOwn(event)) }));
  const { dateRange, fetchEvents } = useCalendarStore.getState();
  if (dateRange) await fetchEvents(client, dateRange.start, dateRange.end, { silent: true });
  // Outside the range the calendar shows, or it hasn't been opened yet.
  useCalendarStore.setState((s) => (s.events.some(isOwn) ? s : { events: [...s.events, ...found] }));
  return found.find((event) => !event.recurrenceId) ?? found[0] ?? null;
}

/**
 * Puts the version of the mail part `blobId` over the copy in the calendar
 * and returns that copy as it is now. Another tab or device may have done it
 * already, which is as good. Throws when the calendar didn't get it.
 */
export async function applyInvitationUpdate(
  client: IJMAPClient, blobId: string, uid: string, login: string | null,
): Promise<CalendarEvent> {
  const outcome = await client.takeOverInvitation(blobId);
  if (outcome !== 'updated' && outcome !== 'current') throw new Error(`the event was not updated: ${outcome}`);
  const event = await reloadOwnCopies(client, uid, login);
  if (!event) throw new Error('the updated event is not in the calendar');
  return event;
}
