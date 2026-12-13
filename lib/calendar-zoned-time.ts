import { parseDurationParts } from './calendar-duration';

/** The wall-clock fields of a parsed LocalDateTime, read as UTC. */
export function wallClockFieldsAsUtc(wall: Date): number {
  return Date.UTC(
    wall.getFullYear(), wall.getMonth(), wall.getDate(),
    wall.getHours(), wall.getMinutes(), wall.getSeconds(),
  );
}

// One cache per expansion, including null for rejected zone IDs. Hundreds
// of occurrences can reuse a formatter without retaining input across requests.
export type ZoneFormatters = Map<string, Intl.DateTimeFormat | null>;

function getTzFormatter(timeZone: string, formatters?: ZoneFormatters): Intl.DateTimeFormat | null {
  let formatter = formatters?.get(timeZone);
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
    formatters?.set(timeZone, formatter);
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
export function zonedWallTimeToUtc(wall: Date, timeZone: string, formatters?: ZoneFormatters): Date | null {
  const formatter = getTzFormatter(timeZone, formatters);
  if (!formatter) return null;
  return instantAtWallTime(wallClockFieldsAsUtc(wall), formatter);
}

/**
 * Add nominal days in the organizer's zone, then elapsed seconds on the
 * timeline. Also used in the desktop reminder worker, without user settings.
 */
export function endInstant(
  start: Date, duration: string | undefined, zone?: string | null, formatters?: ZoneFormatters,
): Date {
  const parts = duration && parseDurationParts(duration);
  if (!parts || isNaN(start.getTime())) return start;
  const { days, seconds } = parts;
  const formatter = days && zone ? getTzFormatter(zone, formatters) : null;
  let base = start.getTime() + days * 86400000;
  if (formatter) {
    const wall = wallClockAsUtcTimestamp(formatter, start.getTime());
    base = instantAtWallTime(wall + days * 86400000, formatter).getTime() + start.getMilliseconds();
  }
  return new Date(base + seconds * 1000);
}
