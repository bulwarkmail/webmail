import { endInstant } from '@/lib/calendar-zoned-time';
import { addDays, differenceInCalendarDays, isSameDay, parseISO, startOfDay, subMilliseconds } from "date-fns";
import { parseDurationSeconds } from "@/lib/calendar-duration";
import { eventEndInstant, eventStartInstant, formatLocalDateTime, shiftWallClock } from "@/lib/calendar-event-time";
import type { CalendarEvent } from "@/lib/jmap/types";
import { parseLocalDateTime, toDisplayDate } from "@/lib/timezone";

export interface CalendarWeekSegment {
  event: CalendarEvent;
  startIndex: number;
  span: number;
  row: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

/** Number of rows occupied above the tasks of each day (#1107, #1270). */
export function eventRowsByDay(segments: CalendarWeekSegment[], dayCount: number): number[] {
  return Array.from({ length: dayCount }, (_, day) =>
    segments.reduce((rows, segment) =>
      day >= segment.startIndex && day < segment.startIndex + segment.span
        ? Math.max(rows, segment.row + 1)
        : rows, 0));
}

export interface TimedEventLayout {
  event: CalendarEvent;
  column: number;
  totalColumns: number;
  startMinutes: number;
  endMinutes: number;
  continuesBefore: boolean;
  continuesAfter: boolean;
}

export function timedEventHorizontalStyle(column: number, totalColumns: number, dayColumnWidth: number) {
  const gap = dayColumnWidth >= 128 ? 12 : 0;
  const width = 100 / totalColumns;
  const offset = (column / totalColumns) * 100;
  return {
    insetInlineStart: gap && column ? `calc(${offset}% - ${(gap * column) / totalColumns}px)` : `${offset}%`,
    width: gap ? `calc(${width}% - ${gap / totalColumns}px)` : `${width}%`,
  };
}

/**
 * Start of an event as a *display date*: a Date whose local getters read as
 * the wall-clock in the user's effective time zone, which is what the grid
 * math (getHours(), startOfDay, ...) and every view render. Identical to the
 * real instant unless a time zone override is active (#755); convert back
 * with `fromDisplayDate` before turning grid positions into instants.
 */
export function getEventStartDate(
  event: Pick<CalendarEvent, 'start' | 'utcStart' | 'showWithoutTime'> & Partial<Pick<CalendarEvent, 'timeZone'>>,
): Date {
  // Ignore malformed UTC fields (#316) and leave floating times alone.
  const instant = eventStartInstant(event);
  return instant ? toDisplayDate(instant) : parseISO(event.start);
}

/**
 * Rows for a week's bars, first come first placed. `firstId`: an event that
 * takes the top row before the others (a just-created one, so a full day
 * can't hide it).
 */
export function packWeekSegments(rawSegments: CalendarWeekSegment[], firstId?: string | null): CalendarWeekSegment[] {
  rawSegments.sort((left, right) => {
    if (firstId && (left.event.id === firstId) !== (right.event.id === firstId)) return left.event.id === firstId ? -1 : 1;
    if (left.startIndex !== right.startIndex) return left.startIndex - right.startIndex;
    if (left.span !== right.span) return right.span - left.span;
    if (left.event.showWithoutTime !== right.event.showWithoutTime) {
      return left.event.showWithoutTime ? -1 : 1;
    }
    const timeDiff = getEventStartDate(left.event).getTime() - getEventStartDate(right.event).getTime();
    if (timeDiff !== 0) return timeDiff;
    return (left.event.title || "").localeCompare(right.event.title || "");
  });

  // The others come in order of their first day, so a row is free for one
  // when the row's last end lies before it. The pinned event is placed out
  // of that order: check its days separately, so the days before it on its
  // row stay usable (#1759).
  const rowEndIndices: number[] = [];
  const pinned: { row: number; start: number; end: number }[] = [];
  return rawSegments.map((segment) => {
    const start = segment.startIndex;
    const end = start + segment.span - 1;
    const isPinned = !!firstId && segment.event.id === firstId;
    let row = isPinned
      ? -1
      : rowEndIndices.findIndex((endIndex, index) => endIndex < start
        && !pinned.some((span) => span.row === index && span.start <= end && span.end >= start));
    if (row === -1) {
      row = rowEndIndices.length;
      rowEndIndices.push(isPinned ? -1 : end);
    } else {
      rowEndIndices[row] = end;
    }
    if (isPinned) pinned.push({ row, start, end });
    return { ...segment, row };
  });
}

/** End of an event as a display date - see `getEventStartDate`. */
export function getEventEndDate(event: CalendarEvent): Date {
  const instant = eventEndInstant(event);
  if (instant) return toDisplayDate(instant);
  if (!event.duration) return getEventStartDate(event);
  // Floating and all-day dates advance on the wall clock even when the
  // device's time zone crosses a DST boundary.
  const wall = event.start && parseLocalDateTime(event.start);
  if (wall) {
    const seconds = parseDurationSeconds(event.duration) ?? 0;
    return parseISO(formatLocalDateTime(shiftWallClock(wall, 0, seconds)));
  }
  return endInstant(getEventStartDate(event), event.duration);
}

export function getEventDisplayEndDate(event: CalendarEvent): Date {
  const end = getEventEndDate(event);
  const start = getEventStartDate(event);
  if (!event.showWithoutTime || end.getTime() <= start.getTime()) {
    return end;
  }
  return subMilliseconds(end, 1);
}

export function getEventDayBounds(event: CalendarEvent): { startDay: Date; endDay: Date } {
  const start = getEventStartDate(event);
  const end = getEventEndDate(event);
  return {
    startDay: startOfDay(start),
    // The end is exclusive: 23:00 to 00:00 is over before the next day.
    endDay: startOfDay(end > start ? subMilliseconds(end, 1) : end),
  };
}

function wallClockMinutes(date: Date): number {
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60 + date.getMilliseconds() / 60000;
}

export function getTimedEventBoundsForDay(
  event: CalendarEvent,
  day: Date,
): { startMinutes: number; endMinutes: number; continuesBefore: boolean; continuesAfter: boolean } | null {
  if (event.showWithoutTime) return null;

  const eventStart = getEventStartDate(event);
  const eventEnd = getEventEndDate(event);
  const dayStart = startOfDay(day);
  const nextDayStart = addDays(dayStart, 1);

  if (eventEnd <= dayStart || eventStart >= nextDayStart) {
    return null;
  }

  // Wall-clock minutes, not elapsed time since midnight: on a DST change day
  // the day has 23 or 25 hours, and elapsed time would shift every event
  // after the change by an hour.
  const startMinutes = eventStart > dayStart ? Math.floor(wallClockMinutes(eventStart)) : 0;
  const endMinutes = eventEnd < nextDayStart
    ? Math.max(startMinutes, Math.ceil(wallClockMinutes(eventEnd)))
    : 1440;

  return {
    startMinutes,
    endMinutes,
    continuesBefore: eventStart < dayStart,
    continuesAfter: eventEnd > nextDayStart,
  };
}

export function isTimedEventFullDayOnDate(event: CalendarEvent, day: Date): boolean {
  const bounds = getTimedEventBoundsForDay(event, day);
  return bounds?.startMinutes === 0 && bounds?.endMinutes === 1440;
}

export function normalizeAllDayDuration(duration: string | undefined): string | undefined {
  if (!duration) return undefined;
  const totalSeconds = parseDurationSeconds(duration) ?? 0;
  const totalDays = Math.max(1, Math.ceil(totalSeconds / 86400));
  return `P${totalDays}D`;
}

export function buildAllDayDuration(start: Date, inclusiveEnd: Date): string {
  const dayCount = Math.max(1, differenceInCalendarDays(startOfDay(inclusiveEnd), startOfDay(start)) + 1);
  return `P${dayCount}D`;
}

export function buildWeekSegmentsRaw(events: CalendarEvent[], weekDays: Date[]): CalendarWeekSegment[] {
  if (weekDays.length === 0) return [];

  const weekStart = startOfDay(weekDays[0]);
  const weekEnd = startOfDay(weekDays[weekDays.length - 1]);

  const rawSegments = events.flatMap((event) => {
    const { startDay, endDay } = getEventDayBounds(event);
    if (endDay < weekStart || startDay > weekEnd) {
      return [];
    }

    const segmentStart = startDay < weekStart ? weekStart : startDay;
    const segmentEnd = endDay > weekEnd ? weekEnd : endDay;
    const startIndex = differenceInCalendarDays(segmentStart, weekStart);
    const span = differenceInCalendarDays(segmentEnd, segmentStart) + 1;

    return [{
      event,
      startIndex,
      span,
      row: -1,
      continuesBefore: startDay < weekStart,
      continuesAfter: endDay > weekEnd,
    } satisfies CalendarWeekSegment];
  });

  return rawSegments;
}

export function buildWeekSegments(events: CalendarEvent[], weekDays: Date[], firstId?: string | null): CalendarWeekSegment[] {
  return packWeekSegments(buildWeekSegmentsRaw(events, weekDays), firstId);
}

/**
 * Segments for timed events that cover whole days (midnight to midnight)
 * within `weekDays`, which must be consecutive days. The days an event
 * covers in full always form one run, so each event is resolved from its
 * own bounds instead of being tested against every day - the freely
 * scrolling views hand in months of days at a time (#759).
 */
export function buildTimedFullDayWeekSegments(events: CalendarEvent[], weekDays: Date[]): CalendarWeekSegment[] {
  if (weekDays.length === 0) return [];

  const firstDay = startOfDay(weekDays[0]);
  const lastDay = startOfDay(weekDays[weekDays.length - 1]);

  const rawSegments = events.flatMap((event) => {
    if (event.showWithoutTime) return [];
    const eventStart = getEventStartDate(event);
    const eventEnd = getEventEndDate(event);
    const startDay = startOfDay(eventStart);
    // First day whose midnight is not before the event, last day whose next
    // midnight is not after it.
    const firstFull = eventStart.getTime() === startDay.getTime() ? startDay : addDays(startDay, 1);
    const lastFull = addDays(startOfDay(eventEnd), -1);
    if (lastFull < firstFull) return [];

    const segmentStart = firstFull < firstDay ? firstDay : firstFull;
    const segmentEnd = lastFull > lastDay ? lastDay : lastFull;
    if (segmentStart > segmentEnd) return [];

    return [{
      event,
      startIndex: differenceInCalendarDays(segmentStart, firstDay),
      span: differenceInCalendarDays(segmentEnd, segmentStart) + 1,
      row: -1,
      continuesBefore: firstFull < segmentStart,
      continuesAfter: lastFull > segmentEnd,
    } satisfies CalendarWeekSegment];
  });

  return packWeekSegments(rawSegments);
}

/**
 * The minutes the unsaved event being created covers on `day` in the week
 * and day views, or null when it isn't a timed event starting that day. An
 * end at or before the start is midnight.
 */
export function pendingTimedMinutes(
  preview: { start: Date; end: Date; allDay?: boolean } | null | undefined,
  day: Date,
): { startMinutes: number; endMinutes: number } | null {
  if (!preview || preview.allDay || !isSameDay(preview.start, day)) return null;
  const startMinutes = preview.start.getHours() * 60 + preview.start.getMinutes();
  let endMinutes = isSameDay(preview.end, day) ? preview.end.getHours() * 60 + preview.end.getMinutes() : 1440;
  if (endMinutes <= startMinutes) endMinutes = 1440;
  return { startMinutes, endMinutes: Math.max(startMinutes + 15, endMinutes) };
}

/** The id the unsaved event being created goes by in a day's layout. */
export const PENDING_LAYOUT_ID = "__pending-event__";

/**
 * A day's timed events in columns: each group of overlapping events shares
 * the day's width. `pending` is the new event being created (its minutes on
 * that day); it takes a column like a saved one, with the id
 * PENDING_LAYOUT_ID, so it doesn't cover the events it overlaps.
 */
export function layoutOverlappingEvents(
  events: CalendarEvent[],
  day: Date,
  pending?: { startMinutes: number; endMinutes: number } | null,
): TimedEventLayout[] {
  const layoutInputs = events.flatMap((event) => {
    const bounds = getTimedEventBoundsForDay(event, day);
    return bounds ? [{ event, ...bounds }] : [];
  });
  if (pending) {
    layoutInputs.push({
      event: { id: PENDING_LAYOUT_ID } as CalendarEvent,
      startMinutes: pending.startMinutes,
      endMinutes: Math.max(pending.startMinutes + 15, pending.endMinutes),
      continuesBefore: false,
      continuesAfter: false,
    });
  }

  const sorted = layoutInputs.sort((a, b) => {
    const diff = a.startMinutes - b.startMinutes;
    if (diff !== 0) return diff;
    return (b.endMinutes - b.startMinutes) - (a.endMinutes - a.startMinutes);
  });

  const result: TimedEventLayout[] = [];
  let columns: { event: CalendarEvent; end: number }[][] = [];
  let clusterStart = 0;
  let clusterMaxEnd = 0;

  const flushCluster = () => {
    const total = columns.length;
    for (let i = clusterStart; i < result.length; i++) {
      result[i].totalColumns = total;
    }
  };

  for (const event of sorted) {
    if (columns.length > 0 && event.startMinutes >= clusterMaxEnd) {
      flushCluster();
      clusterStart = result.length;
      columns = [];
      clusterMaxEnd = 0;
    }

    let placed = false;
    for (let col = 0; col < columns.length; col++) {
      if (columns[col].every(e => e.end <= event.startMinutes)) {
        columns[col].push({ event: event.event, end: event.endMinutes });
        result.push({ ...event, column: col, totalColumns: 0 });
        placed = true;
        break;
      }
    }
    if (!placed) {
      columns.push([{ event: event.event, end: event.endMinutes }]);
      result.push({ ...event, column: columns.length - 1, totalColumns: 0 });
    }
    clusterMaxEnd = Math.max(clusterMaxEnd, event.endMinutes);
  }

  flushCluster();
  return result;
}

export function formatSnapTime(minutes: number, timeFormat: "12h" | "24h"): string {
  const clamped = Math.max(0, Math.min(1440, minutes));
  const h = Math.floor(clamped / 60) % 24;
  const m = clamped % 60;
  if (timeFormat === "12h") {
    return `${h % 12 || 12}:${String(m).padStart(2, "0")} ${h < 12 ? "AM" : "PM"}`;
  }
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

export function getPrimaryCalendarId(event: Pick<CalendarEvent, 'calendarIds'>): string | undefined {
  return Object.keys(event.calendarIds || {})[0];
}

export function formatIsoInTimeZone(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(date);
  const map: Record<string, string> = {};
  for (const part of parts) {
    if (part.type !== "literal") map[part.type] = part.value;
  }
  const hour = map.hour === "24" ? "00" : map.hour;
  return `${map.year}-${map.month}-${map.day}T${hour}:${map.minute}:${map.second}`;
}
