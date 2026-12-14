"use client";

import { useMemo } from "react";
import { useSettingsStore } from "@/stores/settings-store";
import type { CalendarEvent } from "@/lib/jmap/types";
import { eventRowsByDay, buildTimedFullDayWeekSegments, buildWeekSegmentsRaw, packWeekSegments } from "@/lib/calendar-utils";
import { remapSegmentsToShownDays, resolveWorkingDays } from "@/lib/calendar-display-range";

export function useWeekDays(allDays: Date[]) {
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
  const columnsPerWeek = shownIndexByDay && workingDays ? workingDays.size : 7;
  return { days, shownIndexByDay, columnsPerWeek };
}

export function useAllDayLayout(
  events: CalendarEvent[], allDays: Date[], days: Date[], shownIndexByDay: number[] | null,
) {
  // Built over the consecutive days and then moved onto the drawn columns,
  // so an event across a hidden weekend still spans Friday to Monday.
  const allDaySegments = useMemo(() => {
    const segments = [
      ...buildWeekSegmentsRaw(events.filter((e) => e.showWithoutTime), allDays),
      ...buildTimedFullDayWeekSegments(events.filter((e) => !e.showWithoutTime), allDays),
    ];
    return packWeekSegments(shownIndexByDay ? remapSegmentsToShownDays(segments, shownIndexByDay) : segments);
  }, [events, allDays, shownIndexByDay]);

  // Tasks stack under the events of their own day rather than globally (#1107, #1270)
  const dayEventRows = useMemo(
    () => eventRowsByDay(allDaySegments, days.length),
    [days.length, allDaySegments],
  );
  return { allDaySegments, dayEventRows };
}
