import { endInstant, shiftInstant } from '@/lib/calendar-zoned-time';
import { parseISO } from 'date-fns';
import {
  fromWallClock,
  getBrowserTimeZone,
  isValidTimeZone,
  parseLocalDateTime,
} from '@/lib/timezone-core';
import type {
  CalendarEvent,
  CalendarEventAlert,
  CalendarOffsetTrigger,
  CalendarAbsoluteTrigger,
  Calendar,
  CalendarTask,
} from '@/lib/jmap/types';
import { parseDurationParts, parseDurationSeconds } from '@/lib/calendar-duration';

interface PendingAlert {
  eventId: string;
  alertId: string;
  fireTimeMs: number;
  event: CalendarEvent;
  calendarName: string | null;
}

const STALE_THRESHOLD_MS = 10 * 60 * 1000; // 10 minutes

export function parseAlertOffset(offset: string): number | null {
  const negative = offset.startsWith('-');
  const seconds = parseDurationSeconds(negative ? offset.slice(1) : offset);
  return seconds === null ? null : seconds * (negative ? -1000 : 1000);
}

export function computeFireTime(
  event: CalendarEvent,
  trigger: CalendarOffsetTrigger | CalendarAbsoluteTrigger
): number | null {
  if (trigger['@type'] === 'AbsoluteTrigger') {
    const t = new Date(trigger.when).getTime();
    return Number.isNaN(t) ? null : t;
  }

  const negative = trigger.offset.startsWith('-');
  const parts = parseDurationParts(negative ? trigger.offset.slice(1) : trigger.offset);
  if (!parts) return null;

  const start = event.utcStart ? new Date(event.utcStart) : parseISO(event.start);
  let baseTime = start.getTime();
  if (trigger.relativeTo === 'end') {
    baseTime = event.utcEnd
      ? new Date(event.utcEnd).getTime()
      : endInstant(start, event.duration, event.timeZone).getTime();
  }

  if (Number.isNaN(baseTime)) return null;
  // Days are calendar days in the event's zone, as for its end (#2126).
  const sign = negative ? -1 : 1;
  return shiftInstant(new Date(baseTime), sign * parts.days, sign * parts.seconds, event.timeZone).getTime();
}

/**
 * The alerts an event fires: the calendar's default alerts while the event
 * uses them, its own otherwise - never both. Stalwart 1.0 also fills the
 * defaults into the `alerts` of such an event, under the default alerts'
 * ids; reading one or the other keeps each alert firing once.
 */
export function getEffectiveAlerts(
  event: CalendarEvent,
  calendars: Calendar[]
): Record<string, CalendarEventAlert> | null {
  if (!event.useDefaultAlerts) {
    return event.alerts;
  }
  // Stalwart copies the calendar's defaults into the event when it is
  // created and later default changes don't reach it. Its copy is what the
  // server (email alerts) and other clients fire, so follow it when present.
  if (event.alerts && Object.keys(event.alerts).length > 0) {
    return event.alerts;
  }

  if (!event.calendarIds) return null;
  const calendarId = Object.keys(event.calendarIds)[0];
  if (!calendarId) return null;

  const calendar = calendars.find(c => c.id === calendarId);
  if (!calendar) return null;

  if (event.showWithoutTime) {
    return calendar.defaultAlertsWithoutTime;
  }
  return calendar.defaultAlertsWithTime;
}

/** The calendar's default alerts for a timed or an all-day event. */
export function getCalendarDefaultAlerts(
  calendar: Calendar | null | undefined,
  allDay: boolean
): Record<string, CalendarEventAlert> | null {
  if (!calendar) return null;
  const alerts = allDay ? calendar.defaultAlertsWithoutTime : calendar.defaultAlertsWithTime;
  return alerts && Object.keys(alerts).length > 0 ? alerts : null;
}

export type AlertUnit = 'at_time' | 'minutes' | 'hours' | 'days' | 'weeks';
export type AlertAction = CalendarEventAlert['action'];

/** One editable reminder: an amount and unit before the start, and how it fires. */
export interface AlertRow {
  id: string;
  value: number;
  unit: AlertUnit;
  action: AlertAction;
  /** The alert the row was read from: a row left as it was keeps that alert, under its id. */
  source?: { alertId: string; value: number; unit: AlertUnit; action: AlertAction };
}

let alertRowSeq = 0;
export function newAlertRow(value: number, unit: AlertUnit, action: AlertAction = 'display'): AlertRow {
  alertRowSeq += 1;
  return { id: `r${alertRowSeq}`, value, unit, action };
}

export function alertRowToOffset(row: Pick<AlertRow, 'value' | 'unit'>): string | null {
  if (row.unit === 'at_time') return 'PT0S';
  const v = Math.max(0, Math.floor(row.value));
  if (!Number.isFinite(v) || v <= 0) return null;
  switch (row.unit) {
    case 'minutes': return `-PT${v}M`;
    case 'hours': return `-PT${v}H`;
    case 'days': return `-P${v}D`;
    case 'weeks': return `-P${v}W`;
  }
}

/**
 * Reads an offset at or before the start as an amount and unit. Offsets after
 * the start and compound ones (-P1DT2H) return null: the rows can't show them.
 */
export function offsetToAlertUnit(offset: string): { value: number; unit: AlertUnit } | null {
  if (/^-?PT?0[SMHDW]$/.test(offset)) return { value: 0, unit: 'at_time' };
  if (!offset.startsWith('-')) return null;
  let m = offset.match(/^-P(\d+)W$/);
  if (m) return { value: parseInt(m[1], 10), unit: 'weeks' };
  m = offset.match(/^-P(\d+)D$/);
  if (m) return { value: parseInt(m[1], 10), unit: 'days' };
  m = offset.match(/^-PT(\d+)H$/);
  if (m) return { value: parseInt(m[1], 10), unit: 'hours' };
  m = offset.match(/^-PT(\d+)M$/);
  if (m) {
    const mins = parseInt(m[1], 10);
    if (mins > 0 && mins % 1440 === 0) return { value: mins / 1440, unit: 'days' };
    if (mins > 0 && mins % 60 === 0) return { value: mins / 60, unit: 'hours' };
    return { value: mins, unit: 'minutes' };
  }
  return null;
}

/**
 * Describes an alert as a row, or null when the row editor can't represent it
 * (absolute triggers, offsets relative to the end or after the start).
 */
export function describeAlert(alert: CalendarEventAlert): Omit<AlertRow, 'id' | 'source'> | null {
  if (alert.trigger['@type'] !== 'OffsetTrigger') return null;
  // Stalwart leaves relativeTo out when it is the default, `start`.
  if (alert.trigger.relativeTo === 'end') return null;
  if (alert.action !== 'display' && alert.action !== 'email') return null;
  const unit = offsetToAlertUnit(alert.trigger.offset);
  if (!unit) return null;
  return { ...unit, action: alert.action };
}

/**
 * Splits an alert map into editable rows and the alerts they can't show
 * (describeAlert), which a save keeps as they are.
 */
export function alertsToRows(alerts: Record<string, CalendarEventAlert> | null | undefined): {
  rows: AlertRow[];
  preserved: Record<string, CalendarEventAlert>;
} {
  const rows: AlertRow[] = [];
  const preserved: Record<string, CalendarEventAlert> = {};
  for (const [id, alert] of Object.entries(alerts ?? {})) {
    const row = describeAlert(alert);
    if (row) rows.push({ ...newAlertRow(row.value, row.unit, row.action), source: { alertId: id, ...row } });
    else preserved[id] = alert;
  }
  return { rows, preserved };
}

/**
 * Builds the alert map to save from the rows plus the preserved alerts.
 * New alerts get the ids `${prefix}1`, `${prefix}2`, ..., skipping the ids in
 * `taken` and those of the preserved alerts.
 */
export function rowsToAlerts(
  rows: AlertRow[],
  preserved: Record<string, CalendarEventAlert> = {},
  { prefix = 'alert', taken = [] }: { prefix?: string; taken?: Iterable<string> } = {}
): Record<string, CalendarEventAlert> {
  const built: Record<string, CalendarEventAlert> = { ...preserved };
  const used = new Set(taken);
  let idx = 0;
  for (const row of rows) {
    const offset = alertRowToOffset(row);
    if (offset === null) continue;
    let key = `${prefix}${++idx}`;
    while (key in built || used.has(key)) key = `${prefix}${++idx}`;
    built[key] = {
      '@type': 'Alert',
      trigger: { '@type': 'OffsetTrigger', offset, relativeTo: 'start' },
      action: row.action,
      acknowledged: null,
      relatedTo: null,
    };
  }
  return built;
}

export function buildAlertKey(eventId: string, alertId: string, fireTimeMs: number): string {
  return `${eventId}:${alertId}:${fireTimeMs}`;
}

/**
 * `alerts` under new ids (alert1, alert2, ...), none of them in `taken`.
 *
 * For an event or task that turns its calendar's default alerts off: while
 * `useDefaultAlerts` is on, Stalwart 1.0 shows the defaults in `alerts`
 * under the default alerts' ids, and on save it drops every alert whose id
 * is one of those. Alerts the user keeps have to be saved under ids of their
 * own, or they vanish with the defaults.
 */
export function withOwnAlertIds(
  alerts: CalendarEventAlert[],
  taken: Iterable<string>,
): Record<string, CalendarEventAlert> {
  const used = new Set(taken);
  const result: Record<string, CalendarEventAlert> = {};
  let n = 0;
  for (const alert of alerts) {
    let id: string;
    do id = `alert${++n}`; while (used.has(id));
    result[id] = alert;
  }
  return result;
}

export function getPendingAlerts(
  events: CalendarEvent[],
  calendars: Calendar[],
  acknowledgedKeys: Set<string>,
  now: number
): PendingAlert[] {
  const pending: PendingAlert[] = [];

  for (const event of events) {
    if (event.status === 'cancelled') continue;

    const alerts = getEffectiveAlerts(event, calendars);
    if (!alerts) continue;

    const calendar = calendars.find(c => c.id === Object.keys(event.calendarIds)[0]) ?? null;

    for (const [alertId, alert] of Object.entries(alerts)) {
      if (alert.action !== 'display') continue;
      if (alert.acknowledged) continue;

      const fireTimeMs = computeFireTime(event, alert.trigger);
      if (fireTimeMs === null) continue;
      if (fireTimeMs > now) continue;
      if (fireTimeMs <= now - STALE_THRESHOLD_MS) continue;

      const key = buildAlertKey(event.id, alertId, fireTimeMs);
      if (acknowledgedKeys.has(key)) continue;

      pending.push({
        eventId: event.id,
        alertId,
        fireTimeMs,
        event,
        calendarName: calendar?.name ?? null,
      });
    }
  }

  return pending;
}

/**
 * When the next display alert of these events and tasks fires, after `now`;
 * null when none is still to come. Lets the reminder check wake up at that
 * moment instead of on its next periodic tick (#1349).
 */
export function getNextAlertFireTime(
  events: CalendarEvent[],
  tasks: CalendarTask[],
  calendars: Calendar[],
  now: number,
  floatingZone: string = getBrowserTimeZone()
): number | null {
  const fireTimes: number[] = [];
  for (const event of events) {
    if (event.status === 'cancelled') continue;
    const alerts = getEffectiveAlerts(event, calendars);
    if (!alerts) continue;
    for (const alert of Object.values(alerts)) {
      if (alert.action !== 'display' || alert.acknowledged) continue;
      const fireTimeMs = computeFireTime(event, alert.trigger);
      if (fireTimeMs !== null && fireTimeMs > now) fireTimes.push(fireTimeMs);
    }
  }
  for (const task of tasks) {
    if (!task.alerts || task.progress === 'completed' || task.progress === 'cancelled') continue;
    for (const alert of Object.values(task.alerts)) {
      if (alert.action !== 'display' || alert.acknowledged) continue;
      const fireTimeMs = computeTaskFireTime(task, alert.trigger, floatingZone);
      if (fireTimeMs !== null && fireTimeMs > now) fireTimes.push(fireTimeMs);
    }
  }
  return fireTimes.length > 0 ? fireTimes.reduce((a, b) => Math.min(a, b)) : null;
}

interface PendingTaskAlert {
  taskId: string;
  alertId: string;
  fireTimeMs: number;
  task: CalendarTask;
  calendarName: string | null;
}

/**
 * Resolve a task date to an absolute instant.
 * Floating dates use the supplied user time zone.
 * Explicit UTC and offset timestamps retain their meaning.
 */
export function taskDateInstant(
  value: string | null | undefined,
  timeZone: string | null | undefined,
  floatingZone: string = getBrowserTimeZone(),
): number | null {
  if (!value) return null;

  if (/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) {
    const ms = Date.parse(value);
    return Number.isNaN(ms) ? null : ms;
  }

  const wall = parseLocalDateTime(value);
  if (!wall) return null;

  // A zone the browser doesn't know (a Windows name, say) reads as floating,
  // as the task's due date shows.
  const zone = isValidTimeZone(timeZone) ? timeZone : isValidTimeZone(floatingZone) ? floatingZone : 'UTC';
  const ms = fromWallClock(wall, zone).getTime();

  return Number.isNaN(ms) ? null : ms;
}

export function computeTaskFireTime(
  task: CalendarTask,
  trigger: CalendarOffsetTrigger | CalendarAbsoluteTrigger,
  floatingZone: string = getBrowserTimeZone(),
): number | null {
  if (trigger['@type'] === 'AbsoluteTrigger') {
    const t = new Date(trigger.when).getTime();
    return Number.isNaN(t) ? null : t;
  }

  const negative = trigger.offset.startsWith('-');
  const parts = parseDurationParts(negative ? trigger.offset.slice(1) : trigger.offset);
  if (!parts) return null;

  // RFC 8984 §4.5.2: relativeTo defaults to "start", which for a Task is its
  // start; "end" is its due. A task without a start counts from its due (#1328).
  const base = trigger.relativeTo !== 'end' && task.start ? task.start : task.due;
  if (!base) return null;
  const baseTime = taskDateInstant(base, task.timeZone, floatingZone);
  if (baseTime === null) return null;
  // Days are calendar days in the task's zone, as for an event.
  const sign = negative ? -1 : 1;
  const zone = isValidTimeZone(task.timeZone) ? task.timeZone : floatingZone;
  return shiftInstant(new Date(baseTime), sign * parts.days, sign * parts.seconds, zone).getTime();
}

export function getPendingTaskAlerts(
  tasks: CalendarTask[],
  calendars: Calendar[],
  acknowledgedKeys: Set<string>,
  now: number,
  floatingZone: string = getBrowserTimeZone()
): PendingTaskAlert[] {
  const pending: PendingTaskAlert[] = [];

  for (const task of tasks) {
    if (!task.alerts) continue;
    if (task.progress === 'completed' || task.progress === 'cancelled') continue;

    const calendar = calendars.find(c => c.id === Object.keys(task.calendarIds)[0]) ?? null;

    for (const [alertId, alert] of Object.entries(task.alerts)) {
      if (alert.action !== 'display') continue;
      if (alert.acknowledged) continue;

      const fireTimeMs = computeTaskFireTime(task, alert.trigger, floatingZone);
      if (fireTimeMs === null) continue;
      if (fireTimeMs > now) continue;
      if (fireTimeMs <= now - STALE_THRESHOLD_MS) continue;

      const key = buildAlertKey(task.id, alertId, fireTimeMs);
      if (acknowledgedKeys.has(key)) continue;

      pending.push({
        taskId: task.id,
        alertId,
        fireTimeMs,
        task,
        calendarName: calendar?.name ?? null,
      });
    }
  }

  return pending;
}
