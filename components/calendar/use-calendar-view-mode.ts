"use client";

import { readStored, writeStored, type StoredFormat } from "@/hooks/use-persisted-state";
import { useEffect, useCallback, useRef } from "react";
import { useCalendarStore, isCalendarViewMode } from "@/stores/calendar-store";
import type { CalendarViewMode } from "@/stores/calendar/types";
import { isTeamView } from "@/lib/team-availability";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";

/** Where a phone keeps the view picked on it (this device only). */
export const PHONE_VIEW_KEY = "calendar-phone-view";

/** A view name as stored; anything else reads as nothing stored. */
const phoneViewFormat: StoredFormat<CalendarViewMode | null> = {
  parse: (raw) => (isCalendarViewMode(raw) ? raw : undefined),
  serialize: (mode) => mode,
};

/** The view a phone opens on: the one last picked there, else Agenda. */
function readPhoneView(tasksAppOn: boolean): CalendarViewMode {
  const stored = readStored(PHONE_VIEW_KEY, null, phoneViewFormat);
  return stored && !(stored === "tasks" && tasksAppOn) ? stored : "agenda";
}

export function useCalendarViewMode(
  { tasksSurface, linkSegments, router, isMobile, client }: ReturnType<typeof useCalendarShell>,
  { viewMode, storeSetViewMode, showViewMode, enableCalendarTasks, showTasksApp,
    tasksPolicyEnabled }: ReturnType<typeof useCalendarData>,
) {
  const tasksAppOn = enableCalendarTasks && showTasksApp && tasksPolicyEnabled;
  const storedViewMode = isCalendarViewMode(viewMode) ? viewMode : "month";
  // The Team view needs free/busy from the server (#1878).
  const teamViewAvailable = !!client?.supportsAvailability?.() && !!client.getPrincipalsAvailability;
  const normalizedViewMode: CalendarViewMode = tasksSurface
    ? "tasks"
    : (tasksAppOn && storedViewMode === "tasks") || (!teamViewAvailable && isTeamView(storedViewMode))
      ? "month"
      : storedViewMode;
  // A view picked here: the calendar's views stay in the calendar, the task
  // list opens in the Tasks app while that has its own icon.
  const setViewMode = useCallback((mode: CalendarViewMode) => {
    if (tasksSurface) {
      if (mode === "tasks") return;
      storeSetViewMode(mode);
      router.push("/calendar");
      return;
    }
    if (mode === "tasks" && tasksAppOn) {
      router.push("/tasks");
      return;
    }
    // A phone keeps its own view, on this device: the desktop's stays.
    if (isMobile) {
      writeStored(PHONE_VIEW_KEY, mode, phoneViewFormat);
      showViewMode(mode);
      return;
    }
    storeSetViewMode(mode);
  }, [tasksSurface, tasksAppOn, storeSetViewMode, showViewMode, router, isMobile]);

  // Phones open on the week strip and the list (Agenda), or on the view
  // last picked on this phone; a link that names a view wins. Back at
  // desktop width the desktop's view returns.
  const phoneViewShown = useRef(false);
  const desktopViewRef = useRef<CalendarViewMode | null>(null);
  useEffect(() => {
    if (tasksSurface) return;
    if (isMobile && !phoneViewShown.current) {
      phoneViewShown.current = true;
      desktopViewRef.current = useCalendarStore.getState().viewMode;
      const linked = linkSegments?.[0];
      if (linked && isCalendarViewMode(linked)) return;
      showViewMode(readPhoneView(tasksAppOn));
    } else if (!isMobile && phoneViewShown.current) {
      phoneViewShown.current = false;
      if (desktopViewRef.current) showViewMode(desktopViewRef.current);
    }
  }, [isMobile, tasksSurface, linkSegments, showViewMode, tasksAppOn]);

  return { tasksAppOn, teamViewAvailable, normalizedViewMode, setViewMode };
}
