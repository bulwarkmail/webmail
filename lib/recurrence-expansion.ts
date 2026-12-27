/**
 * Client-side recurrence expansion for JSCalendar events.
 *
 * The dates a rule gives come from lib/recurrence-dates.ts.
 *
 * Used for servers that do not accept the synthetic ids produced by
 * CalendarEvent/query?expandRecurrences=true in CalendarEvent/set (see
 * lib/recurrence-instances.ts): raw events (with real,
 * mutable ids) are fetched and recurring series are expanded into individual
 * occurrences in the browser. Occurrences a server already expanded (no
 * recurrence rule of their own) pass through unchanged.
 */

import { parseISO, format, addDays } from 'date-fns';
import type { CalendarEvent, CalendarRecurrenceRule } from '@/lib/jmap/types';
import { parseDurationParts, parseDurationSeconds } from '@/lib/calendar-duration';
import {
  endInstant, isSkippedWall, parseWall, wallClockFieldsAsUtc, wallMs, wallString, zonedWallTimeToUtc,
} from '@/lib/calendar-zoned-time';
import {
  BASE_OCCURRENCES, countDates, EVENT_STEPS, excludedBy, generateDates, mostOccurrences, type StepBudget,
} from '@/lib/recurrence-dates';
import { applyOverridePatch, isServerRecurrenceInstance } from '@/lib/recurrence-instances';

/** Occurrences beyond BASE_OCCURRENCES that all series of one call share: a calendar full of crowded ones must not freeze the page. */
const SHARED_OCCURRENCES = 20_000;
/** Steps (see StepBudget) every series of a call gets: a counted daily one of some years, twice. */
const BASE_STEPS = 5_000;
/** Steps beyond BASE_STEPS that all series of one call share. */
const SHARED_STEPS = 1_000_000;

/**
 * Given a master event and a date range, return an array of "virtual" occurrence
 * events. Each occurrence carries a synthetic `id` (for dedup in React) and a
 * `masterEventId` field that points back to the real server-side ID so the
 * store can use it for mutations.
 *
 * Non-recurring events are returned as-is. For recurring events the master is
 * **not** returned - only expanded instances within the range, the first
 * `maxOccurrences` of a series at most.
 */
export function expandRecurringEvents(
  events: CalendarEvent[],
  rangeStart: string,
  rangeEnd: string,
  maxOccurrences?: number,
): CalendarEvent[] {
  const start = parseISO(rangeStart);
  const end = parseISO(rangeEnd);
  const result: CalendarEvent[] = [];
  const most = maxOccurrences ?? mostOccurrences(start, end);
  let shared = SHARED_OCCURRENCES;
  let sharedSteps = SHARED_STEPS;

  // Collect UIDs of master recurring events so we can skip their
  // server-returned override instances (which have recurrenceId set).
  // The master's recurrenceOverrides already accounts for them.
  const recurringUids = new Set<string>();
  for (const event of events) {
    if (event.recurrenceRules?.length && event.uid && !event.recurrenceId) {
      recurringUids.add(event.uid);
    }
  }

  for (const event of events) {
    // Skip override instances returned by the server - they belong to a
    // master recurring event and are already handled via recurrenceOverrides.
    if (event.recurrenceId && event.uid && recurringUids.has(event.uid)) {
      continue;
    }

    // An occurrence the server already expanded is a single instance even
    // though it carries its series' recurrence rule (lib/recurrence-instances.ts
    // hydrates it with that); never expand it again.
    if (!event.recurrenceRules?.length || isServerRecurrenceInstance(event)) {
      result.push(event);
      continue;
    }

    const steps = Math.min(EVENT_STEPS, BASE_STEPS + sharedSteps);
    const budget: StepBudget = { left: steps };
    const occurrences = expandEvent(event, start, end, Math.min(most, BASE_OCCURRENCES + shared), budget);
    sharedSteps -= Math.max(0, steps - Math.max(0, budget.left) - BASE_STEPS);
    shared -= Math.max(0, occurrences.length - BASE_OCCURRENCES);
    for (const occurrence of occurrences) result.push(occurrence);
  }

  return result;
}

/** How far from its new start, or its planned one, an occurrence is looked for. */
const MOVED_DAYS = 60;

/** The occurrence of `series` planned for `recurrenceId`, wherever it was moved to. Null when there is none. */
export function occurrenceOf(series: CalendarEvent, recurrenceId: string): CalendarEvent | null {
  const planned = parseISO(recurrenceId);
  if (isNaN(planned.getTime())) return null;
  // Moved by months: around where it is now.
  const moved = parseISO(series.recurrenceOverrides?.[recurrenceId]?.start ?? '');
  const around = isNaN(moved.getTime()) ? planned : moved;
  const day = (offset: number) => format(addDays(around, offset), "yyyy-MM-dd'T'HH:mm:ss");
  return expandRecurringEvents([series], day(-MOVED_DAYS), day(MOVED_DAYS)).find((event) => event.recurrenceId === recurrenceId) ?? null;
}

/**
 * How many occurrences `rule` gives a series that starts at `start` before
 * `before`, both LocalDateTimes on the series' own wall clock, its start
 * included: how much of the rule's COUNT the part of the series before
 * `before` uses up (the start counts as the first occurrence, RFC 5545).
 */
export function occurrencesBefore(start: string, rule: CalendarRecurrenceRule, before: string): number {
  const from = parseWall(start);
  const until = parseWall(before);
  if (isNaN(from.getTime()) || isNaN(until.getTime())) return 0;
  return countDates(from, rule, until);
}

/**
 * Whether a series that starts at `start` and repeats by `rules` has an
 * occurrence at `recurrenceId`, both LocalDateTimes on its own wall clock.
 * Its start always is one.
 */
export function seriesOccursAt(
  start: string,
  rules: CalendarRecurrenceRule[] | null | undefined,
  recurrenceId: string,
): boolean {
  const from = parseWall(start);
  const at = parseWall(recurrenceId);
  if (isNaN(from.getTime()) || isNaN(at.getTime())) return false;
  if (wallMs(at) === wallMs(from)) return true;
  const until = new Date(at.getTime() + 1000);
  const budget: StepBudget = { left: EVENT_STEPS };
  return (rules ?? []).some((rule) => generateDates(from, rule, at, until, true, undefined, budget).some((date) => wallMs(date) === wallMs(at)));
}

function occurrenceDateKey(master: CalendarEvent, date: Date): string {
  // An hour the clocks go back over has one wall clock and two instants.
  return master.showWithoutTime ? wallString(date).slice(0, 10) : `${wallString(date)} ${date.getTime()}`;
}

function expandEvent(
  master: CalendarEvent,
  rangeStart: Date,
  rangeEnd: Date,
  maxOccurrences: number,
  budget: StepBudget,
): CalendarEvent[] {
  const eventStart = parseWall(master.start);
  if (isNaN(eventStart.getTime())) return [];

  const rules = master.recurrenceRules || [];
  const overrides = master.recurrenceOverrides || {};
  const occurrences: CalendarEvent[] = [];
  const seenDates = new Set<string>();

  const datesByRule: Date[][] = [];
  let planned = 0;
  for (const rule of rules) {
    const dates = generateDates(eventStart, rule, rangeStart, rangeEnd, true, maxOccurrences - planned, budget);
    datesByRule.push(dates);
    planned += dates.length;
    if (planned >= maxOccurrences) break;
  }

  // RFC 8984 §4.3.3: occurrences produced by excludedRecurrenceRules
  // (iCalendar EXRULE) are removed from the recurrence set.
  const excludingRules = planned > 0 ? master.excludedRecurrenceRules || [] : [];
  // Set aside, so that rules that use up the rest leave the checks for the
  // dates they were worked out for.
  let checks = Math.min(planned * excludingRules.length, Math.max(0, budget.left) / 2);
  budget.left -= checks;
  const exclusions = excludingRules.map((rule) => excludedBy(eventStart, rule, rangeStart, rangeEnd, !!master.showWithoutTime, budget));
  const isExcluded = (date: Date) => {
    checks -= exclusions.length;
    return checks < 0 || exclusions.some((excludes) => excludes(date));
  };

  for (const dates of datesByRule) {
    const given = dates.some(isSkippedWall) ? new Set(dates.map(wallString)) : null;
    for (const date of dates) {
      const dateKey = occurrenceDateKey(master, date);

      if (seenDates.has(dateKey)) continue;
      if (isExcluded(date)) continue;
      seenDates.add(dateKey);

      let recurrenceId = wallString(date);
      if (master.showWithoutTime) recurrenceId = `${recurrenceId.slice(0, 10)}T00:00:00`;
      else if (given && isSkippedWall(date) && !(recurrenceId in overrides)) {
        // An override may be stored under the time the browser's clock moved
        // the occurrence to, unless the rule gives that time as well.
        const moved = format(date, "yyyy-MM-dd'T'HH:mm:ss");
        if (moved in overrides && !given.has(moved)) {
          recurrenceId = moved;
          seenDates.add(occurrenceDateKey(master, parseWall(moved)));
        }
      }

      const override = overrides[recurrenceId] as (Partial<CalendarEvent> & { excluded?: boolean }) | undefined;
      if (override?.excluded) continue;

      const occurrence = createOccurrence(master, date, recurrenceId, override);
      if (isInRange(occurrence, date, override, rangeStart, rangeEnd)) occurrences.push(occurrence);
    }
  }

  // Add overrides that define new dates not generated by rules (RDATE
  // equivalent), and occurrences an override moved here from outside the range.
  for (const [recurrenceId, rawOverride] of Object.entries(overrides)) {
    const override = rawOverride as Partial<CalendarEvent> & { excluded?: boolean };
    if (override.excluded) continue;
    const overrideDate = parseWall(recurrenceId);
    if (isNaN(overrideDate.getTime())) continue;

    // Overrides take precedence over excludedRecurrenceRules (they re-add
    // a concrete instance), so only dedupe against already-generated dates.
    const dateKey = occurrenceDateKey(master, overrideDate);
    if (seenDates.has(dateKey)) continue;

    const occurrence = createOccurrence(master, overrideDate, recurrenceId, override);
    if (!isInRange(occurrence, overrideDate, override, rangeStart, rangeEnd)) continue;
    seenDates.add(dateKey);
    occurrences.push(occurrence);
  }

  return occurrences;
}

// Override keys that move or resize an occurrence (their first segment).
const TIMING_KEYS = new Set(['start', 'duration', 'timeZone', 'showWithoutTime']);

/**
 * Whether an occurrence belongs in [rangeStart, rangeEnd). One that its
 * override moves or resizes goes by its own start and end - where the rule
 * put it says nothing about where it is now. Any other goes by `date`, where
 * the rule put it, like the plain occurrences around it.
 */
function isInRange(
  occurrence: CalendarEvent,
  date: Date,
  override: Partial<CalendarEvent> | undefined,
  rangeStart: Date,
  rangeEnd: Date,
): boolean {
  const moved = !!override && Object.keys(override).some((key) => TIMING_KEYS.has(key.split('/', 1)[0]));
  if (!moved) return wallMs(date) >= wallMs(rangeStart) && wallMs(date) < wallMs(rangeEnd);
  const own = occurrence.showWithoutTime ? null : plausibleInstants(occurrence);
  const start = own?.start ?? validDate(occurrence.start);
  if (!start) return false;
  const end = own?.end ?? new Date(start.getTime() + (parseDurationSeconds(occurrence.duration) ?? 0) * 1000);
  if (end <= start) return start >= rangeStart && start < rangeEnd;
  return start < rangeEnd && end > rangeStart;
}

// UTC-12 to UTC+14: the furthest an instant is from the wall clock it names.
const MAX_ZONE_OFFSET_MS = 14 * 60 * 60 * 1000;

/** `value` parsed, or null when it is missing or does not parse. */
function validDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = parseISO(value);
  return isNaN(date.getTime()) ? null : date;
}

/** `value` parsed, when it is within a time zone's offset of the wall clock `wallMs`. */
function instantNear(value: string | null | undefined, wallMs: number): Date | null {
  const instant = validDate(value);
  return instant && Math.abs(instant.getTime() - wallMs) <= MAX_ZONE_OFFSET_MS ? instant : null;
}

/**
 * An event's utcStart and utcEnd, where they can be its own: each within a
 * time zone's offset of the wall-clock start and end, the end not before the
 * start. `end` is null when only the start passes. For a series' master
 * Stalwart has answered both with "32548-12-04T15:30:07Z" once every
 * occurrence was overridden or excluded, and with the next plain
 * occurrence's times once the first one was (seen on 0.16.23).
 */
function plausibleInstants(
  event: Pick<CalendarEvent, 'start' | 'duration' | 'utcStart' | 'utcEnd'>,
): { start: Date; end: Date | null } | null {
  const wall = validDate(event.start);
  if (!wall) return null;
  const wallStart = wallClockFieldsAsUtc(wall);
  const start = instantNear(event.utcStart, wallStart);
  if (!start) return null;
  const end = instantNear(event.utcEnd, wallStart + (parseDurationSeconds(event.duration) ?? 0) * 1000);
  return { start, end: end && end >= start ? end : null };
}

function createOccurrence(
  master: CalendarEvent,
  date: Date,
  recurrenceId: string,
  override?: Partial<CalendarEvent>,
): CalendarEvent {
  const startStr = master.showWithoutTime ? `${wallString(date).slice(0, 10)}T00:00:00` : wallString(date);

  // The occurrence as the rule generates it, with its override applied as
  // a patch: a moved or resized occurrence has its own start, time zone and
  // duration from here on.
  const generated = { ...master, start: startStr };
  const occurrence = override
    ? applyOverridePatch(generated, override as Record<string, unknown>)
    : generated;
  const start = occurrence.start || startStr;

  // Compute utcStart/utcEnd for this occurrence so that getEventStartDate()
  // and getEventEndDate() (which prefer utcStart/utcEnd for timed events)
  // return the correct dates instead of the master's original UTC times.
  let utcStart: string | undefined;
  let utcEnd: string | undefined;
  const wall = parseWall(start);
  if (!occurrence.showWithoutTime && !isNaN(wall.getTime())) {
    const masterInstants = plausibleInstants(master);
    // Use the event's zone for each occurrence. A fixed UTC offset would
    // move the meeting by an hour on the other side of a DST transition.
    const zoned = occurrence.timeZone ? zonedWallTimeToUtc(wall, occurrence.timeZone) : null;
    const instant = zoned ?? (masterInstants
      ? new Date(wall.getTime() + masterInstants.start.getTime() - parseISO(master.start).getTime())
      : null);
    if (instant) {
      utcStart = instant.toISOString();
      const own = override && 'duration' in override ? parseDurationParts(occurrence.duration) : null;
      const duration = own ? occurrence.duration : master.duration;
      const parts = own ?? parseDurationParts(duration);
      // A nominal day belongs to this occurrence's wall clock. For exact
      // lengths the master's own instants take precedence unless overridden.
      if (!parts?.days && !own && masterInstants?.end) {
        const length = masterInstants.end.getTime() - masterInstants.start.getTime();
        utcEnd = new Date(instant.getTime() + length).toISOString();
      } else if (parts) {
        utcEnd = endInstant(instant, duration, occurrence.timeZone).toISOString();
      }
    }
  }

  // The master's utcStart/utcEnd place its first occurrence, not this one:
  // an occurrence carries the instants worked out for it, or none.
  const { utcStart: _masterStart, utcEnd: _masterEnd, ...series } = occurrence;
  return {
    ...series,
    id: `${master.id}:${recurrenceId}`,
    originalId: master.originalId || master.id,
    uid: master.uid,
    calendarIds: master.calendarIds,
    start,
    ...(utcStart ? { utcStart } : {}),
    ...(utcEnd ? { utcEnd } : {}),
    recurrenceId,
    recurrenceRules: master.recurrenceRules,
    recurrenceOverrides: master.recurrenceOverrides,
    excludedRecurrenceRules: master.excludedRecurrenceRules,
  } as CalendarEvent;
}
