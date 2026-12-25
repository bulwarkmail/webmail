"use client";

import { useTranslations } from "next-intl";
import { format, addDays, isSameDay, differenceInCalendarDays } from "date-fns";
import { cn } from "@/lib/cn";
import { EventCard } from "./event-card";
import { CalendarTaskChip } from "./task-chip";
import { buildWeekSegments, getPrimaryCalendarId } from "@/lib/calendar-utils";
import { isDeclinedByUser } from "@/lib/calendar-participants";
import type { CalendarEvent, Calendar, CalendarTask } from "@/lib/jmap/types";
import { useSettingsStore } from "@/stores/settings-store";
import type { MonthTimedEventStyle } from "@/stores/settings-state";
import { FONT_SIZE_SCALE } from "@/lib/accessibility-settings";
import type { PendingEventPreview } from "./event-modal";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { dayKey } from "@/lib/calendar-scroll-window";
import { PluginDayLabel } from "./plugin-day-label";
import { getEventColor } from "@/lib/calendar-event-color";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useReplyEmailsFor } from "@/hooks/use-reply-emails";
import { isInMonthRange, type MonthRange } from "@/hooks/use-month-range-select";
import { useMonthWeeks, useMonthViewport, useMonthScroll, useMonthSelection, useMonthDrop, type CalendarMonthViewProps } from "./use-month-grid";

/**
 * The month grid's rows are positioned in pixels, so they follow the text size
 * by hand: at a fixed height large text was cut off and ran into the day number.
 */
export function monthGridMetrics(isMobile: boolean, textScale: number) {
  const scale = Math.max(1, textScale);
  const overlayTop = Math.round((isMobile ? 34 : 30) * scale);
  // 24px chips with a mouse (WCAG 2.5.8); touch screens show dots.
  const rowHeight = Math.round((isMobile ? 18 : 26) * scale);
  const chipHeight = rowHeight - 2;
  // A wide-screen week row fits at least three entries and the "N more"
  // link, so a short window (1280x720) does not cut every day to one.
  const baseRowMinHeight = isMobile ? 52 : overlayTop + 4 + 8 + 4 * rowHeight;
  return { overlayTop, rowHeight, chipHeight, baseRowMinHeight };
}

/**
 * The height of a week on a wide screen (pim-6): the weeks of the month in
 * view share the pane, so the whole month shows without scrolling, at 150 %
 * zoom too. Never less than the date and one entry.
 */
export function monthRowHeight(
  availableHeight: number,
  weeksInMonth: number,
  { overlayTop, rowHeight, fallback }: { overlayTop: number; rowHeight: number; fallback: number },
): number {
  if (availableHeight <= 0) return fallback;
  return Math.max(overlayTop + 4 + rowHeight + 4, Math.floor(availableHeight / Math.max(1, weeksInMonth)));
}

interface FitSegment { startIndex: number; span: number; row: number }

/**
 * What a fixed-height week shows of each day (pim-6). A day with no more
 * entries than `capacity` rows shows them all; a fuller one shows one row
 * fewer and "+n more" in the last. An event over several days shows only
 * where all its days have room for its row, and counts as more elsewhere.
 * `limits[d]` is the first row day d doesn't draw an entry in (its "+n more"
 * row when `hidden[d]` > 0). With `moreInHeader` the link sits beside the
 * date instead and every row shows an entry: a week of one row (150 % zoom)
 * shows each day's first event, not a lone "+2 more".
 */
export function fitMonthWeek(
  segments: FitSegment[],
  dayEventRows: number[],
  dayTaskCounts: number[],
  capacity: number,
  moreInHeader = false,
): { limits: number[]; hidden: number[]; isShown: (segment: FitSegment) => boolean } {
  const limits = dayEventRows.map((rows, d) => (!moreInHeader && rows + dayTaskCounts[d] > capacity ? capacity - 1 : capacity));
  const isShown = (segment: FitSegment) => {
    for (let d = segment.startIndex; d < segment.startIndex + segment.span; d++) {
      if (segment.row >= limits[d]) return false;
    }
    return true;
  };
  const countHidden = () => limits.map((limit, d) => {
    const events = segments.filter((s) => d >= s.startIndex && d < s.startIndex + s.span && !isShown(s)).length;
    const tasks = dayTaskCounts[d] - Math.min(dayTaskCounts[d], Math.max(0, limit - dayEventRows[d]));
    return events + tasks;
  });
  let hidden = countHidden();
  // An event hidden for a neighbour's sake needs a "+n more" row here too.
  for (let pass = 0; !moreInHeader && pass < limits.length; pass++) {
    let changed = false;
    hidden.forEach((count, d) => {
      if (count > 0 && limits[d] === capacity) {
        limits[d] = capacity - 1;
        changed = true;
      }
    });
    if (!changed) break;
    hidden = countHidden();
  }
  return { limits, hidden, isShown };
}

function useMonthGrid(props: CalendarMonthViewProps) {
  const { isMobile, currentUserEmails, highlightEventId = null } = props;
  const t = useTranslations("calendar");
  const paint = useCvdColor();
  const replyEmailsFor = useReplyEmailsFor(currentUserEmails ?? []);
  const showTimeInMonthView = useSettingsStore((state) => state.showTimeInMonthView);
  const timedStyle = useSettingsStore((state) => state.calendarMonthTimedEvents);
  // On mobile the month view collapses events to dots unless the user opted
  // into full entries via "Show time in month view" (#666).
  const showChips = !isMobile || showTimeInMonthView;
  const textScale = FONT_SIZE_SCALE[useSettingsStore((state) => state.fontSize)] ?? 1;
  const { overlayTop, rowHeight, chipHeight, baseRowMinHeight } = monthGridMetrics(Boolean(isMobile), textScale);
  const locale = useCalendarLocale();
  const { getMonthGridDays } = locale;
  const { weeks, calendarMap, eventsByDate, narrowDayNames, weekSegments } = useMonthWeeks(props);
  const viewport = useMonthViewport(highlightEventId);
  const { availableHeight, viewportWidth } = viewport;
  // Wide screens: the weeks of the month navigated to fill the pane (pim-6),
  // also while scrolling freely, so the rows keep their height. Phones keep
  // six rows that grow with their chips.
  const weeksInMonth = Math.max(4, Math.round(getMonthGridDays(props.focus.date).length / 7));
  const rowMinHeight = isMobile
    ? Math.max(baseRowMinHeight, Math.floor(availableHeight / 6))
    : monthRowHeight(availableHeight, weeksInMonth, { overlayTop, rowHeight, fallback: baseRowMinHeight });
  // On wide screens a week keeps its height: a day with more entries than
  // fit shows the first ones and a "N more" link (as in Google Calendar).
  // Phones keep growing the row to fit.
  const rowCapacity = Math.max(1, Math.floor((rowMinHeight - overlayTop - 4 - 8) / rowHeight));
  const capRows = showChips && !isMobile;
  // "+n more" sits beside the date, so every row the cell has room for
  // holds an entry and the link costs none (pim-p3-3; before, a full day
  // gave up its last row to it, and an event over several days was hidden
  // on all of them when one was full).
  const moreInHeader = capRows;
  // Room for "+2 more" at the end of the date line, which is centred.
  const moreSpelledOut = viewportWidth / 7 >= 144;
  const { visibleMonthDate, handleScroll } = useMonthScroll(props, viewport, locale, weekSegments);
  const selection = useMonthSelection(props, viewport, weeks, locale.formatFullDate);
  const drop = useMonthDrop(props, t);
  return {
    props, t, paint, replyEmailsFor, timedStyle, showChips, overlayTop, rowHeight, chipHeight, locale,
    calendarMap, eventsByDate, narrowDayNames, weekSegments, viewport, rowMinHeight, rowCapacity, capRows,
    moreInHeader, moreSpelledOut, visibleMonthDate, handleScroll, selection, drop,
  };
}

type MonthGrid = ReturnType<typeof useMonthGrid>;
type MonthRow = MonthGrid["weekSegments"][number];

export function CalendarMonthView(props: CalendarMonthViewProps) {
  const grid = useMonthGrid(props);
  const { isMobile, onCreateRange } = props;
  const { t, visibleMonthDate, handleScroll, narrowDayNames, weekSegments } = grid;
  const { dayHeaderKeys, formatMonthYear } = grid.locale;
  const { scrollRef, headerRef, topSentinelRef, bottomSentinelRef } = grid.viewport;
  const { rangeSelect } = grid.selection;
  return (
    <div
      className="flex flex-col flex-1 overflow-hidden"
      role="grid"
      aria-label={`${t("views.month")}, ${formatMonthYear(visibleMonthDate)}`}
      aria-multiselectable={onCreateRange ? true : undefined}
    >
      <div
        ref={scrollRef}
        // At 150 % the pane's edge falls inside a device pixel, and the week
        // scrolled under the header showed a line of its events there.
        // No text selection or touch callout: a drag over the days picks days.
        className="flex-1 flex flex-col overflow-y-auto [overflow-anchor:none] [clip-path:inset(0.5px_0_0_0)] select-none [-webkit-touch-callout:none]"
        onScroll={handleScroll}
        {...rangeSelect.pointerHandlers}
      >
        <div
          ref={headerRef}
          className="sticky top-0 z-50 bg-background grid grid-cols-7 border-b border-border"
          role="row"
        >
          {dayHeaderKeys.map((d, index) => (
            <div key={d} role="columnheader" aria-label={isMobile ? t(`days.${d}`) : undefined} className={cn(
              "text-center text-xs font-medium text-muted-foreground py-2 border-e border-border last:border-e-0",
              isMobile && "py-1.5 text-2xs"
            )}>
              {isMobile ? narrowDayNames[index] ?? t(`days.${d}`) : t(`days.${d}`)}
            </div>
          ))}
        </div>
        <div ref={topSentinelRef} data-testid="month-top-sentinel" className="h-px flex-shrink-0" />
        {weekSegments.map((row) => <MonthWeek key={dayKey(row.week[0])} grid={grid} row={row} />)}
        <div ref={bottomSentinelRef} data-testid="month-bottom-sentinel" className="h-px flex-shrink-0" />
      </div>
    </div>
  );
}

function MonthWeek({ grid, row }: { grid: MonthGrid; row: MonthRow }) {
  const { week, segments, dayEventRows, dayTasks, contentRows } = row;
  const { capRows, rowCapacity, moreInHeader, showChips, rowMinHeight, overlayTop, rowHeight } = grid;
  const { pendingPreview } = grid.props;
  const { checkIsSameDay } = grid.locale;
  const { draftRange } = grid.selection;
  // A fixed-height week: each day shows what fits and "+n more" (pim-6).
  const fit = capRows ? fitMonthWeek(segments, dayEventRows, dayTasks.map((list) => list.length), rowCapacity, moreInHeader) : null;
  // Rows that grow with their content make room for the new event's preview.
  const previewRows = !capRows && pendingPreview && week.some((day) => checkIsSameDay(pendingPreview.start, day) || isInMonthRange(day, draftRange)) ? 1 : 0;
  return (
    <div data-week={dayKey(week[0])} className="relative flex-shrink-0 border-b border-border" role="row" style={{
      minHeight: showChips && !capRows
        ? Math.max(rowMinHeight, overlayTop + 4 + (contentRows + previewRows) * rowHeight + 8)
        : rowMinHeight,
    }}>
      <div className="grid grid-cols-7 h-full">
        {week.map((day, dayIndex) => (
          <MonthDay key={dayKey(day)} grid={grid} row={row} dayIndex={dayIndex} fit={fit} />
        ))}
      </div>

    </div>
  );
}

function MonthDay({ grid, row, dayIndex, fit }: {
  grid: MonthGrid; row: MonthRow; dayIndex: number; fit: ReturnType<typeof fitMonthWeek> | null;
}) {
  const { week, segments, dayEventRows, dayTasks, rowCount } = row;
  const day = week[dayIndex];
  const { t, visibleMonthDate, eventsByDate, calendarMap, paint, replyEmailsFor, overlayTop, rowHeight,
    chipHeight, capRows, rowCapacity, timedStyle, moreInHeader, moreSpelledOut, showChips } = grid;
  const { checkIsSameMonth, checkIsSameDay, checkIsToday, formatFullDate, monthLabelKeys, getMonth, formatDayNumber } = grid.locale;
  const { highlight, rangeSelect, rovingKey, handleDayKeyDown, draftRange } = grid.selection;
  const { dropDayKey, handleCellDragOver, handleCellDragLeave, handleCellDrop } = grid.drop;
  const { selectedDate, onSelectDate, isMobile, onCreateAllDay, onContextMenuEmpty, onOpenDay, pendingPreview,
    selectedEventId, highlightEventId = null, currentUserEmails, canEditEvent = () => true, onSelectEvent,
    onHoverEvent, onHoverLeave, onContextMenuEvent, onReplyEvent, onToggleTaskComplete, onSelectTask } = grid.props;
  const hiddenPerDay = fit?.hidden ?? null;
  const inMonth = checkIsSameMonth(day, visibleMonthDate);
  const selected = checkIsSameDay(day, selectedDate);
  const today = checkIsToday(day);
  const key = format(day, "yyyy-MM-dd");
  const dayEvents = eventsByDate.get(key) || [];
  const dayTaskList = dayTasks[dayIndex];
  const fullDateLabel = formatFullDate(day);
  const previous = dayIndex > 0 ? week[dayIndex - 1] : addDays(day, -1);
  const firstOfMonth = !checkIsSameMonth(day, previous);
  const picked = isInMonthRange(day, highlight);

  return (
    <div
      role="gridcell"
      data-month-day={key}
      aria-selected={selected || picked}
      onClick={() => {
        // The end of a drag over days, not a click on this one.
        if (rangeSelect.wasDragging.current) return;
        onSelectDate(day);
        // On phones a tap opens the day instead.
        if (!isMobile) onCreateAllDay?.(day);
      }}
      onContextMenu={onContextMenuEmpty ? (e) => onContextMenuEmpty(e, day, undefined, true) : undefined}
      onDragOver={(e) => handleCellDragOver(e, key)}
      onDragLeave={handleCellDragLeave}
      onDrop={(e) => handleCellDrop(e, day)}
      className={cn(
        // No container query or anything else that makes the cell a stacking
        // context: a bar over several days is drawn from its first cell, and
        // the next cells would paint over it.
        "relative border-e border-border last:border-e-0 p-1 cursor-pointer transition-colors touch-manipulation",
        !inMonth && "bg-muted/30",
        "hover:bg-muted/50",
        selected && isMobile && "bg-primary/10",
        dropDayKey === key && "ring-2 ring-inset ring-primary bg-primary/10",
        picked && "bg-primary/15 hover:bg-primary/15"
      )}
    >
      <div className="flex items-center justify-center gap-1 mb-0.5">
        {/* The date opens that day in the day view; on phones the
            whole cell already does. */}
        <button
          type="button"
          data-day-button={key}
          tabIndex={!isMobile && key === rovingKey ? 0 : -1}
          onKeyDown={(e) => handleDayKeyDown(e, day, dayIndex)}
          onClick={(e) => {
            if (isMobile || !onOpenDay) return;
            e.stopPropagation();
            onOpenDay(day);
          }}
          aria-label={fullDateLabel}
          aria-current={today ? "date" : undefined}
          className={cn(
            "inline-flex items-center justify-center rounded-full transition-colors",
            isMobile ? "min-w-7 h-7 text-xs" : "min-w-6 h-6 text-xs",
            // The month's name sits in the date as one label, "Dec 1".
            firstOfMonth && "gap-1 px-1.5",
            today && "bg-primary text-primary-foreground font-bold",
            selected && !today && "bg-primary/15 text-primary font-bold",
            // Readable at 4.5:1 like any text; the muted colour
            // still sets other months apart.
            !inMonth && !selected && !today && "text-muted-foreground",
            inMonth && !selected && !today && "font-medium",
            !today && !isMobile && "hover:bg-muted"
          )}
        >
          {firstOfMonth && (
            <span className={cn("font-normal", !today && !selected && "text-muted-foreground")}>
              {t(`months.${monthLabelKeys[getMonth(day)]}`)}
            </span>
          )}
          {formatDayNumber(day)}
        </button>
        {/* Phones have no room for the text: a dot stands in for it. */}
        <PluginDayLabel surface="calendar-day-header" date={key} compact={isMobile} className={isMobile ? undefined : "min-w-0 flex-1"} />
      </div>
      {isMobile && !showChips ? (
        <div className="flex items-center justify-center gap-0.5 flex-wrap">
          {/* The dots in words, for screen readers. */}
          {dayEvents.length > 0 && (
            <span className="sr-only">{dayEvents.map((ev) => ev.title || t("events.no_title")).join(", ")}</span>
          )}
          {dayEvents.slice(0, 3).map((ev) => {
            const calId = getPrimaryCalendarId(ev);
            const cal = calId ? calendarMap.get(calId) : undefined;
            const evColor = paint(getEventColor(ev, cal));
            const inactive = ev.status === "cancelled" || isDeclinedByUser(ev, replyEmailsFor(ev, cal));
            return (
              <span
                key={ev.id}
                className={cn("w-1.5 h-1.5 rounded-full", inactive && "opacity-40")}
                style={{ backgroundColor: evColor }}
              />
            );
          })}
          {/* Tasks are rings where events are filled dots. */}
          {dayTaskList.slice(0, Math.max(0, 3 - dayEvents.length)).map((task) => {
            const calId = Object.keys(task.calendarIds).find((id) => calendarMap.has(id));
            return (
              <span
                key={`task-${task.id}-${task.due ?? dayIndex}`}
                data-calendar-task={task.id}
                className={cn("w-1.5 h-1.5 rounded-full border", task.progress === "completed" && "opacity-40")}
                style={{ borderColor: paint((calId && calendarMap.get(calId)?.color) || "#3b82f6") }}
              />
            );
          })}
          {dayEvents.length + dayTaskList.length > 3 && (
            <span className="w-1.5 h-1.5 rounded-full bg-muted-foreground/40" />
          )}
          {pendingPreview && checkIsSameDay(pendingPreview.start, day) && (
            <span
              className="w-1.5 h-1.5 rounded-full border border-dashed"
              style={{ borderColor: paint(calendarMap.get(pendingPreview.calendarId)?.color || "#3b82f6") }}
            />
          )}
        </div>
      ) : null}
      {showChips && (
        <MonthCellEntries
          dayIndex={dayIndex}
          week={week}
          segments={segments}
          rowLimit={fit ? fit.limits[dayIndex] : Infinity}
          isShown={fit?.isShown}
          rowCount={rowCount}
          dayEventRows={dayEventRows}
          dayTasks={dayTasks}
          hidden={hiddenPerDay?.[dayIndex] ?? 0}
          overlayTop={overlayTop}
          rowHeight={rowHeight}
          chipHeight={chipHeight}
          isMobile={isMobile}
          calendarMap={calendarMap}
          pendingPreview={pendingPreview}
          draftRange={draftRange}
          lastRow={capRows ? rowCapacity - 1 : Infinity}
          selectedEventId={selectedEventId}
          highlightEventId={highlightEventId}
          currentUserEmails={currentUserEmails}
          canEditEvent={canEditEvent}
          inView={(d) => checkIsSameMonth(d, visibleMonthDate)}
          timedStyle={timedStyle}
          onSelectEvent={onSelectEvent}
          onHoverEvent={onHoverEvent}
          onHoverLeave={onHoverLeave}
          onContextMenuEvent={onContextMenuEvent}
          onReplyEvent={onReplyEvent}
          onToggleTaskComplete={onToggleTaskComplete}
          onSelectTask={onSelectTask}
          onShowMore={() => (onOpenDay ?? onSelectDate)(week[dayIndex])}
          moreLabel={t("events.more", { count: hiddenPerDay?.[dayIndex] ?? 0 })}
          moreInHeader={moreInHeader}
          moreSpelledOut={moreSpelledOut}
          paint={paint}
        />
      )}
    </div>
  );
}

type WeekSegment = ReturnType<typeof buildWeekSegments>[number];

/**
 * A month cell's events, tasks and "N more" link. They sit inside the
 * day's own gridcell, so a screen reader moving through the grid reads
 * them with the day (an event in a row but outside any cell was skipped).
 * An event spanning several days is drawn from its first day's cell
 * across the following ones.
 */
function MonthCellEntries({
  dayIndex, week, segments, rowLimit, isShown, rowCount, dayEventRows, dayTasks, hidden, overlayTop, rowHeight, chipHeight,
  isMobile, calendarMap, pendingPreview, draftRange, lastRow, selectedEventId, highlightEventId, currentUserEmails, canEditEvent, inView, timedStyle,
  onSelectEvent, onHoverEvent, onHoverLeave, onContextMenuEvent, onReplyEvent, onToggleTaskComplete, onSelectTask, onShowMore, moreLabel, moreInHeader = false, moreSpelledOut = false, paint,
}: {
  dayIndex: number;
  week: Date[];
  segments: WeekSegment[];
  /** This day's first row without an entry: its "N more" row when some are hidden. */
  rowLimit: number;
  /** Whether a fixed-height week has room for an event on all its days. */
  isShown?: (segment: WeekSegment) => boolean;
  rowCount: number;
  dayEventRows: number[];
  dayTasks: CalendarTask[][];
  hidden: number;
  overlayTop: number;
  rowHeight: number;
  chipHeight: number;
  isMobile?: boolean;
  calendarMap: Map<string, Calendar>;
  pendingPreview?: PendingEventPreview | null;
  /** The days of a new all-day event being created: its bar spans them. */
  draftRange?: MonthRange | null;
  /** The last row a fixed-height week has room for; the preview must not go past it. */
  lastRow: number;
  selectedEventId?: string | null;
  highlightEventId?: string | null;
  currentUserEmails?: string[];
  canEditEvent: (event: CalendarEvent) => boolean;
  /** Whether a day is in the month in view: only those take Tab. */
  inView: (day: Date) => boolean;
  timedStyle?: MonthTimedEventStyle;
  onSelectEvent: (event: CalendarEvent, anchorRect: DOMRect) => void;
  onHoverEvent?: (event: CalendarEvent, anchorRect: DOMRect) => void;
  onHoverLeave?: () => void;
  onContextMenuEvent?: (e: React.MouseEvent, event: CalendarEvent) => void;
  onReplyEvent?: (anchor: HTMLElement, event: CalendarEvent) => void;
  onToggleTaskComplete?: (task: CalendarTask) => void;
  onSelectTask?: (task: CalendarTask) => void;
  onShowMore: () => void;
  moreLabel: string;
  /** The link goes beside the date ("+2"), named in full. */
  moreInHeader?: boolean;
  /** The cell is wide enough for "+2 more" beside the date. */
  moreSpelledOut?: boolean;
  paint: (color: string) => string;
}) {
  const day = week[dayIndex];
  // Width of `span` cells from this one, with the 1px borders between them.
  const spanWidth = (span: number) => `calc(${span * 100}% + ${span - 2}px)`;
  const place = (row: number, span = 1): React.CSSProperties => ({
    insetInlineStart: 1,
    width: spanWidth(span),
    top: overlayTop + row * rowHeight,
    height: chipHeight,
  });
  // A click, double click or right-click on an entry is the entry's, not a
  // click on the empty day (which creates an all-day event there).
  const own = {
    // Not empty day space: a drag from here doesn't pick days.
    "data-month-entry": true,
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
    onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
    onContextMenu: (e: React.MouseEvent) => e.stopPropagation(),
  };
  const daySegments = segments.filter((segment) => segment.startIndex === dayIndex && (isShown ? isShown(segment) : segment.row < rowLimit));
  const tasks = dayTasks[dayIndex].filter((_, taskIndex) => dayEventRows[dayIndex] + taskIndex < rowLimit);
  // A new all-day event spans its days, from its first day or the start
  // of each week row it continues into; a timed one sits on its day.
  const previewSpan = (() => {
    if (!pendingPreview) return 0;
    if (draftRange) {
      if (!isInMonthRange(day, draftRange) || (dayIndex > 0 && !isSameDay(day, draftRange.start))) return 0;
      return Math.min(differenceInCalendarDays(draftRange.end, day) + 1, week.length - dayIndex);
    }
    return isSameDay(pendingPreview.start, day) ? 1 : 0;
  })();
  const preview = previewSpan > 0 ? pendingPreview : null;

  return (
    <>
      {daySegments.map((segment) => {
        const calId = getPrimaryCalendarId(segment.event);
        const spanDays = week.slice(segment.startIndex, segment.startIndex + segment.span);
        return (
          <div
            key={`${segment.event.id}-${segment.startIndex}-${segment.row}`}
            className="absolute z-10 px-0.5"
            style={place(segment.row, segment.span)}
            data-just-saved={segment.event.id === highlightEventId || undefined}
            {...own}
          >
            <EventCard
              event={segment.event}
              isSelected={segment.event.id === selectedEventId || segment.event.id === highlightEventId}
              calendar={calId ? calendarMap.get(calId) : undefined}
              variant="span"
              timedStyle={segment.span === 1 ? timedStyle : undefined}
              continuesBefore={segment.continuesBefore}
              continuesAfter={segment.continuesAfter}
              onClick={(rect) => onSelectEvent(segment.event, rect)}
              onMouseEnter={(rect) => onHoverEvent?.(segment.event, rect)}
              onMouseLeave={onHoverLeave}
              onContextMenu={onContextMenuEvent}
              onReply={onReplyEvent}
              currentUserEmails={currentUserEmails}
              draggable={canEditEvent(segment.event)}
              tabbable={spanDays.some(inView)}
              className={isMobile ? "text-3xs px-1" : undefined}
            />
          </div>
        );
      })}
      {tasks.map((task, taskIndex) => {
        const calId = Object.keys(task.calendarIds).find((id) => calendarMap.has(id));
        return (
          <div
            key={`task-${task.id}-${task.due ?? dayIndex}`}
            className="absolute z-10 px-0.5"
            style={place(dayEventRows[dayIndex] + taskIndex)}
            {...own}
          >
            <CalendarTaskChip
              task={task}
              calendar={calId ? calendarMap.get(calId) : undefined}
              onToggleComplete={onToggleTaskComplete}
              onSelect={onSelectTask}
              tabbable={inView(day)}
            />
          </div>
        );
      })}
      {hidden > 0 && moreInHeader && (
        <div className="absolute z-10" style={{ top: 4, insetInlineEnd: 2, height: 24 }} {...own}>
          <button
            type="button"
            data-month-more
            tabIndex={inView(day) ? undefined : -1}
            onClick={onShowMore}
            aria-label={moreLabel}
            title={moreLabel}
            className="h-full px-1.5 rounded-xs text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors whitespace-nowrap"
          >
            {/* "+2 more" where the cell has room for it beside the date, else "+2". */}
            {moreSpelledOut ? moreLabel : `+${hidden}`}
          </button>
        </div>
      )}
      {hidden > 0 && !moreInHeader && (
        <div className="absolute z-10 px-0.5" style={place(rowLimit)} {...own}>
          <button
            type="button"
            tabIndex={inView(day) ? undefined : -1}
            onClick={onShowMore}
            className="w-full h-full text-start px-1.5 rounded-xs text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground transition-colors truncate"
          >
            {moreLabel}
          </button>
        </div>
      )}
      {preview && (() => {
        // On a full day it lies over the last row: below it, it landed on the next week's date.
        let busiest = 0;
        for (let d = dayIndex; d < dayIndex + previewSpan; d++) busiest = Math.max(busiest, dayEventRows[d] + dayTasks[d].length);
        const previewRow = Math.min(lastRow, Math.max(rowCount, busiest));
        const color = paint(calendarMap.get(preview.calendarId)?.color || "#3b82f6");
        return (
          <div className="absolute z-20 px-0.5 pointer-events-none" style={place(previewRow, previewSpan)}>
            <div
              data-pending-preview
              className={cn(
                "h-full rounded text-3xs font-medium truncate border-2 border-dashed",
                isMobile ? "leading-[1rem] px-1" : "leading-[1.25rem] px-1.5"
              )}
              style={{ borderColor: color, color, backgroundColor: `color-mix(in srgb, ${color} 6%, var(--color-background))` }}
            >
              {preview.title}
            </div>
          </div>
        );
      })()}
    </>
  );
}
