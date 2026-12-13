"use client";

import { useMemo } from "react";
import { addDays, format, isSameDay, startOfWeek } from "date-fns";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { getEventDayBounds, getPrimaryCalendarId } from "@/lib/calendar-utils";
import { isDisplayToday } from "@/lib/timezone";
import { cn } from "@/lib/utils";
import type { Calendar, CalendarEvent } from "@/lib/jmap/types";
import { getEventColor } from "@/lib/calendar-event-color";
import { useCvdColor } from "@/hooks/use-cvd-color";

/** At most this many dots under a day; more events add none. */
export const WEEK_STRIP_DOTS = 3;

export interface WeekStripDot {
  color: string;
  /** Not answered, declined or cancelled: drawn as a ring. */
  hollow: boolean;
}

/**
 * The dots under each day of the week starting `weekStart`: one per event
 * on that day in the order given, at most WEEK_STRIP_DOTS. Pure, for testing.
 */
export function weekStripDots(
  weekStart: Date,
  events: CalendarEvent[],
  dotOf: (event: CalendarEvent) => WeekStripDot,
): Map<string, WeekStripDot[]> {
  const days = new Map<string, WeekStripDot[]>();
  for (let i = 0; i < 7; i++) days.set(format(addDays(weekStart, i), "yyyy-MM-dd"), []);
  const weekEnd = addDays(weekStart, 7);
  for (const event of events) {
    let bounds: { startDay: Date; endDay: Date };
    try {
      bounds = getEventDayBounds(event);
    } catch {
      continue;
    }
    if (bounds.endDay < weekStart || bounds.startDay >= weekEnd) continue;
    const cursor = new Date(Math.max(bounds.startDay.getTime(), weekStart.getTime()));
    while (cursor <= bounds.endDay && cursor < weekEnd) {
      const dots = days.get(format(cursor, "yyyy-MM-dd"));
      if (dots && dots.length < WEEK_STRIP_DOTS) dots.push(dotOf(event));
      cursor.setDate(cursor.getDate() + 1);
    }
  }
  return days;
}

interface PhoneWeekStripProps {
  /** The day the list shows at its top; its week is the one drawn. */
  day: Date;
  weekStartsOn: 0 | 1 | 2 | 3 | 4 | 5 | 6;
  events: CalendarEvent[];
  calendars: Map<string, Calendar>;
  /** Whether an event is drawn hollow (not answered, declined, cancelled). */
  isHollow: (event: CalendarEvent, calendar: Calendar | undefined) => boolean;
  onPickDay: (day: Date) => void;
}

/**
 * The week above the phone's list: weekday, date and a dot per event, today
 * filled in, the day at the top of the list marked. A tap scrolls the list
 * there; a swipe pages the week (the calendar's swipe).
 */
export function PhoneWeekStrip({ day, weekStartsOn, events, calendars, isHollow, onPickDay }: PhoneWeekStripProps) {
  const intl = useDisplayDateFormatter();
  const paint = useCvdColor();
  const weekStart = useMemo(() => startOfWeek(day, { weekStartsOn }), [day, weekStartsOn]);
  const dots = useMemo(() => weekStripDots(weekStart, events, (event) => {
    const id = getPrimaryCalendarId(event);
    const calendar = id ? calendars.get(id) : undefined;
    return { color: paint(getEventColor(event, calendar)), hollow: isHollow(event, calendar) };
  }), [weekStart, events, calendars, paint, isHollow]);

  return (
    <div className="grid grid-cols-7 border-b border-border px-1 pb-1.5" data-testid="phone-week-strip">
      {Array.from({ length: 7 }, (_, i) => {
        const date = addDays(weekStart, i);
        const key = format(date, "yyyy-MM-dd");
        const today = isDisplayToday(date);
        const current = isSameDay(date, day);
        return (
          <button
            key={key}
            type="button"
            onClick={() => onPickDay(date)}
            aria-label={intl.dateTime(date, { weekday: "long", month: "long", day: "numeric" })}
            aria-current={current ? "date" : undefined}
            data-strip-day={key}
            className="flex min-h-16 flex-col items-center justify-center gap-1 rounded-md touch-manipulation focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            <span className={cn("text-xs first-letter:uppercase", today ? "text-primary" : "text-muted-foreground")}>
              {intl.dateTime(date, { weekday: "short" })}
            </span>
            <span
              className={cn(
                "flex h-9 w-9 items-center justify-center rounded-full text-base tabular-nums",
                today ? "bg-primary font-semibold text-primary-foreground" : current ? "bg-muted font-semibold text-foreground" : "text-foreground",
              )}
            >
              {intl.dateTime(date, { day: "numeric" })}
            </span>
            <span className="flex h-1.5 items-center gap-0.5" aria-hidden="true">
              {dots.get(key)?.map((dot, n) => (
                <span
                  key={n}
                  className="h-1.5 w-1.5 rounded-full"
                  style={dot.hollow ? { boxShadow: `inset 0 0 0 1.5px ${dot.color}` } : { backgroundColor: dot.color }}
                  data-strip-dot={dot.hollow ? "hollow" : "filled"}
                />
              ))}
            </span>
          </button>
        );
      })}
    </div>
  );
}
