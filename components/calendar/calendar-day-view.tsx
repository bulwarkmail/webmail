"use client";

import { useMemo, useEffect, useRef, useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { format, eachDayOfInterval, differenceInCalendarDays } from "date-fns";
import { cn } from "@/lib/utils";
import { EventCard } from "./event-card";
import { CalendarTaskChip } from "./task-chip";
import { AllHoursToggle } from "./display-hours-controls";
import { getPrimaryCalendarId } from "@/lib/calendar-utils";
import { isDisplayToday } from "@/lib/timezone";
import { useDisplayHours } from "@/hooks/use-display-hours";
import { useTimeGridFocus } from "@/hooks/use-time-grid-focus";
import { dayKey } from "@/lib/calendar-scroll-window";
import { PluginDayLabel } from "./plugin-day-label";
import { TimeGridBody } from "@/components/calendar/time-grid-body";
import { useTimeGridWidth, useTimeGridScroll } from "@/components/calendar/use-time-grid-scroll";
import { type TimeGridProps, useGridDays } from "@/components/calendar/use-grid-days";

const MIN_HOUR_HEIGHT = 64;
const FALLBACK_COL_WIDTH = 600;

export function CalendarDayView(props: TimeGridProps) {
  const {
    selectedDate,
    focus,
    calendars,
    rangeStart,
    rangeEnd,
    onSelectEvent,
    onHoverEvent,
    onHoverLeave,
    onContextMenuEvent,
    onContextMenuEmpty,
    onReplyEvent,
    timeFormat = "24h",
    isMobile,
    onToggleTaskComplete,
    onSelectTask,
    currentUserEmails,
    selectedEventId,
    revealAt,
    onCreateAtTime,
  } = props;
  const t = useTranslations("calendar");
  // Grid days / event dates are display dates (local fields = wall-clock in
  // the user's zone); the app-wide formatter would shift them again (#755).
  const intlFormatter = useDisplayDateFormatter();
  // One scroll container for both axes (#759): the strip scrolls sideways,
  // the hours scroll down, and the sticky header block and hour gutter stay
  // put. (A nested vertical scroller would capture the gutter's stickiness.)
  const rootRef = useRef<HTMLDivElement>(null);
  // The sticky date header (and all-day row): the hour rows fill what is left.
  const headerRef = useRef<HTMLDivElement>(null);
  const gutterWidth = isMobile ? 40 : 64;

  // One full-width column per loaded day (#759): the strip pages sideways
  // through the days and widens at either end.
  const days = useMemo(
    () => eachDayOfInterval({ start: rangeStart, end: rangeEnd }),
    [rangeStart, rangeEnd],
  );
  const colCount = days.length;

  const measureColWidth = useCallback((root: HTMLElement | null) => {
    if (!root || root.clientWidth <= gutterWidth) return FALLBACK_COL_WIDTH;
    return root.clientWidth - gutterWidth;
  }, [gutterWidth]);
  const { colWidth, keeper } = useTimeGridWidth(
    rootRef, FALLBACK_COL_WIDTH, gutterWidth, measureColWidth,
  );
  const stripWidth = gutterWidth + colCount * colWidth;
  const columnsStyle = { gridTemplateColumns: `repeat(${colCount}, ${colWidth}px)` };
  const { calendarMap, eventsByDay, tasksByDay } = useGridDays(props, days);
  const {
    hours, hourHeight, canToggle: canToggleHours, configured: configuredHours, showAllHours, toggleAllHours, revealMinutes,
  } = useDisplayHours({ scrollRef: rootRef, headerRef, minHourHeight: MIN_HOUR_HEIGHT, revealAt, isHidden: keeper.isHidden });

  const focusIndex = Math.max(0, Math.min(colCount - 1, differenceInCalendarDays(focus.date, rangeStart)));
  // The day in view: its all-day events and tasks size the row under the
  // dates, so a busy neighbour doesn't leave an empty block above the hours.
  const [visibleKey, setVisibleKey] = useState(() => dayKey(focus.date));
  useEffect(() => { setVisibleKey(dayKey(focus.date)); }, [focus.date, focus.nonce]);
  const { handleStripScroll, startSentinelRef, endSentinelRef } = useTimeGridScroll({
    ...props, rootRef, days, colWidth, keeper, focusIndex, onVisibleKey: setVisibleKey,
  });

  // Tab stays in the day in view: the loaded days on either side are out of
  // the tab order, or Tab walked into them and scrolled the strip.
  const isInView = useCallback((key: string) => key === visibleKey, [visibleKey]);

  const hasAllDayRow = useMemo(
    () => days.some((day) => {
      const key = format(day, "yyyy-MM-dd");
      return (eventsByDay.get(key)?.allDay.length ?? 0) > 0 || (tasksByDay.get(key)?.length ?? 0) > 0;
    }),
    [days, eventsByDay, tasksByDay],
  );

  const { slotProps } = useTimeGridFocus({
    rootRef,
    headerRef,
    gutterWidth,
    days,
    hours,
    selectedDate,
    onCreate: onCreateAtTime,
    isInView,
  });

  // Above every in-column overlay (events z-10, handles z-20, drag z-30) so
  // columns scrolled past the start do not show through the gutter.
  const gutterClass = cn("flex-shrink-0 sticky start-0 z-40 bg-background", isMobile ? "w-10" : "w-16");

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 min-w-0 flex-col flex-1 overflow-auto [overflow-anchor:none] max-md:pb-20"
      onScroll={handleStripScroll}
      role="grid"
      aria-label={intlFormatter.dateTime(selectedDate, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
    >
      <div className="relative flex flex-col" style={{ width: stripWidth, minWidth: stripWidth }}>
        <div ref={startSentinelRef} data-testid="day-start-sentinel" className="absolute inset-y-0 start-0 w-px pointer-events-none" />
        <div ref={endSentinelRef} data-testid="day-end-sentinel" className="absolute inset-y-0 end-0 w-px pointer-events-none" />

        {/* The grid (SR-14): a header row with the day as column header, an
            all-day row and an hours row, each with one cell per day, so the
            events are read under their date. */}
        <div ref={headerRef} className="sticky top-0 z-50 border-b border-border bg-background">
          <div className="flex" role="row">
            <div role="gridcell" className={cn(gutterClass, "flex items-end justify-center pb-1")}>
              {canToggleHours && (
                <AllHoursToggle
                  showAllHours={showAllHours}
                  configured={configuredHours}
                  timeFormat={timeFormat}
                  onToggle={toggleAllHours}
                />
              )}
            </div>
            <div className="grid" style={columnsStyle}>
              {days.map((day) => {
                const key = format(day, "yyyy-MM-dd");
                const today = isDisplayToday(day);
                return (
                  <div
                    key={key}
                    data-day={key}
                    className={cn(
                      "min-w-0 border-e border-border last:border-e-0",
                      // Other days take no height of their own: they fill the
                      // row the day in view sets, clipped while swiping past.
                      key !== visibleKey && "h-0 min-h-full overflow-hidden",
                    )}
                  >
                    <div
                      className={cn("flex flex-col items-start gap-0.5 px-3 pt-2 pb-1.5", isMobile && "px-2")}
                      role="columnheader"
                      aria-label={intlFormatter.dateTime(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" })}
                    >
                      <div className={cn(
                        "w-10 text-center text-[0.6875rem] font-medium first-letter:uppercase",
                        today ? "text-primary" : "text-muted-foreground",
                      )}>
                        {intlFormatter.dateTime(day, { weekday: "short" })}
                      </div>
                      <div
                        aria-current={today ? "date" : undefined}
                        className={cn(
                          "inline-flex items-center justify-center w-10 h-10 rounded-full text-xl",
                          today ? "bg-primary text-primary-foreground font-semibold" : "text-foreground",
                        )}
                      >
                        {format(day, "d")}
                      </div>
                      <PluginDayLabel surface="calendar-day-header" date={key} className="w-full" />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>

          {hasAllDayRow && (
            <div className="flex" role="row">
              <div role="gridcell" className={gutterClass} />
              <div className="grid" style={columnsStyle}>
                {days.map((day) => {
                  const key = format(day, "yyyy-MM-dd");
                  const allDayEvents = eventsByDay.get(key)?.allDay ?? [];
                  const dayTasks = tasksByDay.get(key) ?? [];
                  return (
                    <div
                      key={key}
                      role="gridcell"
                      data-all-day={key}
                      className={cn(
                        "min-w-0 border-e border-border last:border-e-0",
                        key !== visibleKey && "h-0 min-h-full overflow-hidden",
                      )}
                    >
                      {(allDayEvents.length > 0 || dayTasks.length > 0) && (
                        <div
                          className="px-4 py-2 border-t border-border"
                          onContextMenu={onContextMenuEmpty ? (e) => {
                            if ((e.target as HTMLElement).closest("[data-calendar-event],button")) return;
                            onContextMenuEmpty(e, day, undefined, true);
                          } : undefined}
                        >
                          {allDayEvents.length > 0 && (
                            <>
                              <div className="text-[0.625rem] text-muted-foreground mb-1">{t("events.all_day")}</div>
                              <div className="space-y-1">
                                {allDayEvents.map((ev) => {
                                  const calId = getPrimaryCalendarId(ev);
                                  return (
                                    <EventCard
                                      key={ev.id}
                                      event={ev}
                                      isSelected={ev.id === selectedEventId}
                                      calendar={calId ? calendarMap.get(calId) : undefined}
                                      variant="chip"
                                      onClick={(rect) => onSelectEvent(ev, rect)}
                                      onMouseEnter={(rect) => onHoverEvent?.(ev, rect)}
                                      onMouseLeave={onHoverLeave}
                                      onContextMenu={onContextMenuEvent}
                                      onReply={onReplyEvent}
                                      currentUserEmails={currentUserEmails}
                                      tabbable={key === visibleKey}
                                    />
                                  );
                                })}
                              </div>
                            </>
                          )}
                          {dayTasks.length > 0 && (
                            <>
                              <div className={cn("text-[0.625rem] text-muted-foreground mb-1", allDayEvents.length > 0 && "mt-2")}>{t("tasks.label")}</div>
                              <div className="space-y-0.5">
                                {/* The same chip as the month and week grids. */}
                                {dayTasks.map((task) => (
                                  <div key={task.id} className={isMobile ? undefined : "h-6"}>
                                    <CalendarTaskChip
                                      task={task}
                                      calendar={calendars.find((c) => task.calendarIds[c.id])}
                                      onToggleComplete={onToggleTaskComplete}
                                      onSelect={onSelectTask}
                                      touch={isMobile}
                                      tabbable={key === visibleKey}
                                    />
                                  </div>
                                ))}
                              </div>
                            </>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
        </div>

        <TimeGridBody
          view="day" days={days} columnsStyle={columnsStyle} gutterClass={gutterClass}
          hours={hours} hourHeight={hourHeight} revealMinutes={revealMinutes}
          eventsByDay={eventsByDay} calendarMap={calendarMap}
          slotProps={slotProps} isInView={isInView} grid={props}
        />
      </div>
    </div>
  );
}
