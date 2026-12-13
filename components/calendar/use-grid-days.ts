"use client";

import { useMemo } from "react";
import { format } from "date-fns";
import { getEventDayBounds, isTimedEventFullDayOnDate } from "@/lib/calendar-utils";
import { groupTasksByDueDay } from "@/lib/calendar-tasks";
import type { CalendarEvent, Calendar, CalendarTask } from "@/lib/jmap/types";
import type { RevealTime } from "@/hooks/use-display-hours";
import type { MoveEventHandler } from "@/hooks/use-time-grid-interactions";
import type { ScrollWindowViewProps } from "@/lib/calendar-scroll-window";
import type { PendingEventPreview } from "./event-modal";

export interface TimeGridProps extends ScrollWindowViewProps {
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
  onCreateAtTime: (date: Date, endDate?: Date) => void;
  timeFormat?: "12h" | "24h";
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
  /** A time to bring into view, such as a just-saved event's start. */
  revealAt?: RevealTime | null;
}

export function useGridDays({ events, calendars, tasks }: TimeGridProps, days: Date[]) {
  const calendarMap = useMemo(() => {
    const map = new Map<string, Calendar>();
    calendars.forEach((c) => map.set(c.id, c));
    return map;
  }, [calendars]);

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
    events.forEach((ev) => {
      try {
        const { startDay, endDay } = getEventDayBounds(ev);
        const cursor = new Date(startDay);
        while (cursor <= endDay) {
          const key = format(cursor, "yyyy-MM-dd");
          if (ev.showWithoutTime || isTimedEventFullDayOnDate(ev, cursor)) bucket(key).allDay.push(ev);
          else bucket(key).timed.push(ev);
          cursor.setDate(cursor.getDate() + 1);
        }
      } catch { /* skip invalid dates */ }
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

  const tasksByDay = useMemo(() => groupTasksByDueDay(tasks, dayRange), [tasks, dayRange]);
  return { calendarMap, eventsByDay, tasksByDay };
}
