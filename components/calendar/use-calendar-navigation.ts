"use client";

import { flagFormat, usePersistedState } from "@/hooks/use-persisted-state";
import { usePaneWidth } from "@/hooks/use-pane-width";
import { useState, useEffect, useCallback, useRef, useMemo, type TouchEvent as ReactTouchEvent } from "react";
import { addMonths, addWeeks, addDays, differenceInCalendarDays, format, parseISO } from "date-fns";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { displayNow } from "@/lib/timezone";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { useTimeoutWhileMounted } from "@/hooks/use-timeout-while-mounted";
import {
  computeScrollWindow,
  fixedScrollWindowState,
  freshScrollWindowState,
  growScrollWindow,
  normalizeScrollWindowState,
  scrollWindowContains,
  type CalendarFocus,
  type ScrollViewMode,
  type ScrollWindowOptions,
  type ScrollWindowState,
  type ScrollWindowViewProps,
} from "@/lib/calendar-scroll-window";
import { usePrintStore } from "@/stores/print-store";
import { isTeamView } from "@/lib/team-availability";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import type { useCalendarEditors } from "@/components/calendar/use-calendar-editors";

export function useCalendarNavigation(
  { isMobile, setNarrowSidebarOpen }: ReturnType<typeof useCalendarShell>,
  { selectedDate, setSelectedDate, showViewMode }: ReturnType<typeof useCalendarData>,
  { normalizedViewMode, setViewMode }: ReturnType<typeof useCalendarViewMode>,
  { setMiniMonth, setMobileReturnToMonth }: ReturnType<typeof useCalendarEditors>,
  { setSwipeDirection, setSwipeKey, touchStartRef }: ReturnType<typeof useCalendarPane>,
  { visibleDate, jumpTo }: ReturnType<typeof useCalendarWindow>,
) {
  // The arrows step from what is on screen, which may have been scrolled
  // away from the selected day.
  const navigate = useCallback((step: -1 | 1) => {
    const base = visibleDate ?? selectedDate;
    switch (normalizedViewMode) {
      case "month": return jumpTo(addMonths(base, step));
      case "week": return jumpTo(addWeeks(base, step));
      case "day": return jumpTo(addDays(base, step));
      // A phone's agenda pages by the week of its strip.
      case "agenda": return jumpTo(isMobile ? addWeeks(base, step) : addMonths(base, step));
      case "team-week": return jumpTo(addWeeks(base, step));
      case "team-month": return jumpTo(addMonths(base, step));
      case "tasks": return;
    }
  }, [normalizedViewMode, selectedDate, visibleDate, jumpTo, isMobile]);
  const navigatePrev = useCallback(() => navigate(-1), [navigate]);
  const navigateNext = useCallback(() => navigate(1), [navigate]);

  const goToToday = useCallback(() => {
    jumpTo(displayNow());
  }, [jumpTo]);

  // Swipe navigation handlers for mobile
  const handleTouchStart = useCallback((e: ReactTouchEvent) => {
    const touch = e.touches[0];
    touchStartRef.current = { x: touch.clientX, y: touch.clientY, time: Date.now() };
  }, [touchStartRef]);

  const later = useTimeoutWhileMounted();
  const handleTouchEnd = useCallback((e: ReactTouchEvent) => {
    if (!touchStartRef.current || !isMobile) return;
    // Week, day and Team views scroll sideways themselves, skip swipe navigation
    if (normalizedViewMode === 'week' || normalizedViewMode === 'day' || isTeamView(normalizedViewMode)) { touchStartRef.current = null; return; }
    const touch = e.changedTouches[0];
    const dx = touch.clientX - touchStartRef.current.x;
    const dy = touch.clientY - touchStartRef.current.y;
    const elapsed = Date.now() - touchStartRef.current.time;
    touchStartRef.current = null;

    // Only trigger swipe if horizontal movement is dominant and fast enough
    if (Math.abs(dx) > 60 && Math.abs(dx) > Math.abs(dy) * 1.5 && elapsed < 400) {
      if (dx > 0) {
        setSwipeDirection('right');
        navigatePrev();
      } else {
        setSwipeDirection('left');
        navigateNext();
      }
      setSwipeKey(k => k + 1);
      // Clear direction after animation completes
      later(() => setSwipeDirection(null), 250);
    }
  }, [
    isMobile, normalizedViewMode, navigatePrev, navigateNext, touchStartRef, setSwipeKey,
    setSwipeDirection, later,
  ]);

  const handleSelectDate = useCallback((date: Date) => {
    // On mobile month view, tapping a date shows that day in day view. It is
    // a look at one day, not a view picked: not kept, not synced (#1953).
    if (isMobile && normalizedViewMode === "month") {
      jumpTo(date);
      setMobileReturnToMonth(true);
      showViewMode("day");
    } else {
      // A click in the grid selects the day without moving the view.
      setSelectedDate(date);
      setMiniMonth(date);
    }
    // Close the narrow-pane sidebar overlay after the user picks a date.
    setNarrowSidebarOpen(false);
  }, [
    setSelectedDate, jumpTo, isMobile, normalizedViewMode, showViewMode, setNarrowSidebarOpen,
    setMobileReturnToMonth, setMiniMonth,
  ]);

  // Clicking a date number in the week or month header opens that day in
  // the day view, as in Google Calendar.
  const handleOpenDay = useCallback((date: Date) => {
    const drillDown = isMobile && normalizedViewMode === "month";
    setMobileReturnToMonth(drillDown);
    jumpTo(date);
    setSelectedDate(date);
    setMiniMonth(date);
    if (drillDown) showViewMode("day");
    else setViewMode("day");
    setNarrowSidebarOpen(false);
  }, [
    jumpTo, setSelectedDate, setViewMode, showViewMode, isMobile, normalizedViewMode,
    setMobileReturnToMonth, setMiniMonth, setNarrowSidebarOpen,
  ]);

  // The mini calendar is a navigation control: unlike a click in the week or
  // month grid, which marks a day that is already on screen, picking a day
  // here has to bring that day into view.
  const handleMiniCalendarSelect = useCallback((date: Date) => {
    jumpTo(date);
    if (isMobile && normalizedViewMode === "month") {
      setMobileReturnToMonth(true);
      showViewMode("day");
    }
    setNarrowSidebarOpen(false);
  }, [
    jumpTo, isMobile, normalizedViewMode, showViewMode, setNarrowSidebarOpen,
    setMobileReturnToMonth,
  ]);

  const navigateBackToMonth = useCallback(() => {
    setMobileReturnToMonth(false);
    showViewMode("month");
  }, [showViewMode, setMobileReturnToMonth]);

  // The mini calendar's arrows page only the mini calendar, as in Outlook,
  // Google and Apple Calendar: look at next month, then pick a day there,
  // without losing the week on screen (pim-p3-4). Picking a day moves the view.
  const handleMiniMonthChange = useCallback((date: Date) => {
    setMiniMonth(date);
  }, [setMiniMonth]);

  return {
    navigatePrev, navigateNext, goToToday, handleTouchStart, handleTouchEnd, handleSelectDate,
    handleOpenDay, handleMiniCalendarSelect, navigateBackToMonth, handleMiniMonthChange,
  };
}

export function useCalendarPane() {
  const [swipeDirection, setSwipeDirection] = useState<'left' | 'right' | null>(null);
  const [swipeKey, setSwipeKey] = useState(0);

  // Sidebar resize state
  const sidebarPane = usePaneWidth("calendar-sidebar-width", { initial: 256, min: 180, max: 400 });
  // The burger in the toolbar hides the sidebar on wide screens, like
  // Google Calendar's main menu button; remembered across visits.
  const [sidebarCollapsed, setSidebarCollapsed] = usePersistedState("calendar-sidebar-collapsed", false, flagFormat);
  const toggleSidebarCollapsed = useCallback(() => setSidebarCollapsed((prev) => !prev), [setSidebarCollapsed]);

  // Swipe navigation ref (handlers defined after navigatePrev/navigateNext)
  const touchStartRef = useRef<{ x: number; y: number; time: number } | null>(null);

  return {
    swipeDirection, setSwipeDirection, swipeKey, setSwipeKey, sidebarPane, sidebarCollapsed,
    toggleSidebarCollapsed, touchStartRef,
  };
}

/** How long a sideways scroll rests on a day before that day becomes the selection. */
const VISIBLE_DATE_SETTLE_MS = 300;

export function useCalendarWindow(
  { selectedDate, isLoadingEvents, setSelectedDate }: ReturnType<typeof useCalendarData>,
  { normalizedViewMode }: ReturnType<typeof useCalendarViewMode>,
  { setMiniMonth }: ReturnType<typeof useCalendarEditors>,
) {
  // Free scrolling (#759): every view keeps one window of days around the
  // day the user navigated to (the "focus"). Reaching an edge of the view
  // widens that side and the whole window is refetched. Grid clicks only
  // change the selection; navigation moves the focus and, when that leaves
  // the loaded window, starts a fresh window there.
  const { weekStartsOn, getMonthGridDays } = useCalendarLocale();
  const monthGridDaysRef = useRef(getMonthGridDays);
  useEffect(() => {
    monthGridDaysRef.current = getMonthGridDays;
  }, [getMonthGridDays]);
  const scrollWindowOptions = useMemo<ScrollWindowOptions>(
    () => ({ weekStartsOn, monthGridDays: (date) => monthGridDaysRef.current(date) }),
    [weekStartsOn],
  );
  // Tasks and the Team view show no events.
  const scrollMode: ScrollViewMode | null = normalizedViewMode === "tasks" || isTeamView(normalizedViewMode) ? null : normalizedViewMode;
  const [focus, setFocus] = useState<CalendarFocus>(() => ({ date: selectedDate, nonce: 0 }));
  const [visibleDate, setVisibleDate] = useState<Date | null>(null);
  // Days a narrow week shows at once (three a page); null for the whole week.
  const [visibleSpan, setVisibleSpan] = useState<number | null>(null);
  const [scrollWindowState, setScrollWindowState] = useState<ScrollWindowState>(
    () => freshScrollWindowState(scrollMode ?? "month", selectedDate),
  );
  // With free scrolling off, every view shows exactly one period around the
  // focus and the edges never widen it.
  const calendarFreeScroll = useSettingsStore((s) => s.calendarFreeScroll);
  const focusKey = format(focus.date, "yyyy-MM-dd");
  const fixedWindowState = useMemo(
    () => (scrollMode ? fixedScrollWindowState(scrollMode, parseISO(focusKey)) : null),
    [scrollMode, focusKey],
  );
  const windowState = !scrollMode
    ? null
    : calendarFreeScroll
      ? normalizeScrollWindowState(scrollWindowState, scrollMode, focus.date)
      : fixedWindowState;
  useEffect(() => {
    if (windowState && windowState !== scrollWindowState) setScrollWindowState(windowState);
  }, [windowState, scrollWindowState]);
  const scrollWindow = useMemo(
    () => windowState ? computeScrollWindow(windowState, scrollWindowOptions) : null,
    [windowState, scrollWindowOptions],
  );
  const windowKey = windowState ? `${windowState.mode}:${windowState.anchorKey}` : "";

  const jumpTo = useCallback((date: Date) => {
    setSelectedDate(date);
    setMiniMonth(date);
    setVisibleDate(null);
    setFocus((prev) => ({ date, nonce: prev.nonce + 1 }));
    if (!scrollMode) return;
    setScrollWindowState((prev) => {
      const current = normalizeScrollWindowState(prev, scrollMode, date);
      const loaded = computeScrollWindow(current, scrollWindowOptions);
      return scrollWindowContains(loaded, scrollMode, date, scrollWindowOptions)
        ? current
        : freshScrollWindowState(scrollMode, date);
    });
  }, [setSelectedDate, scrollMode, scrollWindowOptions, setMiniMonth]);

  const extendScrollWindow = useCallback((side: "before" | "after") => {
    if (!scrollMode) return;
    setScrollWindowState((prev) => growScrollWindow(normalizeScrollWindowState(prev, scrollMode, focus.date), side));
  }, [scrollMode, focus.date]);
  const extendWindowStart = useCallback(() => extendScrollWindow("before"), [extendScrollWindow]);
  const extendWindowEnd = useCallback(() => extendScrollWindow("after"), [extendScrollWindow]);

  // The views report the day they show as the user scrolls; the title and
  // the mini calendar follow it. In Month and Agenda the selection stays.
  // Day and Week scroll sideways (a trackpad swipe, a horizontal wheel):
  // once that rests on a day the selection moves there as with the arrows,
  // so the address and the mini calendar's marked day follow and a reload
  // or Back comes back to it (pim-p3-9).
  const settleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handleVisibleDateChange = useCallback((date: Date) => {
    // Hidden for printing, a view scrolls on its own; the copy keeps the dates on screen.
    if (usePrintStore.getState().printing) return;
    setVisibleDate(date);
    setMiniMonth(date);
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
    settleTimerRef.current = null;
    if (normalizedViewMode !== "day" && normalizedViewMode !== "week") return;
    const mode = normalizedViewMode;
    settleTimerRef.current = setTimeout(() => {
      settleTimerRef.current = null;
      const offset = differenceInCalendarDays(useCalendarStore.getState().selectedDate, date);
      // In Week the selected day may stay where it is while it's on screen.
      if (mode === "day" ? offset === 0 : offset >= 0 && offset < 7) return;
      setSelectedDate(date);
    }, VISIBLE_DATE_SETTLE_MS);
  }, [normalizedViewMode, setSelectedDate, setMiniMonth]);
  useEffect(() => () => {
    if (settleTimerRef.current !== null) clearTimeout(settleTimerRef.current);
  }, []);
  useEffect(() => {
    setVisibleDate(null);
    if (normalizedViewMode !== "week") setVisibleSpan(null);
  }, [normalizedViewMode]);

  const scrollViewProps: ScrollWindowViewProps = {
    focus,
    rangeStart: scrollWindow?.start ?? focus.date,
    rangeEnd: scrollWindow?.end ?? focus.date,
    windowKey,
    onExtendStart: calendarFreeScroll && scrollWindow?.canExtendStart ? extendWindowStart : undefined,
    onExtendEnd: calendarFreeScroll && scrollWindow?.canExtendEnd ? extendWindowEnd : undefined,
    isLoading: isLoadingEvents,
    onVisibleDateChange: handleVisibleDateChange,
    onVisibleSpanChange: setVisibleSpan,
  };

  const dateRange = useMemo(() => {
    if (!scrollWindow) return null;
    return {
      start: format(scrollWindow.start, "yyyy-MM-dd'T'00:00:00"),
      end: format(scrollWindow.end, "yyyy-MM-dd'T'23:59:59"),
    };
  }, [scrollWindow]);

  return { weekStartsOn, visibleDate, visibleSpan, scrollWindow, jumpTo, scrollViewProps, dateRange };
}
