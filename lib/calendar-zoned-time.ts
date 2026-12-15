import { parseDurationParts } from './calendar-duration';

/** The wall-clock fields of a parsed LocalDateTime, read as UTC. */
export function wallClockFieldsAsUtc(wall: Date): number {
  return Date.UTC(
    wall.getFullYear(), wall.getMonth(), wall.getDate(),
    wall.getHours(), wall.getMinutes(), wall.getSeconds(),
  );
}

// Cache Intl formatters per IANA timezone id - constructing them is expensive
// and recurrence expansion, the store and the views call this for every event.
// `null` marks ids the runtime rejected so we don't retry them. The ids come
// from event data, invitations included, so the oldest entry goes at the cap.
const TZ_FORMATTER_CACHE_MAX = 500;
const tzFormatterCache = new Map<string, Intl.DateTimeFormat | null>();

function getTzFormatter(timeZone: string): Intl.DateTimeFormat | null {
  let formatter = tzFormatterCache.get(timeZone);
  if (formatter === undefined) {
    try {
      formatter = new Intl.DateTimeFormat('en-CA', {
        timeZone,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: false,
      });
    } catch {
      formatter = null;
    }
    if (tzFormatterCache.size >= TZ_FORMATTER_CACHE_MAX) {
      tzFormatterCache.delete(tzFormatterCache.keys().next().value as string);
    }
    tzFormatterCache.set(timeZone, formatter);
  }
  return formatter;
}

/** The wall-clock reading of `instant` in the formatter's zone, re-encoded as a UTC timestamp. */
function wallClockAsUtcTimestamp(formatter: Intl.DateTimeFormat, instant: number): number {
  const map: Record<string, string> = {};
  for (const part of formatter.formatToParts(new Date(instant))) {
    if (part.type !== 'literal') map[part.type] = part.value;
  }
  const hour = map.hour === '24' ? 0 : Number(map.hour);
  return Date.UTC(
    Number(map.year), Number(map.month) - 1, Number(map.day),
    hour, Number(map.minute), Number(map.second),
  );
}

function instantAtWallTime(wallMs: number, formatter: Intl.DateTimeFormat): Date {
  let guess = wallMs;
  for (let i = 0; i < 2; i++) {
    guess = wallMs - (wallClockAsUtcTimestamp(formatter, guess) - guess);
  }
  return new Date(guess);
}

/**
 * Interpret the wall-clock fields of `wall` as a local time in `timeZone`
 * and return the corresponding UTC instant. Two fixup iterations converge
 * for all real offsets, including across DST transitions.
 */
export function zonedWallTimeToUtc(wall: Date, timeZone: string): Date | null {
  const formatter = getTzFormatter(timeZone);
  if (!formatter) return null;
  return instantAtWallTime(wallClockFieldsAsUtc(wall), formatter);
}

/**
 * Add nominal days in the organizer's zone, then elapsed seconds on the
 * timeline. Also used in the desktop reminder worker, without user settings.
 */
export function endInstant(start: Date, duration: string | undefined, zone?: string | null): Date {
  const parts = duration && parseDurationParts(duration);
  if (!parts || isNaN(start.getTime())) return start;
  return shiftInstant(start, parts.days, parts.seconds, zone);
}

/**
 * `days` nominal days in `zone` (the same wall-clock time, across a clock
 * change), then `seconds` elapsed. Either may be negative.
 */
export function shiftInstant(start: Date, days: number, seconds: number, zone?: string | null): Date {
  if (isNaN(start.getTime())) return start;
  const formatter = days && zone ? getTzFormatter(zone) : null;
  let base = start.getTime() + days * 86400000;
  if (formatter) {
    const wall = wallClockAsUtcTimestamp(formatter, start.getTime());
    base = instantAtWallTime(wall + days * 86400000, formatter).getTime() + start.getMilliseconds();
  }
  return new Date(base + seconds * 1000);
}
