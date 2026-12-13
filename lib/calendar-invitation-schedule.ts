import { endInstant } from '@/lib/calendar-zoned-time';
import type { CalendarEvent } from '@/lib/jmap/types';
import { normalizeCalendarEventLike } from '@/lib/calendar-event-normalization';
import { getTimeZoneOffsetMs, isValidTimeZone, parseLocalDateTime } from '@/lib/timezone';
import { parseDurationParts } from './calendar-duration';
import { eventStartInstant, formatLocalDateTime, shiftWallClock } from './calendar-event-time';
import { normalizeEmailAddress, normalizedParticipantEmail } from './calendar-address';

export interface EventSummary {
  title: string;
  start: string | null;
  end: string | null;
  isAllDay: boolean;
  /** Timed event without a usable time zone: start/end are wall-clock times to show as they are. */
  isFloating: boolean;
  /** The zone a timed event is in, when Intl knows it; null otherwise. */
  timeZone?: string | null;
  location: string | null;
  organizer: string | null;
  organizerEmail: string | null;
  attendeeCount: number;
}

export function formatEventSummary(event: Partial<CalendarEvent>): EventSummary {
  const normalizedEvent = normalizeCalendarEventLike(event);
  let location: string | null = null;
  if (normalizedEvent.locations) {
    const firstLocation = Object.values(normalizedEvent.locations)[0];
    if (firstLocation?.name) {
      location = firstLocation.name;
    }
  }

  let organizer: string | null = null;
  let organizerEmail: string | null = null;
  let attendeeCount = 0;

  if (normalizedEvent.participants) {
    for (const p of Object.values(normalizedEvent.participants)) {
      if (p.roles?.owner || p.roles?.chair) {
        organizer = p.name || normalizedParticipantEmail(p) || null;
        organizerEmail = normalizedParticipantEmail(p);
      }
      if (p.roles?.attendee || p.roles?.required) {
        attendeeCount++;
      }
    }
  }

  // Stalwart provides organizerCalendarAddress instead of roles.owner/chair
  if (!organizerEmail && normalizedEvent.organizerCalendarAddress) {
    organizerEmail = normalizeEmailAddress(normalizedEvent.organizerCalendarAddress);
    if (!organizer && normalizedEvent.participants) {
      // Find the participant matching the organizer address for their name
      for (const p of Object.values(normalizedEvent.participants)) {
        if (p.calendarAddress === normalizedEvent.organizerCalendarAddress) {
          organizer = p.name || organizerEmail;
          break;
        }
      }
    }
    if (!organizer) organizer = organizerEmail;
  }

  const isAllDay = normalizedEvent.showWithoutTime ?? false;
  const { start, end, isFloating } = resolveSummaryTimes(normalizedEvent, isAllDay);

  return {
    title: normalizedEvent.title || '',
    start,
    end,
    isAllDay,
    isFloating,
    timeZone: !isAllDay && !isFloating && normalizedEvent.timeZone && isValidTimeZone(normalizedEvent.timeZone)
      ? normalizedEvent.timeZone
      : null,
    location,
    organizer,
    organizerEmail,
    attendeeCount,
  };
}

const HAS_UTC_OFFSET = /(?:Z|[+-]\d{2}:?\d{2})$/i;


function isValidInstant(value: string | null | undefined): value is string {
  return typeof value === 'string' && HAS_UTC_OFFSET.test(value) && !Number.isNaN(new Date(value).getTime());
}

/**
 * Start and end of an event for display. Timed events come back as UTC
 * instants (ISO strings ending in `Z`) so they can be shown in the user's
 * zone; all-day and floating events come back as LocalDateTime strings that
 * must be shown as the wall clock they are (#1252).
 *
 * CalendarEvent/parse returns `start` as a LocalDateTime in `timeZone` and
 * no `utcStart`, so reading `start` as an instant showed the organizer's
 * wall clock as if it were the user's.
 */
function resolveSummaryTimes(
  event: Partial<CalendarEvent>,
  isAllDay: boolean,
): { start: string | null; end: string | null; isFloating: boolean } {
  const duration = event.duration ? parseDurationParts(event.duration) : null;
  const localStart = event.start ? parseLocalDateTime(event.start) : null;

  if (isAllDay) {
    // The date is the same everywhere: never convert it through a zone.
    if (!localStart) return { start: event.start || null, end: null, isFloating: false };
    let end: string | null = null;
    if (duration) {
      end = formatLocalDateTime(shiftWallClock(localStart, duration.days, duration.seconds));
    } else if (event.utcEnd) {
      const endDate = parseLocalDateTime(event.utcEnd.slice(0, 10));
      if (endDate) end = formatLocalDateTime(endDate);
    }
    return { start: formatLocalDateTime(localStart), end, isFloating: false };
  }

  const start = isValidInstant(event.utcStart) ? event.utcStart
    : isValidInstant(event.start) ? new Date(event.start).toISOString()
    : eventStartInstant(event)?.toISOString();
  if (start) {
    const end = isValidInstant(event.utcEnd)
      ? event.utcEnd
      : duration ? endInstant(new Date(start), event.duration, event.timeZone).toISOString() : null;
    return { start, end, isFloating: false };
  }

  if (!localStart) return { start: event.start || null, end: null, isFloating: false };

  // Floating time (no zone, or one we can't resolve): same wall clock everywhere.
  const end = duration
    ? formatLocalDateTime(shiftWallClock(localStart, duration.days, duration.seconds))
    : null;
  return { start: formatLocalDateTime(localStart), end, isFloating: true };
}

interface InvitationDisplayTime {
  date: Date;
  /**
   * True when `date` carries a wall clock in its UTC fields (all-day or
   * floating). Format it with `timeZone: 'UTC'` so it is not converted.
   */
  wallClock: boolean;
}

function toInvitationDisplayTime(value: string | null): InvitationDisplayTime | null {
  if (!value) return null;
  if (HAS_UTC_OFFSET.test(value)) {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : { date, wallClock: false };
  }
  const w = parseLocalDateTime(value);
  if (!w) return null;
  const date = new Date(0);
  date.setUTCFullYear(w.year, w.month - 1, w.day);
  date.setUTCHours(w.hour, w.minute, w.second, 0);
  return { date, wallClock: true };
}

/**
 * What the invitation banner shows for an event summary. All-day events get
 * their last day (the stored end is exclusive), or no end for a single day.
 */
function getInvitationDisplayRange(
  summary: Pick<EventSummary, 'start' | 'end' | 'isAllDay'>,
): { start: InvitationDisplayTime; end: InvitationDisplayTime | null } | null {
  const start = toInvitationDisplayTime(summary.start);
  if (!start) return null;
  let end = toInvitationDisplayTime(summary.end);
  if (end && summary.isAllDay) {
    const lastDay = new Date(end.date.getTime());
    lastDay.setUTCDate(lastDay.getUTCDate() - 1);
    end = lastDay.getTime() > start.date.getTime() ? { date: lastDay, wallClock: true } : null;
  } else if (end && end.date.getTime() <= start.date.getTime()) {
    // Zero-duration event (utcEnd == utcStart): no separate end to show.
    end = null;
  }
  return { start, end };
}

/** How the banner writes times: the app's language, the user's zone and clock. */
export interface InvitationFormatOptions {
  locale: string;
  /** The user's zone (getEffectiveTimeZone). */
  timeZone: string;
  hour12: boolean;
}

function formatterFor(locale: string, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat(locale, options);
  } catch {
    return new Intl.DateTimeFormat('en', options);
  }
}

type RangeFormatter = Intl.DateTimeFormat & { formatRange?: (start: Date, end: Date) => string };

/** `start` to `end` as Intl writes a range: the date once when both are on one day ("Thu, Nov 5, 10:00 – 11:30"). */
function formatRange(formatter: Intl.DateTimeFormat, start: Date, end: Date | null): string {
  if (!end) return formatter.format(start);
  const ranged = formatter as RangeFormatter;
  if (typeof ranged.formatRange === 'function') return ranged.formatRange(start, end);
  return `${formatter.format(start)} – ${formatter.format(end)}`;
}

/**
 * The banner's "when" line (pim-23): on the user's clock, the date once for
 * an event within one day ("Thu, Nov 5, 10:00 – 11:30", Intl's range
 * format). A timed event whose zone's clock reads differently from the
 * user's gets its own times after it: "Thu, Nov 5, 16:00 – 17:30 (10:00 –
 * 11:30 New York)". An event in the user's zone shows no zone: "GMT+1" on
 * every invitation told nobody anything. All-day and floating events are a
 * wall clock, the same everywhere.
 */
export function formatInvitationSchedule(
  summary: Pick<EventSummary, 'start' | 'end' | 'isAllDay'> & { timeZone?: string | null },
  options: InvitationFormatOptions,
): string {
  const range = getInvitationDisplayRange(summary);
  if (!range) return summary.start ?? '';
  const wallClock = range.start.wallClock;
  const parts: Intl.DateTimeFormatOptions = summary.isAllDay
    ? { weekday: 'short', month: 'short', day: 'numeric' }
    : { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit', hour12: options.hour12 };
  const zone = wallClock ? 'UTC' : options.timeZone;
  const text = formatRange(formatterFor(options.locale, { ...parts, timeZone: zone }), range.start.date, range.end?.date ?? null);
  if (wallClock || summary.isAllDay || !summary.timeZone || !isValidTimeZone(summary.timeZone)) return text;

  const eventZone = summary.timeZone;
  const start = range.start.date;
  if (getTimeZoneOffsetMs(start, eventZone) === getTimeZoneOffsetMs(start, options.timeZone)) return text;
  // Its own times: without the date when its day there is the user's day.
  const day = (z: string) => formatterFor('en-CA', { timeZone: z, year: 'numeric', month: '2-digit', day: '2-digit' }).format(start);
  const own: Intl.DateTimeFormatOptions = day(eventZone) === day(options.timeZone)
    ? { hour: 'numeric', minute: '2-digit', hour12: options.hour12 }
    : parts;
  const ownText = formatRange(formatterFor(options.locale, { ...own, timeZone: eventZone }), start, range.end?.date ?? null);
  const city = (eventZone.split('/').pop() || eventZone).replace(/_/g, ' ');
  return `${text} (${ownText} ${city})`;
}
