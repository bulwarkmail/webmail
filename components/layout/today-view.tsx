"use client";

import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { addDays, endOfMonth, isSameDay, startOfDay, startOfMonth } from "date-fns";
import { MiniCalendar } from "@/components/calendar/mini-calendar";
import { usePanelEventMenu } from "@/components/layout/panel-event-menu";
import { PanelTaskRows } from "@/components/layout/panel-task-rows";
import { Button } from "@/components/ui/button";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { usePanelAccounts, usePanelEventColor, usePanelEvents } from "@/hooks/use-panel-events";
import { groupEventsByDay } from "@/lib/calendar-event-days";
import { dayKey } from "@/lib/calendar-scroll-window";
import { formatSnapTime, getTimedEventBoundsForDay, isTimedEventFullDayOnDate } from "@/lib/calendar-utils";
import type { CalendarEvent } from "@/lib/jmap/types";
import { openPanelEvent } from "@/lib/open-from-panel";
import { displayNow } from "@/lib/timezone";
import { useSettingsStore } from "@/stores/settings-store";

/** The day picked in the month and the ones after it that the list goes on to. */
const DAYS_AHEAD = 6;
const DAY_CHECK_MS = 60_000;

/** The side panel's Today view: a small month, the events of the day picked in it and the next days, and the open tasks. */
export function TodayView({ showTasks }: { showTasks: boolean }) {
  const t = useTranslations("calendar");
  const { dateTime } = useDisplayDateFormatter();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const [today, setToday] = useState(() => startOfDay(displayNow()));
  const [day, setDay] = useState(today);
  const [month, setMonth] = useState(today);

  // A window left open overnight moves on to the new day, unless another one was picked.
  useEffect(() => {
    const timer = window.setInterval(() => {
      const now = startOfDay(displayNow());
      if (isSameDay(now, today)) return;
      setToday(now);
      if (isSameDay(day, today)) {
        setDay(now);
        setMonth(now);
      }
    }, DAY_CHECK_MS);
    return () => window.clearInterval(timer);
  }, [today, day]);

  const accounts = usePanelAccounts();
  // The month's grid shows days of the months around it. While the picked day is on it, one
  // load has both; after paging on, the list's days are loaded by themselves.
  const gridStart = addDays(startOfMonth(month), -7);
  const gridEnd = addDays(endOfMonth(month), 14);
  const lastDay = addDays(day, DAYS_AHEAD);
  const onGrid = gridStart <= day && lastDay <= gridEnd;
  const grid = usePanelEvents(accounts, gridStart, gridEnd);
  const own = usePanelEvents(accounts, onGrid ? null : day, lastDay);
  const list = onGrid ? grid : own;
  const colorOf = usePanelEventColor();
  const eventMenu = usePanelEventMenu();
  const days = useMemo(() => {
    const groups = groupEventsByDay(list.events, { start: day, end: addDays(day, DAYS_AHEAD) });
    // The picked day is there with nothing on it as well.
    return groups[0]?.dateKey === dayKey(day) ? groups : [{ date: day, dateKey: dayKey(day), events: [] }, ...groups];
  }, [list.events, day]);

  const dayName = (date: Date) => {
    if (isSameDay(date, today)) return t("events.today_header");
    if (isSameDay(date, addDays(today, 1))) return t("events.tomorrow_header");
    return dateTime(date, { weekday: "long", month: "long", day: "numeric" });
  };
  const timeOf = (event: CalendarEvent, date: Date) => {
    if (event.showWithoutTime || isTimedEventFullDayOnDate(event, date)) return t("events.all_day");
    const bounds = getTimedEventBoundsForDay(event, date);
    return bounds ? formatSnapTime(bounds.startMinutes, timeFormat) : "";
  };

  return (
    <div data-today-view="" className="min-h-0 flex-1 overflow-y-auto pb-3">
      <div data-today-month="" className="px-4 pb-3">
        <MiniCalendar
          selectedDate={day}
          displayMonth={month}
          onSelectDate={(date) => { setDay(startOfDay(date)); setMonth(date); }}
          onChangeMonth={setMonth}
          events={grid.events}
        />
      </div>
      <section data-today-events="" aria-label={t("management.kind_events")} className="border-t border-border px-2 pt-2">
        {list.failed && (
          <p role="alert" className="flex items-center gap-2 px-2 py-1 text-xs text-muted-foreground">
            <span className="min-w-0 flex-1">{t("status.events_load_failed")}</span>
            <Button variant="ghost" size="sm" onClick={() => { void list.reload(); }}>{t("status.retry")}</Button>
          </p>
        )}
        {days.map((group) => (
          <div key={group.dateKey} data-today-day={group.dateKey}>
            {/* The panel is called Today already. */}
            <h3 className={isSameDay(group.date, today) ? "sr-only" : "px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground"}>{dayName(group.date)}</h3>
            {group.events.length === 0 && <p className="px-2 py-1 text-sm text-muted-foreground">{t("events.no_events")}</p>}
            {group.events.map((event) => (
              <button
                key={event.id}
                type="button"
                data-today-event=""
                {...eventMenu.event(event)}
                onClick={() => openPanelEvent(event)}
                title={event.title}
                className="flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-start text-sm hover:bg-muted"
              >
                <span data-today-event-color="" aria-hidden="true" className="h-2 w-2 shrink-0 rounded-full" style={{ backgroundColor: colorOf(event) }} />
                <span data-today-event-time="" className="w-16 shrink-0 truncate text-xs tabular-nums text-muted-foreground">{timeOf(event, group.date)}</span>
                <span className="min-w-0 flex-1 truncate">{event.title || t("tasks.no_title")}</span>
              </button>
            ))}
          </div>
        ))}
      </section>
      {eventMenu.menu}
      {showTasks && (
        <section data-today-tasks="" aria-label={t("tasks.label")} className="mt-3 border-t border-border px-2 pt-2">
          <h3 className="px-2 pt-2 pb-1 text-xs font-medium text-muted-foreground">{t("tasks.label")}</h3>
          <PanelTaskRows />
        </section>
      )}
    </div>
  );
}
