"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { format } from "date-fns";
import { useBuiltInAppsShown } from "@/hooks/use-built-in-apps-shown";
import { asListedTask, taskDueDisplayDate } from "@/lib/calendar-tasks";
import type { CalendarTask } from "@/lib/jmap/types";
import { openPanelTask } from "@/lib/open-from-panel";
import { useAuthStore } from "@/stores/auth-store";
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
  const client = useAuthStore((s) => s.client);
  const tasks = useTaskStore((s) => s.tasks);
  const fetchTasks = useTaskStore((s) => s.fetchTasks);
  const failed = useTaskStore((s) => s.error !== null);
  const toggleTaskComplete = useTaskStore((s) => s.toggleTaskComplete);
  const { tasks: tasksApp } = useBuiltInAppsShown();

  useEffect(() => {
    if (client) void fetchTasks(client);
  }, [client, fetchTasks]);

  const rows = openTasks(tasks);
  if (rows.length === 0) {
    return <p className="px-2 py-1 text-sm text-muted-foreground">{t(failed ? "status.tasks_load_failed" : "tasks.no_tasks")}</p>;
  }
  return (
    <>
      {rows.map(({ task, due }) => (
        <div key={task.id} className="flex items-start gap-3 rounded-lg px-2 py-2 hover:bg-muted/50" data-mv-panel-task="" data-panel-task="">
          <button
            type="button"
            onClick={() => { if (client) toggleTaskComplete(client, task).catch(() => toast.error(t("notifications.task_update_error"))); }}
            className="mt-0.5 h-5 w-5 shrink-0 rounded-full border-2 border-muted-foreground/60 hover:border-primary"
            aria-label={t("tasks.mark_complete")}
            title={t("tasks.mark_complete")}
          />
          {/* By the id the calendar's own list has it under: a series, not the occurrence shown here. */}
          <button type="button" className="min-w-0 flex-1 text-start" onClick={() => {
            void openPanelTask(task.seriesId ?? task.id, tasksApp).then((opened) => { if (!opened) toast.error(t("status.tasks_load_failed")); });
          }}>
            <span className="block text-sm">{task.title || t("tasks.no_title")}</span>
            {due && <span className="block text-xs text-muted-foreground">{format(due, "PP")}</span>}
          </button>
        </div>
      ))}
    </>
  );
}
