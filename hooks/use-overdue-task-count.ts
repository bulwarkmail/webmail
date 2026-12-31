"use client";

import { useMemo } from "react";
import { isTaskOverdue } from "@/components/calendar/task-list-view";
import { asListedTask } from "@/lib/calendar-tasks";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTaskStore } from "@/stores/task-store";

/**
 * Incomplete tasks past their due date, in the calendars the Tasks view shows:
 * every calendar except the task lists the user unticked. A series counts as
 * its first open occurrence, the way the task list counts it. Zero when none
 * are overdue, so the rail draws no badge.
 */
export function useOverdueTaskCount(): number {
  const tasks = useTaskStore((s) => s.tasks);
  const hiddenTaskListIds = useCalendarStore((s) => s.hiddenTaskListIds);
  const timeZone = useSettingsStore((s) => s.timeZone);
  return useMemo(() => {
    const hidden = new Set(hiddenTaskListIds);
    return tasks
      .map(asListedTask)
      .filter((task) => {
        const calendars = Object.keys(task.calendarIds ?? {});
        return calendars.length === 0 || calendars.some((id) => !hidden.has(id));
      })
      .filter((task) => isTaskOverdue(task, timeZone))
      .length;
  }, [tasks, hiddenTaskListIds, timeZone]);
}
