import { parseISO } from 'date-fns';
import { fromWallClock, getWallClock, isValidTimeZone, parseLocalDateTime, type WallClock } from '@/lib/timezone';
import type { CalendarEvent } from '@/lib/jmap/types';
import { parseDurationParts } from './calendar-duration';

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
  if (event.start && event.timeZone && isValidTimeZone(event.timeZone)) {
    const wall = parseLocalDateTime(event.start);
    if (wall) return fromWallClock(wall, event.timeZone);
  }
  return null;
}

/** Add nominal days in the organizer's zone, then elapsed seconds on the timeline. */
export function endInstant(start: Date, duration: string | undefined, zone?: string | null): Date {
  const parts = duration && parseDurationParts(duration);
  if (!parts || isNaN(start.getTime())) return start;
  const { days, seconds } = parts;
  const base = days && zone && isValidTimeZone(zone)
    ? fromWallClock(shiftWallClock(getWallClock(start, zone), days, 0), zone).getTime()
    : start.getTime() + days * 86400000;
  return new Date(base + seconds * 1000);
}
