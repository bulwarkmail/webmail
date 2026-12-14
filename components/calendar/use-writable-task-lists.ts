"use client";

import { useMemo } from "react";
import type { Calendar, CalendarTask } from "@/lib/jmap/types";
import { taskTargets } from "@/lib/calendar-targets";

// Existing tasks identify calendars that can hold tasks even when the
// server does not advertise a task list (#1595).
export function useWritableTaskLists(
  calendars: Calendar[],
  tasks: CalendarTask[],
  isSubscriptionCalendar?: (id: string) => boolean,
) {
  return useMemo(() => taskTargets(calendars, isSubscriptionCalendar, {
    holdingTasks: tasks.flatMap((task) => Object.keys(task.calendarIds ?? {})),
  }), [calendars, isSubscriptionCalendar, tasks]);
}
