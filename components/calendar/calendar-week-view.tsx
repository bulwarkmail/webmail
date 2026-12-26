"use client";

import { useMemo, useRef, useState, useCallback, useEffect, useLayoutEffect } from "react";
import { useTranslations } from "next-intl";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { format, isSameDay, eachDayOfInterval, startOfWeek } from "date-fns";
import { cn } from "@/lib/cn";
import { useSettingsStore } from "@/stores/settings-store";
import { EventCard } from "./event-card";
import { CalendarTaskChip } from "./task-chip";
import { AllHoursToggle } from "./display-hours-controls";
import { getPrimaryCalendarId } from "@/lib/calendar-utils";
import { useWeekDays, useAllDayLayout } from "./use-week-layout";
import { isDisplayToday } from "@/lib/timezone";
import { useDisplayHours } from "@/hooks/use-display-hours";
import { useTimeGridFocus } from "@/hooks/use-time-grid-focus";
import { isInMonthRange, useMonthRangeSelect } from "@/hooks/use-month-range-select";
import { dayKey } from "@/lib/calendar-scroll-window";
import { PluginDayLabel } from "./plugin-day-label";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { ChevronDown, ChevronUp } from "@/components/icons";
import { indexOfDayOnOrAfter } from "@/lib/calendar-display-range";
import { TimeGrid } from "@/components/calendar/time-grid-body";
import { useTimeGridWidth, useTimeGridScroll } from "@/components/calendar/use-time-grid-scroll";
import { setScrollStart } from "@/hooks/use-scroll-window";
import { type TimeGridProps, useGridDays } from "@/components/calendar/use-grid-days";

interface CalendarWeekViewProps extends TimeGridProps {
  onSelectDate: (date: Date) => void;
  /** Open a day in the day view (clicking its date in the header). */
  onOpenDay?: (date: Date) => void;
  /** A click on a day in the all-day row: a new all-day event there. */
  onCreateAllDay?: (date: Date) => void;
  /** The first and last selected days, both inclusive. */
  onCreateRange?: (start: Date, end: Date) => void;
  firstDayOfWeek?: number;
}

const MIN_WEEK_HOUR_HEIGHT = 60;
const MOBILE_COL_WIDTH = 120;
/**
 * A pane narrower than this shows three days a page, unless the user asked
 * for the whole week: seven columns there turned overlapping events into
 * 30px slivers (pim-p3-13). A 1280px window with the sidebar open leaves
 * about 970px, which still fits the whole week.
 */
const COMPACT_WEEK_BELOW = 900;
const COMPACT_WEEK_DAYS = 3;
const MIN_COL_WIDTH = 80;

function useWeekGrid(props: CalendarWeekViewProps) {
  const {
    selectedDate, focus, events, rangeStart, rangeEnd, firstDayOfWeek = 1, isMobile, revealAt,
    onCreateAtTime, onCreateAllDay, onCreateRange, onContextMenuEmpty,
  } = props;
  const t = useTranslations("calendar");
  const tCal = useTranslations("ux_p3_pim_cal");
  const paint = useCvdColor();
  // Grid days / event dates are display dates (local fields = wall-clock in
  // the user's zone); the app-wide formatter would shift them again (#755).
  const intlFormatter = useDisplayDateFormatter();
  const rootRef = useRef<HTMLDivElement>(null);
  // The sticky date header (and all-day row): the hour rows fill what is left.
  const headerRef = useRef<HTMLDivElement>(null);
  const weekStart = (firstDayOfWeek === 0 ? 0 : firstDayOfWeek === 6 ? 6 : 1) as 0 | 1 | 6;
  const gutterWidth = isMobile ? 40 : 56;

  // One column per loaded day (#759). A week's columns fill the viewport on
  // desktop; the strip scrolls sideways and widens at either end. Days the
  // user does not work on can be left out (#1164).
  const allDays = useMemo(
    () => eachDayOfInterval({ start: rangeStart, end: rangeEnd }),
    [rangeStart, rangeEnd],
  );
  const { days, shownIndexByDay, columnsPerWeek } = useWeekDays(allDays);
  const colCount = days.length;
  const allDaysWhenNarrow = useSettingsStore((s) => s.calendarNarrowWeekAllDays);
  const measureColWidth = useCallback((root: HTMLElement | null) => {
    if (isMobile || !root) return MOBILE_COL_WIDTH;
    const perPage = !allDaysWhenNarrow && root.clientWidth < COMPACT_WEEK_BELOW && columnsPerWeek > COMPACT_WEEK_DAYS ? COMPACT_WEEK_DAYS : columnsPerWeek;
    // Not rounded down: the pixels left over showed a sliver of next Monday at the edge.
    return Math.max(MIN_COL_WIDTH, (root.clientWidth - gutterWidth) / perPage);
  }, [isMobile, gutterWidth, columnsPerWeek, allDaysWhenNarrow]);
  // First day in view, reported by the scroll handler below (#1293)
  const [visibleDayKey, setVisibleDayKey] = useState<string | null>(null);
  const { colWidth, keeper, viewportWidth } = useTimeGridWidth(
    rootRef, MOBILE_COL_WIDTH, gutterWidth, measureColWidth,
  );
  // A narrow pane (not a phone, which has its own strip): three days a page.
  const narrowPane = !isMobile && viewportWidth > 0 && viewportWidth + gutterWidth < COMPACT_WEEK_BELOW;
  const canCompact = narrowPane && columnsPerWeek > COMPACT_WEEK_DAYS;
  const compact = canCompact && !allDaysWhenNarrow;
  const columnsPerPage = compact ? COMPACT_WEEK_DAYS : columnsPerWeek;
  const stripWidth = gutterWidth + colCount * colWidth;
  // Every column on screen (free scrolling off, or a week that fits): there is
  // nothing to scroll sideways. The fractional column width still rounded the
  // strip a pixel past the pane, which put up a horizontal scrollbar on
  // Windows and took its height from the hours.
  const fitsPane = !isMobile && viewportWidth > 0 && colCount <= columnsPerPage
    && stripWidth <= viewportWidth + gutterWidth + 1;
  const columnsStyle = { gridTemplateColumns: `repeat(${colCount}, ${colWidth}px)` };
  const { calendarMap, eventsByDay, tasksByDay } = useGridDays(props, days);
  const {
    hours, hourHeight, canToggle: canToggleHours, configured: configuredHours, showAllHours, toggleAllHours, revealMinutes,
  } = useDisplayHours({ scrollRef: rootRef, headerRef, minHourHeight: MIN_WEEK_HOUR_HEIGHT, revealAt, isHidden: keeper.isHidden });

  const focusIndex = useMemo(() => {
    const target = isMobile || compact ? focus.date : startOfWeek(focus.date, { weekStartsOn: weekStart });
    return indexOfDayOnOrAfter(days, target);
  }, [days, isMobile, compact, focus.date, weekStart]);
  const { handleStripScroll, startSentinelRef, endSentinelRef } = useTimeGridScroll({
    ...props, rootRef, days, colWidth, keeper, focusIndex, onVisibleKey: setVisibleDayKey,
  });

  const { allDaySegments, dayEventRows } = useAllDayLayout(events, allDays, days, shownIndexByDay);

  // The strip holds weeks to months of days (#759), but the all-day area is
  // sized from the columns in view: a crowded day in another week must not
  // add empty rows or an expand toggle here (#1293). The first visible day is
  // tracked by date, so columns prepended while loading do not shift it.
  const visibleStartIndex = useMemo(() => {
    const tracked = visibleDayKey ? days.findIndex((d) => dayKey(d) === visibleDayKey) : -1;
    if (tracked >= 0) return tracked;
    return focusIndex;
  }, [visibleDayKey, days, focusIndex]);
  const visibleColumns = isMobile ? Math.max(1, Math.ceil(viewportWidth / colWidth)) : columnsPerPage;

  // Three days a page start at the day in focus. Once the whole week fits
  // again (the editor beside it closed, the window widened), it starts at the
  // week's first day again, not at whatever day was first in the pages.
  const wasCompact = useRef(compact);
  useLayoutEffect(() => {
    const ended = wasCompact.current && !compact;
    wasCompact.current = compact;
    const root = rootRef.current;
    const first = days[visibleStartIndex];
    if (!ended || !root || !first || isMobile) return;
    const index = indexOfDayOnOrAfter(days, startOfWeek(first, { weekStartsOn: weekStart }));
    setScrollStart(root, "horizontal", index * colWidth);
    setVisibleDayKey(days[index] ? dayKey(days[index]) : null);
  }, [compact, days, visibleStartIndex, weekStart, colWidth, isMobile]);
  // The title names the days on screen: three while compact.
  const { onVisibleSpanChange } = props;
  useEffect(() => {
    onVisibleSpanChange?.(compact ? columnsPerPage : null);
  }, [compact, columnsPerPage, onVisibleSpanChange]);

  // Max combined rows (events + tasks) across the visible days
  const maxContentRows = useMemo(() => {
    let max = 0;
    const end = Math.min(days.length, visibleStartIndex + visibleColumns);
    for (let i = visibleStartIndex; i < end; i++) {
      const key = format(days[i], "yyyy-MM-dd");
      const taskCount = tasksByDay.get(key)?.length ?? 0;
      const total = dayEventRows[i] + taskCount;
      if (total > max) max = total;
    }
    return max;
  }, [days, dayEventRows, tasksByDay, visibleStartIndex, visibleColumns]);

  // With a calendar to create in, the row stays for a click or a drag across days (#2038).
  const hasAllDay = maxContentRows > 0 || !!onCreateAllDay || !!onCreateRange;
  const allDaySelection = useMonthRangeSelect({
    scrollRef: rootRef,
    enabled: !!onCreateRange,
    onCreateRange: (start, end) => onCreateRange?.(start, end),
    onContextMenuDay: onContextMenuEmpty ? (e, day) => onContextMenuEmpty(e, day, undefined, true) : undefined,
  });
  const [focusedAllDayKey, setFocusedAllDayKey] = useState<string | null>(null);

  const DEFAULT_ALL_DAY_MAX_ROWS = 3;
  const [isAllDayExpanded, setIsAllDayExpanded] = useState(false);
  const isExpandable = maxContentRows > DEFAULT_ALL_DAY_MAX_ROWS;
  const visibleRows = isAllDayExpanded ? maxContentRows : Math.min(DEFAULT_ALL_DAY_MAX_ROWS, maxContentRows);
  const allDayHeight = Math.max(28, visibleRows * 24 + 4);
  // The days in view. Tab stays in them: events of the weeks loaded on
  // either side are out of the tab order, or Tab walked into them and
  // scrolled the grid off its week.
  const inViewKeys = useMemo(
    () => new Set(days.slice(visibleStartIndex, visibleStartIndex + visibleColumns).map(dayKey)),
    [days, visibleStartIndex, visibleColumns],
  );
  const isInView = useCallback((key: string) => inViewKeys.has(key), [inViewKeys]);
  const spanInView = (startIndex: number, span: number) =>
    startIndex < visibleStartIndex + visibleColumns && startIndex + span > visibleStartIndex;

  const { slotProps, tabStopDayKey } = useTimeGridFocus({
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
  const gutterClass = cn("flex-shrink-0 sticky start-0 z-40 bg-background", isMobile ? "w-10" : "w-14");
  return {
    label: t("views.week"),
    props, rootRef, headerRef, handleStripScroll, stripWidth, startSentinelRef, endSentinelRef,
    days, colWidth, columnsStyle, gutterClass, hours, hourHeight, revealMinutes, eventsByDay, calendarMap,
    slotProps, isInView, fitsPane, hasAllDay, allDaysWhenNarrow, columnsPerWeek, canCompact,
    compact, tCal, canToggleHours, showAllHours, configuredHours, toggleAllHours, intlFormatter,
    tabStopDayKey, tasksByDay, dayEventRows, maxContentRows, DEFAULT_ALL_DAY_MAX_ROWS,
    isAllDayExpanded, inViewKeys, t, allDayHeight, isExpandable, setIsAllDayExpanded, paint,
    allDaySegments, spanInView, allDaySelection, focusedAllDayKey, setFocusedAllDayKey,
  };
}

type WeekGridLayout = ReturnType<typeof useWeekGrid>;

export function CalendarWeekView(props: CalendarWeekViewProps) {
  const layout = useWeekGrid(props);
  return (
    <TimeGrid view="week" label={layout.label} grid={props} layout={layout}>
      <WeekDates layout={layout} />
      {layout.hasAllDay && <WeekAllDayRow layout={layout} />}
    </TimeGrid>
  );
}

function WeekDates({ layout }: { layout: WeekGridLayout }) {
  const { formatDayNumber } = useCalendarLocale();
  const {
    days, allDaysWhenNarrow, columnsPerWeek, canCompact, compact, gutterClass, tCal,
    canToggleHours, showAllHours, configuredHours, toggleAllHours, columnsStyle, intlFormatter,
    tabStopDayKey,
  } = layout;
  const {
    selectedDate, onSelectDate, onOpenDay, timeFormat = "24h", isMobile,
  } = layout.props;
  return (
    <div className="flex border-b border-border" role="row">
      <div role="gridcell" className={cn(gutterClass, "flex flex-col items-center justify-end gap-1 pb-1")}>
        {canCompact ? (
          <button
            type="button"
            data-week-days-toggle
            onClick={() => useSettingsStore.getState().updateSetting("calendarNarrowWeekAllDays", !allDaysWhenNarrow)}
            aria-pressed={!compact}
            aria-label={tCal("week_all_days")}
            title={tCal("week_all_days")}
            className={cn("rounded-xs px-1 text-3xs font-medium hover:bg-muted hover:text-foreground", compact ? "text-muted-foreground" : "bg-muted text-foreground")}
          >
            {tCal("week_days_short", { count: columnsPerWeek })}
          </button>
        ) : null}
        {canToggleHours && (
          <AllHoursToggle
            showAllHours={showAllHours}
            configured={configuredHours}
            timeFormat={timeFormat}
            onToggle={toggleAllHours}
          />
        )}
      </div>
      <div className="border-s border-border grid" style={columnsStyle}>
        {days.map((day) => {
          const todayCol = isDisplayToday(day);
          const selected = isSameDay(day, selectedDate);
          const fullLabel = intlFormatter.dateTime(day, { weekday: "long", month: "long", day: "numeric", year: "numeric" });
          return (
            <div
              key={day.toISOString()}
              role="columnheader"
              aria-label={fullLabel}
              data-day={dayKey(day)}
              className="flex flex-col items-center gap-0.5 pt-2 pb-1.5 border-e border-border last:border-e-0"
            >
              <div className={cn(
                "text-2xs font-medium first-letter:uppercase",
                todayCol ? "text-primary" : "text-muted-foreground",
              )}>
                {intlFormatter.dateTime(day, { weekday: "short" })}
              </div>
              {/* The date opens that day in the day view. */}
              <button
                type="button"
                onClick={() => (onOpenDay ?? onSelectDate)(day)}
                // One date in the tab order, not every loaded day's.
                tabIndex={dayKey(day) === tabStopDayKey ? 0 : -1}
                aria-label={fullLabel}
                aria-current={todayCol ? "date" : undefined}
                className={cn(
                  "inline-flex items-center justify-center rounded-full transition-colors touch-manipulation",
                  isMobile ? "w-8 h-8 text-base" : "w-10 h-10 text-xl",
                  todayCol
                    ? "bg-primary text-primary-foreground font-semibold hover:bg-primary/90"
                    : selected
                      ? "bg-accent text-accent-foreground font-medium"
                      : "text-foreground hover:bg-muted",
                )}
              >
                {formatDayNumber(day)}
              </button>
              <PluginDayLabel surface="calendar-day-header" date={dayKey(day)} className="w-full px-1 text-center" />
            </div>
          );
        })}
      </div>
    </div>
  );
}

function WeekAllDayRow({ layout }: { layout: WeekGridLayout }) {
  const {
    days, tasksByDay, dayEventRows, maxContentRows, DEFAULT_ALL_DAY_MAX_ROWS, isAllDayExpanded,
    inViewKeys, t, gutterClass, columnsStyle, allDayHeight, isExpandable, setIsAllDayExpanded,
    paint, allDaySegments, calendarMap, spanInView, allDaySelection, focusedAllDayKey, setFocusedAllDayKey,
    tabStopDayKey, isInView, rootRef, intlFormatter,
  } = layout;
  const {
    calendars, onSelectEvent, onHoverEvent, onHoverLeave, onContextMenuEvent, onContextMenuEmpty,
    onReplyEvent, onCreateAllDay, onCreateRange, pendingPreview, onToggleTaskComplete, onSelectTask,
    currentUserEmails, selectedEventId,
  } = layout.props;
  const allDayHighlight = allDaySelection.selection ?? (pendingPreview?.allDay ? pendingPreview : null);
  const allDayTabStop = focusedAllDayKey && isInView(focusedAllDayKey) ? focusedAllDayKey : tabStopDayKey;
  const slotDateLabel = (day: Date) => intlFormatter.dateTime(day, { weekday: "long", month: "long", day: "numeric" });
  // Enter creates the picked days, or the one in focus; Shift+arrows widen the pick (#2038).
  const handleAllDayKeyDown = (e: React.KeyboardEvent<HTMLElement>, day: Date, index: number) => {
    if (e.target !== e.currentTarget || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape" && allDaySelection.clearKeyboard()) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (e.key === "Enter" && !e.shiftKey) {
      e.preventDefault();
      if (!allDaySelection.commitKeyboard()) onCreateAllDay?.(day);
    }
    if (e.key !== "ArrowLeft" && e.key !== "ArrowRight") return;
    e.preventDefault();
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    const next = days[index + ((e.key === "ArrowRight") !== rtl ? 1 : -1)];
    if (!e.shiftKey) allDaySelection.clearKeyboard();
    if (!next) return;
    if (e.shiftKey) allDaySelection.extendTo(day, next);
    rootRef.current?.querySelector<HTMLElement>(`[data-all-day="${dayKey(next)}"]`)?.focus();
  };
  return (
    <div className="flex border-b border-border" role="row">
      <div
        role="rowheader"
        className={cn(gutterClass, "text-3xs text-muted-foreground p-1 text-end flex flex-col justify-between")}
        style={{ height: allDayHeight }}
      >
        {/* A long single word ("Ganztägig") must stay inside the narrow gutter of a phone. */}
        <span className="hyphens-auto [overflow-wrap:anywhere]">{t("events.all_day")}</span>
        {isExpandable && (
          <button
            type="button"
            aria-label={isAllDayExpanded ? t("events.show_less") : t("events.show_more")}
            aria-expanded={isAllDayExpanded}
            onClick={() => setIsAllDayExpanded((prev) => !prev)}
            className="self-end mt-auto text-3xs text-muted-foreground hover:text-foreground flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-muted transition-colors cursor-pointer"
            title={isAllDayExpanded ? t("events.show_less") : t("events.show_more")}
          >
            {isAllDayExpanded ? (
              <ChevronUp className="w-3 h-3" aria-hidden="true" />
            ) : (
              <>
                <span>+{maxContentRows - DEFAULT_ALL_DAY_MAX_ROWS}</span>
                <ChevronDown className="w-3 h-3" aria-hidden="true" />
              </>
            )}
          </button>
        )}
      </div>
      <div
        data-testid="all-day-grid"
        data-all-day-row
        {...allDaySelection.pointerHandlers}
        onBlur={(e) => {
          if (!e.currentTarget.contains(e.relatedTarget)) allDaySelection.clearKeyboard();
        }}
        className="relative grid border-s border-border overflow-hidden select-none"
        style={{ ...columnsStyle, height: allDayHeight }}
      >
        {days.map((day, dayIndex) => {
          const key = format(day, "yyyy-MM-dd");
          const dayTasks = tasksByDay.get(key) || [];
          const baseRow = dayEventRows[dayIndex];
          const picked = isInMonthRange(day, allDayHighlight);
          const showPreview = pendingPreview?.allDay && isSameDay(pendingPreview.start, day);
          const previewColor = showPreview
            ? paint(calendars.find((c) => c.id === pendingPreview!.calendarId)?.color || "#3b82f6")
            : "";
          return (
            <div
              key={key}
              role="gridcell"
              data-all-day={key}
              aria-label={slotDateLabel(day)}
              aria-selected={onCreateRange ? picked : undefined}
              tabIndex={onCreateAllDay || onCreateRange ? (key === allDayTabStop ? 0 : -1) : undefined}
              onFocus={(e) => { if (e.target === e.currentTarget) setFocusedAllDayKey(key); }}
              onKeyDown={(e) => handleAllDayKeyDown(e, day, dayIndex)}
              className={cn(
                "relative min-h-[28px] border-e border-border last:border-e-0 outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-primary",
                onCreateAllDay && "cursor-pointer hover:bg-muted/30",
                picked ? "bg-primary/15 hover:bg-primary/15" : "bg-background",
              )}
              onClick={onCreateAllDay ? () => {
                if (!allDaySelection.wasDragging.current) onCreateAllDay(day);
              } : undefined}
              onContextMenu={onContextMenuEmpty ? (e) => onContextMenuEmpty(e, day, undefined, true) : undefined}
            >
              {/* Events starting on this day, drawn across the days they span. */}
              {allDaySegments.filter((segment) => segment.startIndex === dayIndex).map((segment) => {
                const calId = getPrimaryCalendarId(segment.event);
                return (
                  <div
                    key={`${segment.event.id}-${segment.startIndex}-${segment.row}`}
                    className="absolute z-10 px-0.5"
                    style={{
                      insetInlineStart: 1,
                      width: `calc(${segment.span * 100}% + ${segment.span - 2}px)`,
                      top: segment.row * 24 + 2,
                      height: 20,
                    }}
                    onClick={(e) => e.stopPropagation()}
                    onContextMenu={(e) => e.stopPropagation()}
                  >
                    <EventCard
                      event={segment.event}
                      isSelected={segment.event.id === selectedEventId}
                      calendar={calId ? calendarMap.get(calId) : undefined}
                      variant="span"
                      continuesBefore={segment.continuesBefore}
                      continuesAfter={segment.continuesAfter}
                      onClick={(rect) => onSelectEvent(segment.event, rect)}
                      onMouseEnter={(rect) => onHoverEvent?.(segment.event, rect)}
                      onMouseLeave={onHoverLeave}
                      onContextMenu={onContextMenuEvent}
                      onReply={onReplyEvent}
                      currentUserEmails={currentUserEmails}
                      tabbable={spanInView(segment.startIndex, segment.span)}
                    />
                  </div>
                );
              })}

              {showPreview && (
                <div
                  data-pending-preview
                  className="absolute z-10 px-0.5 pointer-events-none"
                  style={{ insetInlineStart: 1, width: "calc(100% - 2px)", top: baseRow * 24 + 2, height: 20 }}
                >
                  <div
                    className="h-full rounded-xs px-1.5 text-xs leading-[1rem] font-medium truncate border-2 border-dashed"
                    style={{ borderColor: previewColor, color: previewColor, backgroundColor: `${previewColor}10` }}
                  >
                    {pendingPreview!.title}
                  </div>
                </div>
              )}

              {/* Task chips, stacked under the events of their day (#1107, #1270) */}
              {dayTasks.map((task, taskIndex) => (
                <div
                  key={`task-${task.id}-${task.due ?? dayIndex}`}
                  className="absolute z-10 px-0.5"
                  style={{ insetInlineStart: 1, width: "calc(100% - 2px)", top: (baseRow + taskIndex) * 24 + 2, height: 20 }}
                  onClick={(e) => e.stopPropagation()}
                  onContextMenu={(e) => e.stopPropagation()}
                >
                  <CalendarTaskChip
                    task={task}
                    calendar={calendars.find(c => task.calendarIds[c.id])}
                    onToggleComplete={onToggleTaskComplete}
                    onSelect={onSelectTask}
                    tabbable={inViewKeys.has(key)}
                  />
                </div>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
