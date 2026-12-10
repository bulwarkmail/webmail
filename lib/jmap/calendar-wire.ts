/**
 * Calendars, events and tasks as Stalwart sends and takes them: the
 * properties asked for, and the conversions on the way in and out.
 */
import type { JmapResult } from './core/protocol';
import type { BusyPeriod, CalendarEvent, CalendarTask } from './types';
import { normalizeStalwartPropertyNames } from '@/lib/calendar-event-normalization';
import { canonicalTimeZone, getEffectiveTimeZone } from '@/lib/timezone';

/** Per-id failure entry of a CalendarEvent/set (`notCreated` / `notDestroyed`). */
export interface CalendarSetError {
  type?: string;
  description?: string;
}

// Stalwart's default property list for Calendar/get omits shareWith, isVisible,
// includeInAvailability, and the default-alerts properties. Without an explicit
// `properties` list the share indicator and share dialog can't see existing
// shares after a fresh login (only the optimistic in-memory update from the
// share action would carry it). Always request the full set we render.
export const CALENDAR_PROPERTIES = [
  "id",
  "name",
  "description",
  "color",
  "sortOrder",
  "isSubscribed",
  "isVisible",
  "isDefault",
  "includeInAvailability",
  "defaultAlertsWithTime",
  "defaultAlertsWithoutTime",
  "timeZone",
  "shareWith",
  "myRights",
] as const;

// Properties Stalwart's Calendar/set accepts in create/update. Anything else
// (id, isDefault, myRights, client-side bookkeeping fields) makes the whole
// update fail with invalidProperties ("Field could not be set").
export const CALENDAR_SETTABLE_PROPERTIES = new Set([
  "name",
  "description",
  "color",
  "timeZone",
  "sortOrder",
  "isSubscribed",
  "isVisible",
  "includeInAvailability",
  "defaultAlertsWithTime",
  "defaultAlertsWithoutTime",
  "shareWith",
]);

/**
 * Whether a calendar method error means the account grants this user no
 * calendar access at all - the expected answer from a shared account the
 * fan-out probed on suspicion (see getCalendarCapableAccountIds). Stalwart
 * 1.0 answers `accountNotSupportedByMethod` for an account that only shared
 * a mail folder, where 0.16 says `forbidden`.
 */
export function isCalendarAccessDenial(type: string | undefined, message: string | undefined): boolean {
  return type === 'forbidden' || type === 'accountNotFound' || type === 'accountNotSupportedByMethod'
    || /not have access/i.test(message ?? '');
}

// Stalwart 1.0 fails a CalendarEvent/get that asks for `recurrenceOverrides`
// together with `utcStart` or `utcEnd` (invalidArguments, before any id is
// read), so no property list may hold both. Where a caller needs the
// overrides, fetchCalendarEventsById reads them with a get of their own.
export const CALENDAR_EVENT_PROPERTIES = [
  'id',
  '@type',
  'uid',
  'calendarIds',
  'title',
  'description',
  'descriptionContentType',
  'created',
  'updated',
  'sequence',
  'start',
  'duration',
  'timeZone',
  'showWithoutTime',
  'utcStart',
  'utcEnd',
  'status',
  'freeBusyStatus',
  'privacy',
  'color',
  'keywords',
  'categories',
  'locale',
  'replyTo',
  'organizerCalendarAddress',
  'participants',
  'mayInviteSelf',
  'mayInviteOthers',
  'hideAttendees',
  'recurrenceId',
  'recurrenceIdTimeZone',
  'recurrenceRule',
  'excludedRecurrenceRule',
  'useDefaultAlerts',
  'alerts',
  'locations',
  'virtualLocations',
  'links',
  'relatedTo',
  'isDraft',
  'isOrigin',
  'baseEventId',
] as const;

/** The second get of fetchCalendarEventsById: the overrides, by id. */
export const OVERRIDE_PROPERTIES = ['id', 'recurrenceOverrides'] as const;

// getCalendarEvents' callers (import de-duplication, clearing a calendar,
// iCal subscription refresh) match events by uid and calendar only; the task
// keys let isTaskLikeObject keep tasks out.
export const CALENDAR_EVENT_IDENTITY_PROPERTIES = [
  'id',
  '@type',
  'uid',
  'calendarIds',
  'due',
  'progress',
  'percentComplete',
] as const;

// Task-specific properties for CalendarEvent/get when fetching Task objects.
// No utcStart/utcEnd: the task UI works from `due`, and asking for them next
// to recurrenceOverrides fails the get on Stalwart 1.0.
export const CALENDAR_TASK_PROPERTIES = [
  'id',
  '@type',
  'uid',
  'calendarIds',
  'title',
  'description',
  'descriptionContentType',
  'created',
  'updated',
  'start',
  'due',
  'duration',
  'timeZone',
  'showWithoutTime',
  'progress',
  'priority',
  'privacy',
  'color',
  'keywords',
  'categories',
  'recurrenceRule',
  'recurrenceOverrides',
  'excludedRecurrenceRule',
  'useDefaultAlerts',
  'alerts',
  'relatedTo',
  'links',
  'percentComplete',  // Task-only per RFC 8984 §5.2.4 - used in detection heuristic
] as const;

const TASK_PROGRESS_NORMALIZATION = new Map<string, CalendarTask['progress']>([
  ['needs-action', 'needs-action'],
  ['needs_action', 'needs-action'],
  ['in-process', 'in-process'],
  ['in_process', 'in-process'],
  ['completed', 'completed'],
  ['cancelled', 'cancelled'],
  ['canceled', 'cancelled'],
]);

export function normalizeCalendarTask(raw: CalendarTask): CalendarTask {
  // Stalwart names the rule recurrenceRule (one object); the task list and
  // the calendar read recurrenceRules, as for events.
  const task = normalizeStalwartPropertyNames(raw as unknown as Partial<CalendarEvent>) as unknown as CalendarTask;
  const progress = task.progress as unknown;
  if (typeof progress !== 'string') return task;

  const normalizedProgress = TASK_PROGRESS_NORMALIZATION.get(progress.toLowerCase());
  return normalizedProgress === undefined
    ? task
    : { ...task, progress: normalizedProgress };
}

/**
 * IANA time zone of the user - their `timeZone` setting when set (#755),
 * otherwise the browser's - sent as the `timeZone` argument on
 * CalendarEvent/query and CalendarEvent/get. Stalwart interprets the
 * LocalDateTime `after`/`before` filter values and computes utcStart/utcEnd
 * for floating events in this zone, defaulting to UTC when absent - which
 * shifts range boundaries and floating-event times for any user not in UTC.
 * A zone the server's time zone database lacks is read as UTC by 0.16 and
 * refused by 1.0, which fails the whole call; JMAPClient.calendarTimeZone
 * decides what is actually sent. The name goes out as Intl spells it: 1.0
 * matches it exactly, so a setting typed "europe/berlin" would read as
 * unknown.
 */
export function getUserTimeZone(): string | undefined {
  try {
    const zone = getEffectiveTimeZone();
    return (zone && canonicalTimeZone(zone)) || undefined;
  } catch {
    return undefined;
  }
}

const BARE_DATE = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A task's `due` and `start` are LocalDateTimes (RFC 8984). Stalwart accepts a
 * bare date and echoes it over JMAP, but stores no DUE in the iCalendar, so
 * CalDAV clients lose the date. Completes a bare date to midnight.
 */
export function completeBareTaskDates<T extends Partial<CalendarTask>>(task: T): T {
  const result = { ...task };
  if (typeof result.due === 'string' && BARE_DATE.test(result.due)) result.due = `${result.due}T00:00:00`;
  if (typeof result.start === 'string' && BARE_DATE.test(result.start)) result.start = `${result.start}T00:00:00`;
  return result;
}

/**
 * An RRULE needs a DTSTART (RFC 5545), and Stalwart drops a task's
 * recurrenceRule without a `start`, silently. A recurring task the form
 * sends with a due only starts at that due.
 */
function anchorRecurringTaskStart<T extends Partial<CalendarTask>>(task: T): T {
  if (!task.recurrenceRules?.length || task.start || !task.due) return task;
  return { ...task, start: task.due };
}

/** A task as Stalwart keeps it: dates as LocalDateTimes, a series with a start. */
export function prepareTaskDates<T extends Partial<CalendarTask>>(task: T): T {
  const result = anchorRecurringTaskStart(completeBareTaskDates(task));

  // Timed tasks need an explicit zone for consistent due times across
  // CalDAV and ActiveSync clients (#1974).
  if (
    typeof task.due === 'string' &&
    !BARE_DATE.test(task.due) &&
    task.showWithoutTime === false &&
    task.timeZone === undefined
  ) {
    const timeZone = getUserTimeZone();
    if (timeZone) return { ...result, timeZone };
  }

  return result;
}

/**
 * Stalwart's calcard crate uses singular property names ("recurrenceRule")
 * instead of the RFC 8984 plural forms ("recurrenceRules").
 * JSCalendar 2.0 (jscalendarbis-15) defines recurrenceRule as a single object,
 * not an array. This function converts our internal array form to a single
 * object, cleans null values, and renames the properties.
 */
export function cleanRecurrenceRules(event: Record<string, unknown>): void {
  const keyMap: Record<string, string> = {
    recurrenceRules: 'recurrenceRule',
    excludedRecurrenceRules: 'excludedRecurrenceRule',
  };
  for (const [pluralKey, singularKey] of Object.entries(keyMap)) {
    const rules = event[pluralKey];
    if (rules === undefined) continue;
    delete event[pluralKey];
    if (!Array.isArray(rules)) {
      // null means "remove recurrence" - pass through with the correct key
      event[singularKey] = rules;
      continue;
    }
    if (rules.length === 0) {
      event[singularKey] = null;
      continue;
    }
    // JSCalendar 2.0: recurrenceRule is a single object, use first rule
    const rule = rules[0] as Record<string, unknown>;
    const cleaned: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rule)) {
      if (v !== null) cleaned[k] = v;
    }
    event[singularKey] = cleaned;
  }
}

export function getCalendarEventDebugSnapshot(event: Partial<CalendarEvent> | null | undefined): Record<string, unknown> | null {
  if (!event) {
    return null;
  }

  return {
    id: event.id,
    originalId: event.originalId,
    uid: event.uid,
    '@type': event['@type'],
    title: event.title,
    start: event.start,
    duration: event.duration,
    timeZone: event.timeZone,
    showWithoutTime: event.showWithoutTime,
    utcStart: event.utcStart,
    utcEnd: event.utcEnd,
    status: event.status,
    freeBusyStatus: event.freeBusyStatus,
    calendarIds: event.calendarIds,
    originalCalendarIds: event.originalCalendarIds,
    accountId: event.accountId,
    accountName: event.accountName,
    isShared: event.isShared,
    recurrenceId: event.recurrenceId,
    recurrenceRules: event.recurrenceRules,
    sequence: event.sequence,
    created: event.created,
    updated: event.updated,
  };
}

/** The busy periods of a Principal/getAvailability response. */
export function busyPeriodsOf(result: JmapResult | undefined): BusyPeriod[] {
  const list = (result?.list ?? []) as Array<{ utcStart: string; utcEnd: string; busyStatus?: BusyPeriod['busyStatus'] }>;
  return list.map((p) => ({ utcStart: p.utcStart, utcEnd: p.utcEnd, busyStatus: p.busyStatus ?? null }));
}

/**
 * Build a CalendarEvent/query filter restricting results to the given
 * calendars. Stalwart implements the singular `inCalendar` condition (one
 * calendar id per condition), not the draft's plural `inCalendars` array -
 * sending the plural form fails the whole query with `unsupportedFilter`.
 * Multiple calendars are expressed as an OR of singular conditions.
 */
export function buildInCalendarFilter(calendarIds: string[]): Record<string, unknown> {
  if (calendarIds.length === 1) {
    return { inCalendar: calendarIds[0] };
  }
  return {
    operator: 'OR',
    conditions: calendarIds.map((id) => ({ inCalendar: id })),
  };
}
