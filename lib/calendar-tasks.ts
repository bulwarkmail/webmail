import { addDays, differenceInCalendarDays, format, parseISO, startOfDay, endOfDay } from "date-fns";
import type { Calendar, CalendarTask } from "@/lib/jmap/types";
import { generateDates } from "@/lib/recurrence-expansion";
import {
  fromWallClock,
  getEffectiveTimeZone,
  resolveTimeZone,
  isValidTimeZone,
  parseLocalDateTime,
  toDisplayDate,
} from "@/lib/timezone";

export interface TaskDateRange {
  start: Date;
  end: Date;
}

/**
 * Tasks shown on the calendar grid (#1107): only tasks with a due date, and
 * only those in a calendar the sidebar currently shows, the same rule the
 * events follow. A task-only list is never among the selected calendars, so
 * its tasks follow the task list tick (hiddenTaskListIds) instead.
 */
export function filterTasksByCalendars(
  tasks: CalendarTask[],
  selectedCalendarIds: string[],
  calendars: Pick<Calendar, "id" | "isTasksOnly">[] = [],
  hiddenTaskListIds: string[] = [],
): CalendarTask[] {
  const visible = new Set(selectedCalendarIds);
  const hidden = new Set(hiddenTaskListIds);
  for (const cal of calendars) {
    if (!cal.isTasksOnly) continue;
    if (hidden.has(cal.id)) visible.delete(cal.id);
    else visible.add(cal.id);
  }
  return tasks.filter((task) => Object.keys(task.calendarIds ?? {}).some((id) => visible.has(id)));
}

/**
 * A task's due date as a display date in the effective user time zone.
 * Floating and untimed tasks retain their original wall-clock fields.
 * The returned Date is for rendering and local calendar arithmetic,
 * not for computing absolute timestamps.
 */
export function taskDueDisplayDate(
  task: Pick<CalendarTask, "due" | "timeZone" | "showWithoutTime">,
  displayZone = getEffectiveTimeZone(),
): Date | null {
  if (!task.due) return null;

  const due = parseISO(task.due);
  if (Number.isNaN(due.getTime())) return null;

  if (task.showWithoutTime || !task.due.includes("T")) return due;
  if (!isValidTimeZone(task.timeZone)) return due;

  const wall = parseLocalDateTime(task.due);
  return toDisplayDate(
    wall ? fromWallClock(wall, task.timeZone) : due,
    resolveTimeZone(displayZone),
  );
}

/** yyyy-MM-dd of the day a task is due, or null when it has no valid due date. */
export function taskDueDayKey(
  task: CalendarTask,
  displayZone = getEffectiveTimeZone(),
): string | null {
  const due = taskDueDisplayDate(task, displayZone);
  return due ? format(due, "yyyy-MM-dd") : null;
}

/**
 * Moves a LocalDateTime by the wall-clock distance between two others: whole
 * days plus minutes of the day. Milliseconds would turn 10:00 into 09:00 or
 * 11:00 when a DST switch lies between them.
 */
export function shiftLocal(value: Date, from: Date, to: Date): Date {
  const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();
  const total = minuteOfDay(value) + minuteOfDay(to) - minuteOfDay(from);
  const carry = Math.floor(total / 1440);
  const minutes = total - carry * 1440;
  const day = addDays(value, differenceInCalendarDays(to, from) + carry);
  return new Date(day.getFullYear(), day.getMonth(), day.getDate(), Math.floor(minutes / 60), minutes % 60, value.getSeconds());
}

/**
 * A move between two LocalDateTimes as the wall clock sees it: whole days
 * plus minutes of the day, so moving across a DST boundary preserves the
 * wall-clock time.
 */
export interface LocalShift { days: number; minutes: number }

const minuteOfDay = (d: Date) => d.getHours() * 60 + d.getMinutes();

export function localShift(from: string, to: string): LocalShift {
  const a = parseISO(from);
  const b = parseISO(to);
  return { days: differenceInCalendarDays(b, a), minutes: minuteOfDay(b) - minuteOfDay(a) };
}

export function applyLocalShift(value: string, shift: LocalShift): string {
  const d = parseISO(value);
  const total = minuteOfDay(d) + shift.minutes;
  const carry = Math.floor(total / 1440);
  const minutes = total - carry * 1440;
  // Noon: no DST switch moves it to another day.
  const day = addDays(new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12), shift.days + carry);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${format(day, "yyyy-MM-dd")}T${pad(Math.floor(minutes / 60))}:${pad(minutes % 60)}:${pad(d.getSeconds())}`;
}

type TaskOverride = Partial<CalendarTask> & { excluded?: boolean };

/**
 * recurrenceOverrides key of a task occurrence. JSCalendar keys overrides by
 * LocalDateTime, also for all-day tasks (T00:00:00), as the event expansion does.
 */
export function taskRecurrenceId(task: Pick<CalendarTask, "showWithoutTime">, date: Date): string {
  return format(date, task.showWithoutTime ? "yyyy-MM-dd'T'00:00:00" : "yyyy-MM-dd'T'HH:mm:ss");
}

/** Override for an occurrence; also finds entries written under the former date-only key. */
export function findTaskOverride(
  overrides: Record<string, unknown> | null | undefined,
  recurrenceId: string,
): TaskOverride | undefined {
  if (!overrides) return undefined;
  return (overrides[recurrenceId] ?? (recurrenceId.endsWith("T00:00:00") ? overrides[recurrenceId.slice(0, 10)] : undefined)) as TaskOverride | undefined;
}

/** Adds one virtual occurrence of a recurring task, on the day it is (possibly overridden to be) due. `date` is its due date. */
function addOccurrence(
  map: Map<string, CalendarTask[]>,
  task: CalendarTask,
  date: Date,
  recurrenceId: string,
  override: TaskOverride | undefined,
  displayZone: string,
): void {
  const key = format(date, "yyyy-MM-dd");
  const occTask: CalendarTask = {
    ...task,
    ...(override || {}),
    id: `${task.id}:${recurrenceId}`,
    // originalId stays the shared account's own id of the task (#1204).
    seriesId: task.id,
    recurrenceId,
    due: override?.due || (task.showWithoutTime ? key : format(date, "yyyy-MM-dd'T'HH:mm:ss")),
  };
  const dayKey = taskDueDayKey(occTask, displayZone) || key;
  const existing = map.get(dayKey);
  if (existing) existing.push(occTask);
  else map.set(dayKey, [occTask]);
}

/** The id of the task an expanded occurrence repeats, else the task's own id. */
export function taskSeriesId(task: CalendarTask): string {
  return task.seriesId ?? task.id;
}

/** recurrenceOverrides key of an occurrence, or of the series' first occurrence when it is not an expanded occurrence. */
export function occurrenceRecurrenceId(task: CalendarTask): string | null {
  if (task.recurrenceId) return task.recurrenceId;
  // The first occurrence is keyed by the series' start (RECURRENCE-ID = DTSTART).
  const anchor = task.start || task.due;
  if (!anchor) return null;
  const date = parseISO(anchor);
  return Number.isNaN(date.getTime()) ? null : taskRecurrenceId(task, date);
}

const OPEN_SEARCH_YEARS = 25;

/**
 * The first occurrence of a series that is neither done, cancelled nor left
 * out, as the calendar grid shows it; null when none is left or the task
 * does not repeat.
 */
export function nextOpenOccurrence(series: CalendarTask): CalendarTask | null {
  if (!series.recurrenceRules?.length || series.recurrenceId) return null;
  if (series.progress === "completed" || series.progress === "cancelled") return null;
  const anchor = parseISO(series.start || series.due || "");
  if (Number.isNaN(anchor.getTime())) return null;
  // The grid expands by due date; a series without one repeats by its start.
  const expandable = series.due ? series : { ...series, due: series.start };
  for (let year = 0; year < OPEN_SEARCH_YEARS; year++) {
    const start = addDays(anchor, year * 366);
    const occurrences = [...groupTasksByDueDay([expandable], { start, end: addDays(start, 365) }, "source").values()]
      .flat()
      .sort((a, b) => (a.recurrenceId ?? "").localeCompare(b.recurrenceId ?? ""));
    const open = occurrences.find((o) => o.progress !== "completed" && o.progress !== "cancelled");
    if (open) return series.due ? open : { ...open, due: null };
  }
  return null;
}

/**
 * A series as the task list shows it: the occurrence a tick completes, its
 * first open one, under the series' id, so selecting and deleting it still
 * mean the series. Other tasks, and series with nothing open, as they are.
 */
export function asListedTask(task: CalendarTask): CalendarTask {
  // The store replaces a task to change it, so one task object always lists
  // the same way. The list, its filter counts and the side panel ask for every
  // task on each change; a daily series would expand years of days each time.
  const cached = listedTasks.get(task);
  if (cached) return cached;
  const open = nextOpenOccurrence(task);
  const listed = open ? { ...open, id: task.id } : task;
  listedTasks.set(task, listed);
  return listed;
}

const listedTasks = new WeakMap<CalendarTask, CalendarTask>();

/**
 * Refreshes an open task editor's task from the current store tasks:
 * - Returns null when the task (or its specific grid occurrence) was deleted/excluded.
 * - For a task opened from the list (id === master.id), follows `asListedTask(master)`
 *   so completing a recurring task advances the open panel to the next open occurrence.
 * - For a specific calendar-grid occurrence (id !== master.id), applies the latest
 *   master + override fields to that occurrence.
 * - Returns the existing `editTask` reference unchanged when nothing changed.
 */
export function syncOpenEditTask(
  editTask: CalendarTask,
  tasks: CalendarTask[],
): CalendarTask | null {
  const master = tasks.find((t) => t.id === taskSeriesId(editTask));
  if (!master) return null;

  if (editTask.id === master.id) {
    return asListedTask(master);
  }

  if (editTask.recurrenceId) {
    if (!master.recurrenceRules?.length) return master;
    const override = findTaskOverride(master.recurrenceOverrides, editTask.recurrenceId);
    if (override?.excluded) return null;
    const next: CalendarTask = {
      ...master,
      ...(override || {}),
      id: editTask.id,
      seriesId: master.id,
      recurrenceId: editTask.recurrenceId,
      due: override?.due || editTask.due,
    };
    if (
      next.progress === editTask.progress &&
      next.due === editTask.due &&
      next.title === editTask.title &&
      next.description === editTask.description &&
      next.priority === editTask.priority &&
      next.updated === editTask.updated &&
      next.calendarIds === editTask.calendarIds &&
      next.recurrenceRules === editTask.recurrenceRules &&
      next.alerts === editTask.alerts &&
      next.recurrenceOverrides === editTask.recurrenceOverrides
    ) {
      return editTask;
    }
    return next;
  }

  return master;
}

/**
 * JMAP patch setting one override on the master: a patch path into an existing
 * recurrenceOverrides map, the whole map when there is none yet.
 */
export function overridePatch(
  master: CalendarTask,
  recurrenceId: string,
  entry: Record<string, unknown>,
): Partial<CalendarTask> {
  const cleanEntry = { ...entry };
  if (typeof cleanEntry.due === 'string' && !cleanEntry.due.includes('T')) {
    cleanEntry.due = `${cleanEntry.due}T00:00:00`;
  }

  const hasOverrides = Object.keys(master.recurrenceOverrides ?? {}).length > 0;
  const patch: Record<string, unknown> = hasOverrides
    ? { [`recurrenceOverrides/${recurrenceId}`]: cleanEntry }
    : { recurrenceOverrides: { [recurrenceId]: cleanEntry } };

  return patch as Partial<CalendarTask>;
}

/**
 * Tasks keyed by the day they are due. When a range is provided, recurring
 * tasks are expanded into virtual occurrences for each due date falling
 * inside that range.
 *
 * Within a day, tasks without a time come first, then by due time and title,
 * so the order does not depend on the order the server returned them in.
 */
export function groupTasksByDueDay(
  tasks: CalendarTask[] | undefined,
  range?: TaskDateRange,
  rangeZone: "display" | "source" = "display",
  displayZone = getEffectiveTimeZone(),
): Map<string, CalendarTask[]> {
  const map = new Map<string, CalendarTask[]>();
  if (!tasks?.length) return map;

  const rangeStart = range ? startOfDay(range.start) : null;
  const rangeEnd = range ? endOfDay(range.end) : null;

  for (const task of tasks) {
    if (!task.due) continue;
    const taskDue = parseISO(task.due);
    if (Number.isNaN(taskDue.getTime())) continue;

    if (rangeStart && rangeEnd && task.recurrenceRules?.length) {
      // Recurring task with date range: expand occurrences. RFC 5545 repeats
      // from DTSTART (`start`) and keys each occurrence by its start; it is due
      // at the same distance after it. Without a start, from due.
      const taskStart = task.start ? parseISO(task.start) : null;
      const anchor = taskStart && !Number.isNaN(taskStart.getTime()) ? taskStart : taskDue;
      const dueOf = (occurrenceStart: Date) => shiftLocal(occurrenceStart, anchor, taskDue);
      const startOf = (due: Date) => shiftLocal(due, taskDue, anchor);
      // A due time can fall on a different calendar day in the
      // display zone. Expand neighbouring source days before filtering.
      const zonedRange = rangeZone === "display"
        && !task.showWithoutTime
        && isValidTimeZone(task.timeZone);
      const startsFrom = startOf(zonedRange ? addDays(rangeStart, -2) : rangeStart);
      const startsUntil = startOf(zonedRange ? addDays(rangeEnd, 2) : rangeEnd);
      const occurrenceMap = zonedRange
        ? new Map<string, CalendarTask[]>()
        : map;
      const overrides = (task.recurrenceOverrides || {}) as Record<string, TaskOverride>;
      const seenDates = new Set<string>();
      const given = new Set<string>();
      for (const rule of task.recurrenceRules) {
        const starts = generateDates(anchor, rule, startsFrom, startsUntil, true);
        for (const occurrenceStart of starts) {
          seenDates.add(format(occurrenceStart, "yyyy-MM-dd"));
          const recurrenceId = taskRecurrenceId(task, occurrenceStart);
          if (given.has(recurrenceId)) continue;
          given.add(recurrenceId);
          const override = findTaskOverride(overrides, recurrenceId);
          if (override?.excluded) continue;

          addOccurrence(occurrenceMap, task, dueOf(occurrenceStart), recurrenceId, override, displayZone);
        }
      }

      // Add overrides that define dates not generated by rules (e.g. past completed occurrences or RDATE)
      for (const [overrideKey, override] of Object.entries(overrides)) {
        if (override.excluded) continue;
        const overrideStart = parseISO(overrideKey);
        if (isNaN(overrideStart.getTime())) continue;
        if ((!zonedRange || !override.due)
          && (overrideStart < startsFrom || overrideStart > startsUntil)) continue;

        const key = format(overrideStart, "yyyy-MM-dd");
        if (seenDates.has(key)) continue;
        seenDates.add(key);
        const recurrenceId = taskRecurrenceId(task, overrideStart);

        addOccurrence(occurrenceMap, task, dueOf(overrideStart), recurrenceId, override, displayZone);
      }

      if (zonedRange) {
        const firstDay = format(rangeStart, "yyyy-MM-dd");
        const lastDay = format(rangeEnd, "yyyy-MM-dd");

        for (const [day, occurrences] of occurrenceMap) {
          if (day < firstDay || day > lastDay) continue;
          const existing = map.get(day);
          if (existing) existing.push(...occurrences);
          else map.set(day, occurrences);
        }
      }
    } else {
      // Non-recurring task, or no range provided
      const key = taskDueDayKey(task, displayZone);
      if (!key) continue;
      const existing = map.get(key);
      if (existing) existing.push(task);
      else map.set(key, [task]);
    }
  }

  for (const dayTasks of map.values()) {
    dayTasks.sort((a, b) => {
      const aDue = taskDueDisplayDate(a, displayZone);
      const bDue = taskDueDisplayDate(b, displayZone);
      const aTimed = !a.showWithoutTime && aDue ? 1 : 0;
      const bTimed = !b.showWithoutTime && bDue ? 1 : 0;
      if (aTimed !== bTimed) return aTimed - bTimed;
      const byDue = (aDue?.getTime() ?? 0) - (bDue?.getTime() ?? 0);
      if (byDue !== 0) return byDue;
      return (a.title ?? "").localeCompare(b.title ?? "");
    });
  }

  return map;
}
