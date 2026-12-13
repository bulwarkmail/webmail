"use client";

import { useMemo, useRef, useState, useCallback } from "react";
import { useTranslations } from "next-intl";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { format, isSameDay, eachDayOfInterval, startOfWeek } from "date-fns";
import { cn } from "@/lib/utils";
import { useSettingsStore } from "@/stores/settings-store";
import { EventCard } from "./event-card";
import { CalendarTaskChip } from "./task-chip";
import { AllHoursToggle } from "./display-hours-controls";
import { getPrimaryCalendarId, buildTimedFullDayWeekSegments, buildWeekSegmentsRaw, packWeekSegments } from "@/lib/calendar-utils";
import { isDisplayToday } from "@/lib/timezone";
import { useDisplayHours } from "@/hooks/use-display-hours";
import { useTimeGridFocus } from "@/hooks/use-time-grid-focus";
import { dayKey } from "@/lib/calendar-scroll-window";
import { PluginDayLabel } from "./plugin-day-label";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { ChevronDown, ChevronUp } from "@/components/icons";
import { indexOfDayOnOrAfter, remapSegmentsToShownDays, resolveWorkingDays } from "@/lib/calendar-display-range";
import { TimeGridBody } from "@/components/calendar/time-grid-body";
import { useTimeGridWidth, useTimeGridScroll } from "@/components/calendar/use-time-grid-scroll";
import { type TimeGridProps, useGridDays } from "@/components/calendar/use-grid-days";

interface CalendarWeekViewProps extends TimeGridProps {
  onSelectDate: (date: Date) => void;
  /** Open a day in the day view (clicking its date in the header). */
  onOpenDay?: (date: Date) => void;
  /** A click on a day in the all-day row: a new all-day event there. */
  onCreateAllDay?: (date: Date) => void;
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

export function CalendarWeekView(props: CalendarWeekViewProps) {
  const {
    selectedDate,
    focus,
    events,
    calendars,
    rangeStart,
    rangeEnd,
    onSelectDate,
    onOpenDay,
    onSelectEvent,
    onHoverEvent,
    onHoverLeave,
    onContextMenuEvent,
    onContextMenuEmpty,
    onReplyEvent,
    onCreateAllDay,
    firstDayOfWeek = 1,
    timeFormat = "24h",
    isMobile,
    pendingPreview,
    onToggleTaskComplete,
    onSelectTask,
    currentUserEmails,
    selectedEventId,
    revealAt,
    onCreateAtTime,
  } = props;
  const t = useTranslations("calendar");
  const tCal = useTranslations("ux_p3_pim_cal");
  const paint = useCvdColor();
  // Grid days / event dates are display dates (local fields = wall-clock in
  // the user's zone); the app-wide formatter would shift them again (#755).
  const intlFormatter = useDisplayDateFormatter();
  // One scroll container for both axes (#759): the strip scrolls sideways,
  // the hours scroll down, and the sticky header block and hour gutter stay
  // put. (A nested vertical scroller would capture the gutter's stickiness.)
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
  const hideNonWorkingDays = useSettingsStore((s) => s.calendarHideNonWorkingDays);
  const workingDaysSetting = useSettingsStore((s) => s.calendarWorkingDays);
  const workingDays = useMemo(
    () => resolveWorkingDays(hideNonWorkingDays, workingDaysSetting),
    [hideNonWorkingDays, workingDaysSetting],
  );
  const { days, shownIndexByDay } = useMemo(() => {
    if (!workingDays) return { days: allDays, shownIndexByDay: null };
    const shown: Date[] = [];
    const indices = allDays.map((day) => {
      if (!workingDays.has(day.getDay())) return -1;
      shown.push(day);
      return shown.length - 1;
    });
    return shown.length > 0 ? { days: shown, shownIndexByDay: indices } : { days: allDays, shownIndexByDay: null };
  }, [allDays, workingDays]);
  const colCount = days.length;
  const columnsPerWeek = shownIndexByDay && workingDays ? workingDays.size : 7;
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

  // Built over the consecutive days and then moved onto the drawn columns,
  // so an event across a hidden weekend still spans Friday to Monday.
  const allDaySegments = useMemo(() => {
    const explicitAllDay = buildWeekSegmentsRaw(
      events.filter((event) => event.showWithoutTime),
      allDays,
    );
    const timedFullDay = buildTimedFullDayWeekSegments(
      events.filter((event) => !event.showWithoutTime),
      allDays,
    );
    const segments = [...explicitAllDay, ...timedFullDay];

    return packWeekSegments(shownIndexByDay ? remapSegmentsToShownDays(segments, shownIndexByDay) : segments);
  }, [events, allDays, shownIndexByDay]);

  // Tasks stack under the events of their own day rather than globally (#1107, #1270)
  const dayEventRows = useMemo(() => {
    return days.map((_, dayIndex) =>
      allDaySegments.reduce(
        (rows, segment) =>
          dayIndex >= segment.startIndex && dayIndex < segment.startIndex + segment.span
            ? Math.max(rows, segment.row + 1)
            : rows,
        0,
      )
    );
  }, [days, allDaySegments]);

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

  const hasAllDay = maxContentRows > 0;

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

  return (
    <div
      ref={rootRef}
      className="flex min-h-0 min-w-0 flex-col flex-1 overflow-auto [overflow-anchor:none] max-md:pb-20"
      style={fitsPane ? { overflowX: "hidden" } : undefined}
      onScroll={handleStripScroll}
      role="grid"
      aria-label={t("views.week")}
    >
      <div className="relative flex flex-col" style={{ width: stripWidth, minWidth: stripWidth }}>
      <div ref={startSentinelRef} data-testid="week-start-sentinel" className="absolute inset-y-0 start-0 w-px pointer-events-none" />
      <div ref={endSentinelRef} data-testid="week-end-sentinel" className="absolute inset-y-0 end-0 w-px pointer-events-none" />
      <div ref={headerRef} className="sticky top-0 z-50 bg-background">
      {/* The grid (SR-14): a header row with one column per day, an all-day
          row and an hours row, each with one cell per day. The events sit in
          their day's cell, so a screen reader reads them under the date. */}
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
              className={cn("rounded-xs px-1 text-[0.625rem] font-medium hover:bg-muted hover:text-foreground", compact ? "text-muted-foreground" : "bg-muted text-foreground")}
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
                  "text-[0.6875rem] font-medium first-letter:uppercase",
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
                  {format(day, "d")}
                </button>
                <PluginDayLabel surface="calendar-day-header" date={dayKey(day)} className="w-full px-1 text-center" />
              </div>
            );
          })}
        </div>
      </div>
      {hasAllDay && (
        <div className="flex border-b border-border" role="row">
          <div
            role="rowheader"
            className={cn(gutterClass, "text-[0.625rem] text-muted-foreground p-1 text-end flex flex-col justify-between")}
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
                className="self-end mt-auto text-[0.625rem] text-muted-foreground hover:text-foreground flex items-center gap-0.5 rounded px-1 py-0.5 hover:bg-muted transition-colors cursor-pointer"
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
            className="relative grid border-s border-border overflow-hidden"
            style={{ ...columnsStyle, height: allDayHeight }}
          >
            {days.map((day, dayIndex) => {
              const key = format(day, "yyyy-MM-dd");
              const dayTasks = tasksByDay.get(key) || [];
              const baseRow = dayEventRows[dayIndex];
              const showPreview = pendingPreview?.allDay && isSameDay(pendingPreview.start, day);
              const previewColor = showPreview
                ? paint(calendars.find((c) => c.id === pendingPreview!.calendarId)?.color || "#3b82f6")
                : "";
              return (
                <div
                  key={key}
                  role="gridcell"
                  className={cn("relative bg-background min-h-[28px] border-e border-border last:border-e-0", onCreateAllDay && "cursor-pointer hover:bg-muted/30")}
                  onClick={onCreateAllDay ? () => onCreateAllDay(day) : undefined}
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
      )}

      </div>

        <TimeGridBody
          view="week" days={days} columnsStyle={columnsStyle} gutterClass={gutterClass}
          hours={hours} hourHeight={hourHeight} revealMinutes={revealMinutes}
          eventsByDay={eventsByDay} calendarMap={calendarMap}
          slotProps={slotProps} isInView={isInView} grid={props}
        />
      </div>
    </div>
  );
}
