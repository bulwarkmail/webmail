import { parseISO } from 'date-fns';
import type { CalendarEvent, CalendarLocation } from '@/lib/jmap/types';
import { parseDurationSeconds } from '@/lib/calendar-duration';
import { readParticipantRoles } from '@/lib/calendar-participant-roles';
import { isValidTimeZone, toLocalDateTime } from '@/lib/timezone-core';

const EXPLICIT_OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

function isDateOnlyValue(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}$/.test(value);
}

function isMidnightValue(value: string): boolean {
  if (isDateOnlyValue(value)) {
    return true;
  }

  const match = value.match(/T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/);
  if (!match) {
    return false;
  }

  return match[1] === '00' && match[2] === '00' && (match[3] ?? '00') === '00';
}

function normalizeAllDayDurationValue(duration: string | undefined): string | undefined {
  const totalSeconds = parseDurationSeconds(duration);
  if (totalSeconds === null || totalSeconds < 86400 || totalSeconds % 86400 !== 0) {
    return duration;
  }

  return `P${totalSeconds / 86400}D`;
}

export function isAllDayEventLike(event: Pick<Partial<CalendarEvent>, 'start' | 'duration' | 'showWithoutTime' | 'timeZone'>): boolean {
  if (event.showWithoutTime) {
    return true;
  }

  if (event.timeZone) {
    return false;
  }

  if (!event.start || !event.duration || !isMidnightValue(event.start)) {
    return false;
  }

  const totalSeconds = parseDurationSeconds(event.duration);
  if (totalSeconds === null || totalSeconds < 86400 || totalSeconds % 86400 !== 0) {
    return false;
  }

  const start = parseISO(event.start);
  if (Number.isNaN(start.getTime())) {
    return false;
  }

  const end = new Date(start.getTime() + totalSeconds * 1000);
  return end.getHours() === 0
    && end.getMinutes() === 0
    && end.getSeconds() === 0
    && end.getMilliseconds() === 0;
}

/**
 * Stalwart returns "recurrenceRule" (singular) instead of RFC 8984 "recurrenceRules" (plural).
 * Normalize server responses to match the client's internal type.
 */
export function normalizeStalwartPropertyNames<T extends Partial<CalendarEvent>>(event: T): T {
  const raw = event as Record<string, unknown>;
  let patched = false;
  const updates: Partial<CalendarEvent> = {};

  if ('recurrenceRule' in raw && !('recurrenceRules' in raw)) {
    // JSCalendar 2.0 (jscalendarbis-15) defines recurrenceRule as a single object,
    // but Stalwart may also return it as an array (for JMAP-created events).
    // Normalize both forms to our internal array type.
    const val = raw.recurrenceRule;
    if (val != null && !Array.isArray(val) && typeof val === 'object') {
      updates.recurrenceRules = [val] as CalendarEvent['recurrenceRules'];
    } else {
      updates.recurrenceRules = val as CalendarEvent['recurrenceRules'];
    }
    patched = true;
  }
  if ('excludedRecurrenceRule' in raw && !('excludedRecurrenceRules' in raw)) {
    const val = raw.excludedRecurrenceRule;
    if (val != null && !Array.isArray(val) && typeof val === 'object') {
      updates.excludedRecurrenceRules = [val] as CalendarEvent['excludedRecurrenceRules'];
    } else {
      updates.excludedRecurrenceRules = val as CalendarEvent['excludedRecurrenceRules'];
    }
    patched = true;
  }

  if (!patched) return event;

  const result = { ...event, ...updates } as T;
  delete (result as Record<string, unknown>).recurrenceRule;
  delete (result as Record<string, unknown>).excludedRecurrenceRule;
  return result;
}

/**
 * A timed event without a duration lasts zero seconds (RFC 8984 default
 * PT0S). Stalwart drops a DTEND equal to DTSTART and then ends such an
 * event at 23:59:59 of its start day, so its utcEnd is wrong. Only server
 * objects carry utcStart, which keeps partial update patches untouched. (#837)
 */
function withZeroDurationEnd<T extends Partial<CalendarEvent>>(event: T): T {
  if (event.showWithoutTime || event.duration || !event.start || !event.utcStart) {
    return event;
  }
  return { ...event, duration: 'PT0S', utcEnd: event.utcStart } as T;
}

/**
 * A timed event whose `start` still carries `Z` or a UTC offset is an instant,
 * not a floating wall clock. Convert it into a LocalDateTime in its zone (or
 * `Etc/UTC` when no zone is set) so servers that strip `Z` on `CalendarEvent/set`
 * and local readers do not reinterpret the UTC timestamp as local time.
 */
function normalizeZonedStart<T extends Partial<CalendarEvent>>(event: T): T {
  if (event.showWithoutTime || typeof event.start !== 'string' || !EXPLICIT_OFFSET_RE.test(event.start)) {
    return event;
  }
  const instant = new Date(event.start);
  if (Number.isNaN(instant.getTime())) {
    return event;
  }
  const hasExplicitZone = typeof event.timeZone === 'string' && isValidTimeZone(event.timeZone);
  const targetZone = hasExplicitZone ? event.timeZone! : 'Etc/UTC';
  const localStart = toLocalDateTime(event.start, targetZone);
  if (localStart === event.start && hasExplicitZone) {
    return event;
  }
  return {
    ...event,
    start: localStart,
    ...(hasExplicitZone ? {} : { timeZone: 'Etc/UTC' }),
  } as T;
}

/**
 * An event as a server or a file gives it, in the app's form. `fromFile` for
 * one read from a message or a file: what it says about owners is the sender's
 * word (readParticipantRoles).
 */
export function normalizeCalendarEventLike<T extends Partial<CalendarEvent>>(event: T, fromFile = false): T {
  return normalizeEventTimes(readParticipantRoles(event, fromFile));
}

function normalizeEventTimes<T extends Partial<CalendarEvent>>(event: T): T {
  // First normalize Stalwart's singular property names to RFC 8984 plural forms
  const normalized = normalizeZonedStart(normalizeStalwartPropertyNames(event));

  if (!isAllDayEventLike(normalized)) {
    return withZeroDurationEnd(normalized);
  }

  return {
    ...normalized,
    showWithoutTime: true,
    duration: normalizeAllDayDurationValue(normalized.duration),
  } as T;
}

export function sanitizeOutgoingCalendarEventData<T extends Partial<CalendarEvent>>(event: T): T {
  // The app's own form already. A patch doesn't name the organizer, so its roles can't be read again.
  const normalized = normalizeEventTimes(event);
  if (!normalized.showWithoutTime) {
    return normalized;
  }

  const normalizedStart = normalized.start
    ? `${normalized.start.slice(0, 10)}T00:00:00`
    : normalized.start;

  return {
    ...normalized,
    start: normalizedStart,
    duration: normalizeAllDayDurationValue(normalized.duration),
    timeZone: null,
  } as T;
}
/**
 * The event's locations once the user typed `name` into its one location
 * field. Only members with a value go out: Stalwart exports a location that
 * has a description, locationTypes or links member, even a null one, as a
 * VLOCATION without a LOCATION line, and Google Calendar and Outlook read only
 * LOCATION, so guests saw no location (#1674). A location the event already
 * had keeps its key and its other members.
 */
export function locationsWithName(
  name: string,
  previous?: CalendarEvent['locations'] | null,
): NonNullable<CalendarEvent['locations']> {
  const [key, before] = Object.entries(previous ?? {})[0] ?? ['loc1', undefined];
  const kept = Object.fromEntries(Object.entries(before ?? {}).filter(([, value]) => value !== null && value !== undefined));
  return { [key]: { ...kept, '@type': 'Location', name } as CalendarLocation };
}
