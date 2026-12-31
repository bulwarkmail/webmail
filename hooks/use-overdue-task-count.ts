"use client";

import { useEffect, useMemo } from "react";
import { isTaskOverdue } from "@/components/calendar/task-list-view";
import { asListedTask } from "@/lib/calendar-tasks";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useTaskStore } from "@/stores/task-store";

/**
 * Incomplete tasks past their due date, in the calendars the Tasks view shows:
 * every calendar except the task lists the user unticked. A series counts as
 * its first open occurrence, the way the task list counts it. Zero when none
 * are overdue, so the rail draws no badge.
 *
 * Fetches tasks when `enabled` and a client is present so the count is
 * populated right after sign-in without waiting for the Tasks view to open.
 */
export function useOverdueTaskCount(enabled = true): number {
  const client = useAuthStore((s) => s.client);
  const fetchTasks = useTaskStore((s) => s.fetchTasks);
  const tasks = useTaskStore((s) => s.tasks);
  const hiddenTaskListIds = useCalendarStore((s) => s.hiddenTaskListIds);
  const timeZone = useSettingsStore((s) => s.timeZone);

  useEffect(() => {
    if (enabled && client) void fetchTasks(client);
  }, [enabled, client, fetchTasks]);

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
