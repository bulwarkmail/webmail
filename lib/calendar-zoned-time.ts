import { parseISO } from 'date-fns';
import { parseLocalDateTime } from './timezone-core';
import { parseDurationParts } from './calendar-duration';
import { setBounded } from './bounded-map';

/** Clock fields as a UTC timestamp; the month counts from 0 and any field may run over. */
export function wallFieldsAsUtc(year: number, month: number, day: number, hour = 0, minute = 0, second = 0): number {
  const date = new Date(0);
  date.setUTCFullYear(year, month, day);
  return date.setUTCHours(hour, minute, second, 0);
}

/**
 * The wall clock a Date was made for, where the browser's own clock skips it:
 * the Date itself then reads an hour later. As a UTC timestamp of its fields.
 */
const skippedWalls = new WeakMap<Date, number>();

/** The wall-clock fields of a parsed LocalDateTime, read as UTC. */
export function wallClockFieldsAsUtc(wall: Date): number {
  return skippedWalls.get(wall) ?? wallFieldsAsUtc(
    wall.getFullYear(), wall.getMonth(), wall.getDate(),
    wall.getHours(), wall.getMinutes(), wall.getSeconds(),
  );
}

/** wallClockFieldsAsUtc with the milliseconds. */
export function wallMs(wall: Date): number {
  return wallClockFieldsAsUtc(wall) + wall.getMilliseconds();
}

/** The Date whose local fields read the wall clock `ms` (as wallMs gives it), remembered where the browser's clock skips it. */
export function dateForWall(ms: number): Date {
  const wall = new Date(ms);
  const date = new Date(2000, 0, 1);
  date.setFullYear(wall.getUTCFullYear(), wall.getUTCMonth(), wall.getUTCDate());
  date.setHours(wall.getUTCHours(), wall.getUTCMinutes(), wall.getUTCSeconds(), wall.getUTCMilliseconds());
  if (wallMs(date) !== ms) skippedWalls.set(date, ms);
  return date;
}

/** parseISO that remembers a LocalDateTime the browser's own clock skips. */
export function parseWall(value: string): Date {
  const date = parseISO(value);
  const wall = parseLocalDateTime(value);
  if (!wall || isNaN(date.getTime())) return date;
  const ms = wallFieldsAsUtc(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute, wall.second);
  return wallMs(date) === ms ? date : dateForWall(ms);
}

/** The LocalDateTime a Date stands for ("yyyy-MM-ddTHH:mm:ss"). */
export function wallString(date: Date): string {
  return new Date(wallClockFieldsAsUtc(date)).toISOString().slice(0, 19);
}

/** Whether the browser's own clock skips the wall clock `date` was made for. */
export function isSkippedWall(date: Date): boolean {
  return skippedWalls.has(date);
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
    setBounded(tzFormatterCache, timeZone, formatter, TZ_FORMATTER_CACHE_MAX);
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
  const offsetAt = (instant: number) => wallClockAsUtcTimestamp(formatter, instant) - instant;
  const first = offsetAt(wallMs);
  const second = offsetAt(wallMs - first);
  const instant = wallMs - second;
  // A time the clocks skip is read with the offset from before the change
  // (RFC 5545 §3.3.5), the smaller of the two.
  return new Date(first !== second && offsetAt(instant) !== second ? wallMs - Math.min(first, second) : instant);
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
