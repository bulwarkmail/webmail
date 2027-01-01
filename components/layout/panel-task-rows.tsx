"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { useTaskMenu } from "@/components/calendar/task-list-view";
import { dueFor } from "@/components/calendar/task-context-menu";
import { isRecurringTask } from "@/lib/calendar-task-scope";
import { useBuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { canCreateEventsIn } from "@/lib/calendar-editability";
import { asListedTask, taskDueDisplayDate } from "@/lib/calendar-tasks";
import type { CalendarTask } from "@/lib/jmap/types";
import { openPanelTask } from "@/lib/open-from-panel";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useTaskStore } from "@/stores/task-store";
import { toast } from "@/stores/toast-store";

/** What is still open, by due date, the ones without one last. A series is listed as its first open occurrence. */
function openTasks(tasks: CalendarTask[]) {
  return tasks
    .map(asListedTask)
    .filter((task) => task.progress !== "completed" && task.progress !== "cancelled")
    .map((task) => ({ task, due: taskDueDisplayDate(task) }))
    .sort((a, b) => (a.due?.getTime() ?? Infinity) - (b.due?.getTime() ?? Infinity) || 0);
}

/** The open tasks in the side panel: a circle to tick each off, its name opens it. */
export function PanelTaskRows() {
  const t = useTranslations("calendar");
  const { dateTime } = useDisplayDateFormatter();
  const describeError = useCalendarErrorMessage();
  const client = useAuthStore((s) => s.client);
  const calendars = useCalendarStore((s) => s.calendars);
  const isSubscriptionCalendar = useCalendarStore((s) => s.isSubscriptionCalendar);
  const tasks = useTaskStore((s) => s.tasks);
  const fetchTasks = useTaskStore((s) => s.fetchTasks);
  const failed = useTaskStore((s) => s.error !== null);
  const toggleTaskComplete = useTaskStore((s) => s.toggleTaskComplete);
  const { tasks: tasksApp } = useBuiltInAppsShown();

  useEffect(() => {
    if (client) void fetchTasks(client);
  }, [client, fetchTasks]);

  const isReadOnly = (task: CalendarTask) => Object.keys(task.calendarIds ?? {}).some((id) => {
    if (!task.calendarIds[id]) return false;
    const cal = calendars.find((c) => c.id === id);
    return !!cal && (cal.isCompany || !canCreateEventsIn(cal, isSubscriptionCalendar));
  });
  const ownOnlyOption = (task: CalendarTask) => ({
    ownOnlyList: calendars.some((c) => task.calendarIds?.[c.id] && c.myRights?.mayWriteOwn === true && !c.myRights?.mayWriteAll),
  });

  const updateTask = useTaskStore((s) => s.updateTask);
  const updateFailed = (task: CalendarTask) => (error: unknown) => toast.error(describeError(error, t("notifications.task_update_error"), ownOnlyOption(task)));
  const toggle = (task: CalendarTask) => { if (client && !isReadOnly(task)) toggleTaskComplete(client, task).catch(updateFailed(task)); };
  // By the id the calendar's own list has it under: a series, not the occurrence shown here.
  const open = (task: CalendarTask) => {
    void openPanelTask(task.seriesId ?? task.id, tasksApp).then((opened) => { if (!opened) toast.error(t("status.tasks_load_failed")); });
  };
  const taskMenu = useTaskMenu(tasks, {
    onSelectTask: open,
    onToggleComplete: toggle,
    // A series asks which of its dates are meant: its editor does that.
    onSetDue: client ? (task, choice) => { if (isRecurringTask(task)) open(task); else updateTask(client, task.id, dueFor(task, choice)).catch(updateFailed(task)); } : undefined,
    isReadOnly,
  });

  const rows = openTasks(tasks);
  if (rows.length === 0) {
    return <p className="px-2 py-1 text-sm text-muted-foreground">{t(failed ? "status.tasks_load_failed" : "tasks.no_tasks")}</p>;
  }
  return (
    <>
      {rows.map(({ task, due }) => {
        const readOnly = isReadOnly(task);
        return (
          <div key={task.id} className="flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-muted/50" data-mv-panel-task="" data-panel-task="" data-menu-row="" {...taskMenu.task(task)}>
            {readOnly ? (
              <span aria-hidden="true" className="mt-0.5 h-5 w-5 shrink-0 rounded-full border-2 border-muted-foreground/40 opacity-60" />
            ) : (
              <button
                type="button"
                onClick={() => toggle(task)}
                className="mt-0.5 h-5 w-5 shrink-0 rounded-full border-2 border-muted-foreground/60 hover:border-primary"
                aria-label={t("tasks.mark_complete")}
                title={t("tasks.mark_complete")}
              />
            )}
            <button type="button" className="min-w-0 flex-1 text-start" onClick={() => open(task)}>
              <span className="block text-sm">{task.title || t("tasks.no_title")}</span>
              {due && <span className="block text-xs text-muted-foreground">{dateTime(due, { year: "numeric", month: "short", day: "numeric" })}</span>}
            </button>
          </div>
        );
      })}
      {taskMenu.menu}
    </>
  );
}
