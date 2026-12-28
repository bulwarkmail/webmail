"use client";

import { useEffect, useCallback } from "react";
import { useTranslations } from "next-intl";
import {
  Upload,
  RefreshCw,
  Search,
  ListCheck,
  CalendarPlus,
  CalendarDot,
  Rss,
  Columns1,
  Columns3,
  LayoutGrid,
  LayoutList,
  type AppIcon,
} from "@/components/icons";
import type { CalendarViewMode } from "@/stores/calendar/types";
import { useSettingsStore } from "@/stores/settings-store";
import { calendarShortcutAction } from "@/lib/calendar-shortcuts";
import { isAppShortcutBlocked, isArrowKeyWidgetTarget } from "@/lib/keyboard";
import { isContextMenuOpen } from "@/components/ui/context-menu";
import { useRegisterCommands } from "@/lib/command-registry";
import { useAppCommands } from "@/lib/app-commands";
import { useDesktopCommands } from "@/lib/desktop/commands";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarViewMode } from "@/components/calendar/use-calendar-view-mode";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";
import type { useCalendarRefresh } from "@/components/calendar/use-calendar-loading";
import type { useCalendarNavigation } from "@/components/calendar/use-calendar-navigation";
import type { useCalendarLinks } from "@/components/calendar/use-calendar-links";
import type { useCalendarCreate } from "@/components/calendar/use-calendar-create";

export function useCalendarCommands(
  { tasksSurface, t, appName, demoMode, canSubscribe, isMobile }: ReturnType<typeof useCalendarShell>,
  { enableCalendarTasks }: ReturnType<typeof useCalendarData>,
  { normalizedViewMode, setViewMode }: ReturnType<typeof useCalendarViewMode>,
  { showEventModal, setShowImportModal, setSearchQuery, setMobileSearchOpen, searchInputRef,
    setShowSubscriptionModal, detailPinned, showTaskModal, setMobileReturnToMonth }: ReturnType<typeof useCalendarEditors>,
  { navigatePrev, navigateNext, goToToday }: ReturnType<typeof useCalendarNavigation>,
  { openCreateModal, openCreateTaskModal }: ReturnType<typeof useCalendarOpenEditors>,
  { inFront }: ReturnType<typeof useCalendarLinks>,
  { refreshCalendar }: ReturnType<typeof useCalendarRefresh>,
  { openCreateForView }: ReturnType<typeof useCalendarCreate>,
) {
  // `/` and the palette's "Search events" go to the search box.
  const openSearch = useCallback(() => {
    // A phone, or a row too narrow for the field: it opens in place of the row.
    if (isMobile || !searchInputRef.current) { setMobileSearchOpen(true); return; }
    searchInputRef.current?.focus();
    searchInputRef.current?.select();
  }, [isMobile, searchInputRef, setMobileSearchOpen]);
  // Moving the calendar (a view, a date) goes back to the grid.
  const leaveSearch = useCallback(() => {
    setSearchQuery("");
    setMobileSearchOpen(false);
  }, [setMobileSearchOpen, setSearchQuery]);

  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      // An open menu, popup or dialog owns the keyboard; a hover preview
      // doesn't, only a card the user opened.
      if (isAppShortcutBlocked(e)) return;
      if (isContextMenuOpen()) return;
      if (showEventModal || showTaskModal || detailPinned) return;
      if (!inFront) return;

      const action = calendarShortcutAction(e, useSettingsStore.getState().singleKeyShortcuts !== false);
      if (!action) return;
      // The Tasks app has no dates or views to switch: N makes a task.
      if (tasksSurface && action !== "new") return;
      // A slider, tabs or a menu keeps its own arrows.
      if ((action === "prev" || action === "next") && isArrowKeyWidgetTarget(e)) return;
      if (action !== "new" && action !== "search") leaveSearch();
      switch (action) {
        case "prev": e.preventDefault(); navigatePrev(); break;
        case "next": e.preventDefault(); navigateNext(); break;
        case "today": goToToday(); break;
        case "month": setViewMode("month"); break;
        case "week": setViewMode("week"); break;
        case "day": setViewMode("day"); break;
        case "agenda": setViewMode("agenda"); break;
        case "tasks": if (enableCalendarTasks) setViewMode("tasks"); break;
        // Kept from typing itself into the title field the editor focuses.
        case "new": e.preventDefault(); openCreateForView(); break;
        case "search": e.preventDefault(); openSearch(); break;
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [navigatePrev, navigateNext, goToToday, setViewMode, openCreateForView, openSearch, leaveSearch, showEventModal, showTaskModal, detailPinned, enableCalendarTasks, inFront, tasksSurface]);

  // The command palette's Calendar group, while this calendar is the one in
  // front (in the Pro shell: its focused tab).
  const tCommon = useTranslations("common");
  const tShell = useTranslations("shell");
  const paletteViews: { mode: CalendarViewMode; key: string; icon: AppIcon }[] = [
    { mode: "day", key: "d", icon: Columns1 },
    { mode: "week", key: "w", icon: Columns3 },
    { mode: "month", key: "m", icon: LayoutGrid },
    { mode: "agenda", key: "a", icon: LayoutList },
    { mode: "tasks", key: "k", icon: ListCheck },
  ];
  // File > New event and New task in the desktop app's menus, from any app.
  useAppCommands(tasksSurface ? {
    "new-task": () => { if (enableCalendarTasks) openCreateTaskModal(); },
  } : {
    "new-event": () => openCreateModal(),
    "new-task": () => { if (enableCalendarTasks) openCreateTaskModal(); },
    "import-calendar": () => { if (!demoMode) setShowImportModal(true); },
  }, tasksSurface ? inFront : true);
  // Its View menu's Day, Week, Month and Agenda, Go's Today and periods, and Edit > Search events.
  const viewFromMenu = (mode: CalendarViewMode) => () => { setMobileReturnToMonth(false); leaveSearch(); setViewMode(mode); };
  useDesktopCommands({
    "view.calendar.day": viewFromMenu("day"),
    "view.calendar.week": viewFromMenu("week"),
    "view.calendar.month": viewFromMenu("month"),
    "view.calendar.agenda": viewFromMenu("agenda"),
    "edit.search": openSearch,
    // Go > Today, Next period and Previous period: the toolbar's arrows and T.
    "go.today": () => { leaveSearch(); goToToday(); },
    "go.nextPeriod": () => { leaveSearch(); navigateNext(); },
    "go.previousPeriod": () => { leaveSearch(); navigatePrev(); },
  }, {
    "go.today": normalizedViewMode !== "tasks",
    "go.nextPeriod": normalizedViewMode !== "tasks",
    "go.previousPeriod": normalizedViewMode !== "tasks",
    "view.calendar.day": { enabled: true, checked: normalizedViewMode === "day" },
    "view.calendar.week": { enabled: true, checked: normalizedViewMode === "week" },
    "view.calendar.month": { enabled: true, checked: normalizedViewMode === "month" },
    "view.calendar.agenda": { enabled: true, checked: normalizedViewMode === "agenda" },
    "edit.search": normalizedViewMode !== "tasks",
    "file.newTask": enableCalendarTasks,
    "file.importCalendar": !demoMode && !tasksSurface,
  }, tasksSurface ? inFront : true);

  useRegisterCommands(appName, tasksSurface ? [
    { id: "new-task", label: t("events.new_task"), icon: ListCheck, shortcut: "n", run: openCreateTaskModal },
    { id: "refresh", label: tCommon("refresh"), icon: RefreshCw, shortcut: "F5", run: () => { void refreshCalendar(); } },
  ] : [
    { id: "new-event", label: t("events.new_event"), icon: CalendarPlus, shortcut: "n", run: () => openCreateModal() },
    { id: "new-task", label: t("events.new_task"), icon: ListCheck, run: openCreateTaskModal, when: () => enableCalendarTasks },
    { id: "search-events", label: t("search.title"), icon: Search, shortcut: "/", run: openSearch },
    { id: "today", label: t("events.go_to_today"), icon: CalendarDot, shortcut: "t", run: goToToday, when: () => normalizedViewMode !== "tasks" },
    ...paletteViews.map(({ mode, key, icon }) => ({
      id: `view-${mode}`,
      label: t(`commands.${mode}`),
      icon,
      shortcut: key,
      run: () => { setMobileReturnToMonth(false); leaveSearch(); setViewMode(mode); },
      when: () => mode !== normalizedViewMode && (mode !== "tasks" || enableCalendarTasks),
    })),
    { id: "import", label: t("toolbar.import"), icon: Upload, run: () => setShowImportModal(true), when: () => !demoMode },
    { id: "subscribe", label: t("toolbar.subscribe"), icon: Rss, run: () => setShowSubscriptionModal(true), when: () => canSubscribe },
    { id: "refresh", label: tCommon("refresh"), icon: RefreshCw, shortcut: "F5", run: () => { void refreshCalendar(); } },
  ], inFront);

  return { leaveSearch, tShell };
}
