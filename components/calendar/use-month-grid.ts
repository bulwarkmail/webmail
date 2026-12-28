"use client";

import { isDraggedItem } from "@/lib/drag-origin";
import { useMemo, useState, useCallback, useEffect, useRef, useLayoutEffect, type DragEvent } from "react";
import { useTranslations } from "next-intl";
import { format, parseISO, eachDayOfInterval, addDays, isSameDay, startOfDay } from "date-fns";
import { buildWeekSegments, eventRowsByDay } from "@/lib/calendar-utils";
import { groupTasksByDueDay } from "@/lib/calendar-tasks";
import { useSettingsStore } from "@/stores/settings-store";
import type { CalendarEvent } from "@/lib/jmap/types";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { movedEventUpdates } from "@/lib/calendar-participants";
import { toast } from "@/stores/toast-store";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { useScrollWindow } from "@/hooks/use-scroll-window";
import { dayKey, mostVisibleMonthDay, parseDayKey } from "@/lib/calendar-scroll-window";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { forEachEventDay } from "@/lib/calendar-event-days";
import { useCalendarMap, type CalendarGridProps } from "./use-grid-days";
import { useEventUserEmails } from "@/hooks/use-event-user-emails";
import { useMonthRangeSelect, type MonthRange } from "@/hooks/use-month-range-select";
import { announce } from "@/lib/announce";

export interface CalendarMonthViewProps extends CalendarGridProps {
  onSelectDate: (date: Date) => void;
  /** A click on a day's empty space: a new all-day event there (wide screens). */
  onCreateAllDay?: (date: Date) => void;
  /**
   * Days picked by a drag over empty day space, a long press and drag on
   * touch, or Shift+arrows and Enter: a new all-day event over them. Left
   * out where no calendar can take a new event.
   */
  onCreateRange?: (start: Date, end: Date) => void;
  /** Open a day in the day view (its date number, or its "N more" link). */
  onOpenDay?: (date: Date) => void;
  /**
   * The event created last: it gets its week's top row, so a full day can't
   * hide it behind "+n more" (pim-p3-3).
   */
  recentEventId?: string | null;
  /** A just-created event, marked for a moment and scrolled to (pim-p3-3). */
  highlightEventId?: string | null;
}

export function useMonthWeeks({
  calendars, events, tasks, rangeStart, rangeEnd, recentEventId = null,
}: CalendarMonthViewProps) {
  // The loaded window is a run of whole weeks (#759): scrolling moves through
  // them continuously and the edges widen the window.
  const weeks = useMemo(() => {
    const days = eachDayOfInterval({ start: rangeStart, end: rangeEnd });
    const result: Date[][] = [];
    for (let i = 0; i + 7 <= days.length; i += 7) {
      result.push(days.slice(i, i + 7));
    }
    return result;
  }, [rangeStart, rangeEnd]);

  const calendarMap = useCalendarMap(calendars);

  const eventsByDate = useMemo(() => {
    const map = new Map<string, CalendarEvent[]>();
    forEachEventDay(events, (event, _, key) => {
      const entries = map.get(key) ?? [];
      entries.push(event);
      map.set(key, entries);
    });
    return map;
  }, [events]);

  const monthRange = useMemo(() => {
    if (!weeks.length || !weeks[0]?.length) return undefined;
    const lastWeek = weeks[weeks.length - 1];
    return {
      start: weeks[0][0],
      end: lastWeek[lastWeek.length - 1],
    };
  }, [weeks]);

  const taskTimeZone = useSettingsStore((s) => s.timeZone);
  const tasksByDate = useMemo(
    () => groupTasksByDueDay(tasks, monthRange, "display", taskTimeZone),
    [tasks, monthRange, taskTimeZone],
  );

  // Phones have room for one letter per weekday: the language's own short
  // form, not the first letters of the name ("اث" for Monday in Arabic).
  const intlFormatter = useDisplayDateFormatter();
  const narrowDayNames = useMemo(
    () => (weeks[0] ?? []).map((day) => intlFormatter.dateTime(day, { weekday: "narrow" })),
    [weeks, intlFormatter],
  );

  const weekSegments = useMemo(() => {
    return weeks.map((week) => {
      const segments = buildWeekSegments(events, week, recentEventId);
      const rowCount = segments.reduce((maxRows, segment) => Math.max(maxRows, segment.row + 1), 0);
      // Tasks stack under the lowest event of their own day rather than of
      // the whole week, so a busy Monday does not push Friday's tasks down.
      const dayEventRows = eventRowsByDay(segments, week.length);
      const dayTasks = week.map((day) => tasksByDate.get(format(day, "yyyy-MM-dd")) ?? []);
      const contentRows = dayTasks.reduce(
        (rows, dayTaskList, dayIndex) => Math.max(rows, dayEventRows[dayIndex] + dayTaskList.length),
        rowCount,
      );
      return { week, segments, rowCount, dayEventRows, dayTasks, contentRows };
    });
  }, [events, weeks, tasksByDate, recentEventId]);
  return { weeks, calendarMap, eventsByDate, narrowDayNames, weekSegments };
}

type MonthRefs = ReturnType<typeof useMonthViewport>;

export function useMonthViewport(highlightEventId: string | null) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const headerRef = useRef<HTMLDivElement>(null);
  const topSentinelRef = useRef<HTMLDivElement>(null);
  const bottomSentinelRef = useRef<HTMLDivElement>(null);
  // Six rows fill the viewport, as a single month used to; taller rows grow
  // with their chips.
  const [viewportHeight, setViewportHeight] = useState(0);
  const [viewportWidth, setViewportWidth] = useState(0);
  const [headerHeight, setHeaderHeight] = useState(0);
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const measure = () => {
      setViewportHeight(el.clientHeight);
      setViewportWidth(el.clientWidth);
      if (headerRef.current) setHeaderHeight(headerRef.current.offsetHeight);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    if (headerRef.current) observer.observe(headerRef.current);
    measure();
    return () => observer.disconnect();
  }, []);
  // A just-created event comes into view: the month may have scrolled
  // past its week while the editor was open (pim-p3-3).
  useEffect(() => {
    if (!highlightEventId) return;
    const frame = requestAnimationFrame(() => {
      scrollRef.current?.querySelector<HTMLElement>("[data-just-saved]")?.scrollIntoView?.({ block: "nearest" });
    });
    return () => cancelAnimationFrame(frame);
  }, [highlightEventId]);
  const availableHeight = Math.max(0, viewportHeight - headerHeight);
  return { scrollRef, headerRef, topSentinelRef, bottomSentinelRef, availableHeight, viewportWidth };
}

export function useMonthScroll(
  { focus, windowKey, isLoading = false, onVisibleDateChange, onExtendStart, onExtendEnd }: CalendarMonthViewProps,
  { scrollRef, headerRef, topSentinelRef, bottomSentinelRef }: MonthRefs,
  { getMonthGridDays, getMonth, getYear }: ReturnType<typeof useCalendarLocale>,
  weekSegments: ReturnType<typeof useMonthWeeks>["weekSegments"],
) {
  // The month the user is looking at: the one with the most days in view. It
  // dims the other months' days and drives the title. One point on the screen
  // won't do: in a short pane it hit the week holding the 1st, and today's
  // month was called by the name of the one before.
  const [visibleMonthDate, setVisibleMonthDate] = useState<Date>(() => focus.date);
  const visibleMonthRef = useRef(visibleMonthDate);
  const scrollFrameRef = useRef<number | null>(null);

  // The week at the top of the view and how far it is scrolled, as a share of its
  // height. Rows change height with the window; see the effect below.
  const topWeekRef = useRef<{ key: string; progress: number } | null>(null);

  const sampleVisibleMonth = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const hHeight = headerRef.current?.offsetHeight ?? 0;
    const box = el.getBoundingClientRect();
    const rows = Array.from(el.querySelectorAll<HTMLElement>("[data-week]"), (row) => {
      const rect = row.getBoundingClientRect();
      return { weekStart: parseDayKey(row.dataset.week ?? ""), top: rect.top, bottom: rect.bottom };
    });
    const viewTop = box.top + hHeight;
    const topRow = rows.find((row) => row.bottom > viewTop);
    if (topRow) {
      topWeekRef.current = {
        key: dayKey(topRow.weekStart),
        progress: Math.max(0, viewTop - topRow.top) / Math.max(1, topRow.bottom - topRow.top),
      };
    }
    const day = mostVisibleMonthDay(rows, box.top + hHeight, box.top + el.clientHeight, (d) => `${getYear(d)}-${getMonth(d)}`);
    if (!day) return;
    const current = visibleMonthRef.current;
    if (getMonth(day) === getMonth(current) && getYear(day) === getYear(current)) return;
    visibleMonthRef.current = day;
    setVisibleMonthDate(day);
    onVisibleDateChange?.(day);
  }, [getMonth, getYear, onVisibleDateChange, scrollRef, headerRef]);

  const handleScroll = useCallback(() => {
    if (scrollFrameRef.current !== null) return;
    scrollFrameRef.current = requestAnimationFrame(() => {
      scrollFrameRef.current = null;
      sampleVisibleMonth();
    });
  }, [sampleVisibleMonth]);

  // A resized window or a turned phone changes the height of every week while
  // the scroll offset stays put, which slid the view to other weeks under a title
  // that still named the month. Keep the same week at the top. Watched on the
  // rows themselves, since their height also depends on what is in them.
  const weekHeightsRef = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => {
      let changed = false;
      el.querySelectorAll<HTMLElement>("[data-week]").forEach((row) => {
        const key = row.dataset.week ?? "";
        const height = row.getBoundingClientRect().height;
        const known = weekHeightsRef.current.get(key);
        if (known !== undefined && known !== height) changed = true;
        weekHeightsRef.current.set(key, height);
      });
      const anchor = topWeekRef.current;
      if (!changed || !anchor) return;
      const row = el.querySelector<HTMLElement>(`[data-week="${anchor.key}"]`);
      if (!row) return;
      const rect = row.getBoundingClientRect();
      const viewTop = el.getBoundingClientRect().top + (headerRef.current?.offsetHeight ?? 0);
      el.scrollTop += rect.top + anchor.progress * rect.height - viewTop;
    });
    el.querySelectorAll("[data-week]").forEach((row) => observer.observe(row));
    return () => observer.disconnect();
  }, [weekSegments, scrollRef, headerRef]);

  // Navigation puts the first week of the focused month at the top.
  const scrollToFocus = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const grid = getMonthGridDays(focus.date);
    const targetKey = dayKey(grid[0] ?? focus.date);
    const row = el.querySelector<HTMLElement>(`[data-week="${targetKey}"]`);
    if (row) {
      const hHeight = headerRef.current?.offsetHeight ?? 0;
      el.scrollTop += row.getBoundingClientRect().top - el.getBoundingClientRect().top - hHeight;
    }
    topWeekRef.current = { key: targetKey, progress: 0 };
    visibleMonthRef.current = focus.date;
    setVisibleMonthDate(focus.date);
  }, [focus.date, getMonthGridDays, scrollRef, headerRef]);

  useScrollWindow({
    scrollRef,
    axis: "vertical",
    isLoading,
    windowKey,
    focusNonce: focus.nonce,
    scrollToFocus,
    onExtendStart,
    onExtendEnd,
    startSentinelRef: topSentinelRef,
    endSentinelRef: bottomSentinelRef,
    contentKey: weekSegments,
    anchorSelector: "[data-week]",
  });
  return { visibleMonthDate, handleScroll };
}

export function useMonthSelection(
  { pendingPreview, onCreateRange, onContextMenuEmpty, selectedDate, focus, onSelectDate }: CalendarMonthViewProps,
  { scrollRef }: MonthRefs, weeks: Date[][], formatFullDate: ReturnType<typeof useCalendarLocale>["formatFullDate"],
) {
  const tSelect = useTranslations("calendar_month_select");
  // Picking days to create an event over them (drag, long press, Shift+arrows).
  const rangeSelect = useMonthRangeSelect({
    scrollRef,
    enabled: !!onCreateRange,
    onCreateRange: (start, end) => onCreateRange?.(start, end),
    onContextMenuDay: onContextMenuEmpty ? (e, day) => onContextMenuEmpty(e, day, undefined, true) : undefined,
  });
  // The days stay marked while the quick editor for them is open; Escape
  // or a click elsewhere closes it and the mark goes with it.
  const draftRange = useMemo<MonthRange | null>(() => {
    if (!pendingPreview?.allDay) return null;
    const start = startOfDay(pendingPreview.start);
    const end = startOfDay(pendingPreview.end);
    return end < start ? { start, end: start } : { start, end };
  }, [pendingPreview?.allDay, pendingPreview?.start, pendingPreview?.end]);
  const highlight = rangeSelect.selection ?? draftRange;
  const picking = rangeSelect.selection;
  const announcement = picking
    ? [
      isSameDay(picking.start, picking.end)
        ? tSelect("selected_day", { day: formatFullDate(picking.start) })
        : tSelect("selected_range", { start: formatFullDate(picking.start), end: formatFullDate(picking.end) }),
      picking.keyboard ? tSelect("enter_hint") : "",
    ].join(" ").trim()
    : "";
  // The days picked, read out as they change (the last of a quick run).
  useEffect(() => {
    if (announcement) announce(announcement, { key: "calendar-month-selection", debounceMs: 250 });
  }, [announcement]);

  // One tab stop for the whole grid (the selected day's date), arrows move
  // from day to day and week to week, Enter opens the day (R8): Tab used to
  // walk every date of the loaded months.
  const selectedKey = dayKey(selectedDate);
  const rovingKey = useMemo(() => {
    const keys = new Set(weeks.flat().map(dayKey));
    if (keys.has(selectedKey)) return selectedKey;
    const focusKey = dayKey(focus.date);
    return keys.has(focusKey) ? focusKey : (weeks[0]?.[0] ? dayKey(weeks[0][0]) : selectedKey);
  }, [weeks, selectedKey, focus.date]);
  const { extendTo, commitKeyboard, clearKeyboard } = rangeSelect;
  const handleDayKeyDown = useCallback((e: React.KeyboardEvent<HTMLButtonElement>, day: Date, dayIndex: number) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    // Enter over days picked with Shift+arrows creates there; without
    // them it opens the day, as before.
    if (e.key === "Enter" && !e.shiftKey && commitKeyboard()) {
      e.preventDefault();
      return;
    }
    if (e.key === "Escape" && clearKeyboard()) {
      e.preventDefault();
      e.stopPropagation();
      return;
    }
    if (e.shiftKey && !onCreateRange) return;
    const rtl = getComputedStyle(e.currentTarget).direction === "rtl";
    let delta: number;
    switch (e.key) {
      case "ArrowLeft": delta = rtl ? 1 : -1; break;
      case "ArrowRight": delta = rtl ? -1 : 1; break;
      case "ArrowUp": delta = -7; break;
      case "ArrowDown": delta = 7; break;
      case "Home": delta = -dayIndex; break;
      case "End": delta = 6 - dayIndex; break;
      default: return;
    }
    // The grid's arrows, not the calendar's previous/next month.
    e.preventDefault();
    const next = addDays(day, delta);
    const target = scrollRef.current?.querySelector<HTMLButtonElement>(`[data-day-button="${dayKey(next)}"]`);
    if (!target) return;
    if (e.shiftKey) extendTo(day, next);
    else clearKeyboard();
    onSelectDate(next);
    target.focus();
  }, [onSelectDate, onCreateRange, extendTo, commitKeyboard, clearKeyboard, scrollRef]);
  return { rangeSelect, draftRange, highlight, rovingKey, handleDayKeyDown };
}

export function useMonthDrop(
  { currentUserEmails, onMoveEvent }: CalendarMonthViewProps, t: (key: "notifications.event_move_error") => string,
) {
  const describeError = useCalendarErrorMessage();
  // An event of another signed-in login is read with that login's addresses.
  const userEmailsFor = useEventUserEmails(currentUserEmails ?? []);
  const [dropDayKey, setDropDayKey] = useState<string | null>(null);

  const handleCellDragOver = useCallback((e: DragEvent<HTMLDivElement>, dayKey: string) => {
    if (!e.dataTransfer.types.includes("application/x-calendar-event")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    setDropDayKey((prev) => prev === dayKey ? prev : dayKey);
  }, []);

  const handleCellDragLeave = useCallback((e: DragEvent<HTMLDivElement>) => {
    const related = e.relatedTarget as Node | null;
    if (!e.currentTarget.contains(related)) setDropDayKey(null);
  }, []);

  const handleCellDrop = useCallback(async (e: DragEvent<HTMLDivElement>, day: Date) => {
    // Anything else (a Pro tab or message moving to this pane) is not ours.
    const json = e.dataTransfer.getData("application/x-calendar-event");
    if (!json) return;
    e.preventDefault();
    setDropDayKey(null);
    try {
      const data = JSON.parse(json);
      const originalStart = parseISO(data.originalStart);
      const event = useCalendarStore.getState().events.find(e => e.id === data.eventId);
      if (!isDraggedItem(e.dataTransfer, event)) {
        toast.error(t("notifications.event_move_error"));
        return;
      }
      const isAllDay = event?.showWithoutTime;
      const newStart = new Date(day);
      newStart.setHours(originalStart.getHours(), originalStart.getMinutes(), originalStart.getSeconds(), 0);
      // `start` is a LocalDateTime for all-day events too: Stalwart drops a
      // date-only value and the event is left without a start (#1119).
      const newStartISO = format(newStart, isAllDay ? "yyyy-MM-dd'T'00:00:00" : "yyyy-MM-dd'T'HH:mm:ss");
      if (newStartISO === data.originalStart) return;
      const client = useAuthStore.getState().client;
      if (!client) return;
      const moved = movedEventUpdates(event, { start: newStartISO }, userEmailsFor(event));
      if (event && onMoveEvent) await onMoveEvent(event, moved.updates, moved.sendSchedulingMessages, "move");
      else await useCalendarStore.getState().updateEvent(client, data.eventId, moved.updates, moved.sendSchedulingMessages);
    } catch (error) {
      toast.error(describeError(error, t("notifications.event_move_error")));
    }
  }, [t, describeError, userEmailsFor, onMoveEvent]);
  return { dropDayKey, handleCellDragOver, handleCellDragLeave, handleCellDrop };
}
