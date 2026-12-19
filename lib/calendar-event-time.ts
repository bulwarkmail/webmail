import { endInstant } from '@/lib/calendar-zoned-time';
import { parseISO } from 'date-fns';
import { fromWallClock, isValidTimeZone, parseLocalDateTime, type WallClock } from '@/lib/timezone';
import type { CalendarEvent } from '@/lib/jmap/types';

/** Wall-clock arithmetic on plain fields, independent of any zone. */
export function shiftWallClock(w: WallClock, days: number, seconds: number): WallClock {
  const d = new Date(0);
  d.setUTCFullYear(w.year, w.month - 1, w.day + days);
  d.setUTCHours(w.hour, w.minute, w.second + seconds, 0);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

export function formatLocalDateTime(w: WallClock): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, '0');
  return `${pad(w.year, 4)}-${pad(w.month)}-${pad(w.day)}T${pad(w.hour)}:${pad(w.minute)}:${pad(w.second)}`;
}

/** CalendarEvent/parse returns the organizer's local time without utcStart (#1252). */
export function eventStartInstant(event: Partial<CalendarEvent>): Date | null {
  if (event.showWithoutTime) return null;
  if (event.utcStart) {
    const utc = parseISO(event.utcStart);
    if (!isNaN(utc.getTime())) return utc;
  }
  if (event.start) {
    if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(event.start)) {
      const instant = parseISO(event.start);
      if (!isNaN(instant.getTime())) return instant;
    }
    if (event.timeZone && isValidTimeZone(event.timeZone)) {
      const wall = parseLocalDateTime(event.start);
      if (wall) return fromWallClock(wall, event.timeZone);
    }
  }
  return null;
}

/** A server-provided end takes precedence, including on an expanded occurrence. */
export function eventEndInstant(event: CalendarEvent, start = eventStartInstant(event)): Date | null {
  if (!event.showWithoutTime && event.utcEnd) {
    const utc = parseISO(event.utcEnd);
    if (!isNaN(utc.getTime())) return utc;
  }
  return start && endInstant(start, event.duration, event.timeZone);
}
