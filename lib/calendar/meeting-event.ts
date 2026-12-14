import { fromWallClock, parseLocalDateTime, toLocalDateTime } from "@/lib/timezone";
import type { MeetingPoll } from "@/lib/calendar/meeting-polls";
import type { CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";

/** A datetime-local value as the instant it names in `zone`, null for a time the zone skips. */
export function wallTimeInstant(value: string, zone: string) {
  const wall = parseLocalDateTime(value);
  if (!wall) return null;
  const time = fromWallClock(wall, zone);
  return toLocalDateTime(time.toISOString(), zone).slice(0, 16) === value ? time.getTime() : null;
}

/** The invitation for a time a poll or a booking page settled, its guests as attendees. */
export function meetingEvent(poll: Pick<MeetingPoll, "title" | "zone" | "minutes"> & { guests: {email: string}[] }, start: number): Partial<CalendarEvent> {
  const utcStart = new Date(start).toISOString();
  return {
    id: "", calendarIds: {}, title: poll.title, timeZone: poll.zone, utcStart,
    utcEnd: new Date(start + poll.minutes * 60000).toISOString(),
    start: toLocalDateTime(utcStart, poll.zone), duration: "PT" + poll.minutes + "M",
    participants: Object.fromEntries(poll.guests.map(({email}, i) => ["guest" + i, {
      "@type": "Participant", email, name: email, roles: { attendee: true }, calendarAddress: "mailto:" + email,
      kind: "individual", participationStatus: "needs-action", expectReply: true,
      description: null, sendTo: null, participationComment: null, scheduleAgent: "server",
      scheduleForceSend: false, scheduleId: null, scheduleSequence: 0, scheduleStatus: null,
      scheduleUpdated: null, invitedBy: null, delegatedTo: null, delegatedFrom: null,
      memberOf: null, locationId: null, language: null, links: null,
    } satisfies CalendarParticipant])),
  };
}
