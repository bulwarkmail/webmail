import type { CalendarEvent } from '@/lib/jmap/types';
import { formatIsoInTimeZone } from '@/lib/calendar-utils';

/**
 * Reconciles UTC-form VEVENT timestamps (`DTSTART:...Z` / `DTEND:...Z`) from
 * a raw iCalendar feed against the events returned by `CalendarEvent/parse`.
 *
 * Google Calendar and other providers emit non-recurring events in UTC form
 * (`DTSTART:20261226T000000Z`) alongside `X-WR-TIMEZONE` / `VTIMEZONE` headers,
 * while recurring events carry `DTSTART;TZID=...` and all-day events carry
 * `DTSTART;VALUE=DATE:...`. Preserving the UTC wall clock + `Etc/UTC` zone for
 * `Z`-suffixed VEVENTs guarantees they display in the user's zone (e.g.
 * `America/Toronto` = UTC-5) rather than being shifted by the local offset,
 * while leaving `TZID` and `VALUE=DATE` events untouched.
 */

const UTC_DATE_TIME_RE = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z$/i;

interface UtcEventTiming {
  start: string;
  /** The start as an instant (ms since the epoch). */
  startMs: number;
  duration?: string;
}

function parseUtcStamp(value: string): { local: string; ms: number } | null {
  const m = UTC_DATE_TIME_RE.exec(value.trim());
  if (!m) return null;
  const [, year, month, day, hour, minute, second] = m;
  const ms = Date.UTC(
    Number(year),
    Number(month) - 1,
    Number(day),
    Number(hour),
    Number(minute),
    Number(second),
  );
  if (Number.isNaN(ms)) return null;
  return {
    local: `${year}-${month}-${day}T${hour}:${minute}:${second}`,
    ms,
  };
}

function formatDurationSeconds(totalSeconds: number): string {
  if (totalSeconds <= 0) return 'PT0S';
  const hours = Math.floor(totalSeconds / 3600);
  const minutes = Math.floor((totalSeconds % 3600) / 60);
  const seconds = totalSeconds % 60;
  let out = 'PT';
  if (hours) out += `${hours}H`;
  if (minutes) out += `${minutes}M`;
  if (seconds) out += `${seconds}S`;
  return out;
}

interface ParsedProp {
  name: string;
  params: string;
  value: string;
}

/** Split an unfolded RFC 5545 content line into name, raw params, and value. */
function parseContentLine(line: string): ParsedProp | null {
  let inQuotes = false;
  let colonIndex = -1;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if (ch === ':' && !inQuotes) {
      colonIndex = i;
      break;
    }
  }
  if (colonIndex <= 0) return null;
  const head = line.slice(0, colonIndex);
  const value = line.slice(colonIndex + 1);
  const semiIndex = head.indexOf(';');
  const name = (semiIndex === -1 ? head : head.slice(0, semiIndex)).trim().toUpperCase();
  const params = semiIndex === -1 ? '' : head.slice(semiIndex + 1);
  return { name, params, value };
}

function hasParam(params: string, name: string, expectedValue?: string): boolean {
  if (!params) return false;
  const upperName = name.toUpperCase();
  const upperExpected = expectedValue?.toUpperCase();
  // Walk semicolon-separated parameters while respecting quoted values.
  const parts: string[] = [];
  let start = 0;
  let inQuotes = false;
  for (let i = 0; i <= params.length; i++) {
    const ch = params[i];
    if (ch === '"') {
      inQuotes = !inQuotes;
    } else if ((ch === ';' || i === params.length) && !inQuotes) {
      parts.push(params.slice(start, i));
      start = i + 1;
    }
  }
  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim().toUpperCase() !== upperName) continue;
    if (upperExpected === undefined) return true;
    const raw = part.slice(eq + 1).trim().replace(/^"|"$/g, '').toUpperCase();
    if (raw === upperExpected) return true;
  }
  return false;
}

function unescapeIcsText(value: string): string {
  return value.replace(/\\([\\,;])/g, '$1').trim();
}

/**
 * Extract UTC-form master VEVENT start/duration indexed by UID.
 * VEVENTs with `TZID`, `VALUE=DATE`, or `RECURRENCE-ID` are skipped so named
 * zones, all-day events, and recurrence overrides stay untouched.
 */
export function extractUtcEventTimings(icsText: string): {
  byUid: Map<string, UtcEventTiming>;
  singleFallback: UtcEventTiming | null;
} {
  const byUid = new Map<string, UtcEventTiming>();
  const ambiguousUids = new Set<string>();
  let totalMasterVevents = 0;
  let singleFallback: UtcEventTiming | null = null;

  if (!icsText || !/BEGIN:VEVENT/i.test(icsText)) {
    return { byUid, singleFallback };
  }

  // RFC 5545 §3.1: unfold CRLF/LF followed by a single space or horizontal tab.
  const lines = icsText.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);

  const stack: string[] = [];
  let inMasterVevent = false;
  let uid: string | null = null;
  let hasRecurrenceId = false;
  let dtStart: { local: string; ms: number } | null = null;
  let dtEnd: { local: string; ms: number } | null = null;

  const resetEvent = () => {
    uid = null;
    hasRecurrenceId = false;
    dtStart = null;
    dtEnd = null;
  };

  for (const line of lines) {
    if (!line) continue;
    const prop = parseContentLine(line);
    if (!prop) continue;

    if (prop.name === 'BEGIN') {
      const comp = prop.value.trim().toUpperCase();
      stack.push(comp);
      if (comp === 'VEVENT' && stack.length === 2 && stack[0] === 'VCALENDAR') {
        inMasterVevent = true;
        resetEvent();
      }
      continue;
    }

    if (prop.name === 'END') {
      const comp = prop.value.trim().toUpperCase();
      if (inMasterVevent && comp === 'VEVENT' && stack.length === 2 && stack[1] === 'VEVENT') {
        if (!hasRecurrenceId) {
          totalMasterVevents += 1;
          if (dtStart) {
            const timing: UtcEventTiming = {
              start: dtStart.local,
              startMs: dtStart.ms,
              ...(dtEnd && dtEnd.ms >= dtStart.ms
                ? { duration: formatDurationSeconds(Math.round((dtEnd.ms - dtStart.ms) / 1000)) }
                : {}),
            };
            if (uid) {
              const existing = byUid.get(uid);
              if (existing && (existing.start !== timing.start || existing.duration !== timing.duration)) {
                ambiguousUids.add(uid);
                byUid.delete(uid);
              } else if (!ambiguousUids.has(uid)) {
                byUid.set(uid, timing);
              }
            } else {
              singleFallback = timing;
            }
          }
        }
        inMasterVevent = false;
        resetEvent();
      }
      if (stack.length > 0) stack.pop();
      continue;
    }

    // Only read properties directly on the VEVENT, never nested VALARM etc.
    if (!inMasterVevent || stack.length !== 2) continue;

    if (prop.name === 'UID') {
      uid = unescapeIcsText(prop.value);
    } else if (prop.name === 'RECURRENCE-ID') {
      hasRecurrenceId = true;
    } else if (prop.name === 'DTSTART') {
      if (!hasParam(prop.params, 'TZID') && !hasParam(prop.params, 'VALUE', 'DATE')) {
        dtStart = parseUtcStamp(prop.value);
      }
    } else if (prop.name === 'DTEND') {
      if (!hasParam(prop.params, 'TZID') && !hasParam(prop.params, 'VALUE', 'DATE')) {
        dtEnd = parseUtcStamp(prop.value);
      }
    }
  }

  return {
    byUid,
    singleFallback: totalMasterVevents === 1 ? singleFallback : null,
  };
}

/**
 * Ensures any parsed event whose source VEVENT used UTC `DTSTART:...Z` keeps
 * its instant (not shifted into or labelled with another zone, and not
 * coerced to floating/all-day). Without `userZone` it keeps the UTC wall
 * clock and `Etc/UTC`. With `userZone` (a file the user imports), a single
 * event is moved to that zone at the same instant, so the editor shows the
 * time as announced. A recurring one, or one with extra dates, stays in
 * UTC: its clock time does not move at a DST change, and its override
 * keys stay valid.
 */
export function reconcileIcsUtcTimes<T extends Partial<CalendarEvent>>(
  events: T[],
  icsText: string,
  userZone?: string,
): T[] {
  if (events.length === 0 || !icsText) return events;
  const { byUid, singleFallback } = extractUtcEventTimings(icsText);
  if (byUid.size === 0 && !singleFallback) return events;

  return events.map((event) => {
    if (event.recurrenceId) return event;
    const timing = (event.uid ? byUid.get(event.uid) : undefined)
      ?? (!event.uid && events.length === 1 ? singleFallback : null);
    if (!timing) return event;

    // Only a single event moves: the override keys of a series or of extra
    // dates (RDATE) are clock times in the event's zone.
    const single = !event.recurrenceRules?.length && !Object.keys(event.recurrenceOverrides ?? {}).length;
    const toUserZone = !!userZone && single;
    const start = toUserZone ? formatIsoInTimeZone(new Date(timing.startMs), userZone) : timing.start;
    const zone = toUserZone ? userZone : 'Etc/UTC';
    const needsStart = event.start !== start;
    const needsZone = event.timeZone !== zone;
    const needsTimed = event.showWithoutTime === true;
    const needsDuration = timing.duration !== undefined && !event.duration;
    if (!needsStart && !needsZone && !needsTimed && !needsDuration) {
      return event;
    }

    return {
      ...event,
      start,
      timeZone: zone,
      ...(needsTimed ? { showWithoutTime: false } : {}),
      ...(needsDuration ? { duration: timing.duration } : {}),
    };
  });
}
