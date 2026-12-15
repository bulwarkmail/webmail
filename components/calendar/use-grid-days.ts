"use client";

import { useMemo } from "react";
import { forEachEventDay } from "@/lib/calendar-event-days";
import { isTimedEventFullDayOnDate } from "@/lib/calendar-utils";
import { groupTasksByDueDay } from "@/lib/calendar-tasks";
import { useSettingsStore } from "@/stores/settings-store";
import type { CalendarEvent, Calendar, CalendarTask } from "@/lib/jmap/types";
import type { RevealTime } from "@/hooks/use-display-hours";
import type { MoveEventHandler } from "@/hooks/use-time-grid-interactions";
import type { ScrollWindowViewProps } from "@/lib/calendar-scroll-window";
import type { PendingEventPreview } from "./event-modal";

export interface CalendarGridProps extends ScrollWindowViewProps {
  selectedDate: Date;
  events: CalendarEvent[];
  calendars: Calendar[];
  onSelectEvent: (event: CalendarEvent, anchorRect: DOMRect) => void;
  onHoverEvent?: (event: CalendarEvent, anchorRect: DOMRect) => void;
  onHoverLeave?: () => void;
  onContextMenuEvent?: (e: React.MouseEvent, event: CalendarEvent) => void;
  onContextMenuEmpty?: (e: React.MouseEvent, date: Date, hour?: number, allDayArea?: boolean) => void;
  /** The "?" / "Reply" marker of an unanswered invitation (pim-9). */
  onReplyEvent?: (anchor: HTMLElement, event: CalendarEvent) => void;
  isMobile?: boolean;
  pendingPreview?: PendingEventPreview | null;
  tasks?: CalendarTask[];
  onToggleTaskComplete?: (task: CalendarTask) => void;
  onSelectTask?: (task: CalendarTask) => void;
  /**
   * The user's calendar addresses, to mark events they declined (#1110).
   * Moving an event they organize also asks its attendees again.
   */
  currentUserEmails?: string[];
  /** Whether the user may change an event: only those can be dragged or resized. */
  canEditEvent?: (event: CalendarEvent) => boolean;
  /** The event whose card or editor is open: drawn with the selection ring. */
  selectedEventId?: string | null;
  /**
   * Save a drag or resize. The page asks which occurrences a change to a
   * series covers; without it the change goes straight to the store.
   */
  onMoveEvent?: MoveEventHandler;
}

export interface TimeGridProps extends CalendarGridProps {
  onCreateAtTime: (date: Date, endDate?: Date) => void;
  timeFormat?: "12h" | "24h";
  /** A time to bring into view, such as a just-saved event's start. */
  revealAt?: RevealTime | null;
}

export function useCalendarMap(calendars: Calendar[]) {
  return useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);
}

export function useGridDays({ events, calendars, tasks }: TimeGridProps, days: Date[]) {
  const calendarMap = useCalendarMap(calendars);

  const eventsByDay = useMemo(() => {
    const map = new Map<string, { timed: CalendarEvent[]; allDay: CalendarEvent[] }>();
    const bucket = (key: string) => {
      let entry = map.get(key);
      if (!entry) {
        entry = { timed: [], allDay: [] };
        map.set(key, entry);
      }
      return entry;
    };
    forEachEventDay(events, (event, day, key) => {
      if (event.showWithoutTime || isTimedEventFullDayOnDate(event, day)) bucket(key).allDay.push(event);
      else bucket(key).timed.push(event);
    });
    return map;
  }, [events]);

  const dayRange = useMemo(() => {
    if (!days.length) return undefined;
    return {
      start: days[0],
      end: days[days.length - 1],
    };
  }, [days]);

  const taskTimeZone = useSettingsStore((s) => s.timeZone);
  const tasksByDay = useMemo(
    () => groupTasksByDueDay(tasks, dayRange, "display", taskTimeZone),
    [tasks, dayRange, taskTimeZone],
  );
  return { calendarMap, eventsByDay, tasksByDay };
}
