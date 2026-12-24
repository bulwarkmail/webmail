"use client";

import { useEffect, useCallback } from "react";
import { toast } from "@/stores/toast-store";
import { onOpenTask } from "@/lib/plugin-sandbox/open-task";
import { dueFor, type TaskDueChoice } from "@/components/calendar/task-context-menu";
import { useIsTabInFront } from "@/hooks/use-pane-context";
import { useTaskStore } from "@/stores/task-store";
import type { CalendarTask } from "@/lib/jmap/types";
import { isRecurringTask } from "@/lib/calendar-task-scope";
import { asListedTask } from "@/lib/calendar-tasks";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";

export function useCalendarTaskActions(
  { t, describeError, client }: ReturnType<typeof useCalendarShell>,
  { taskStore, toggleTaskCompleteFn }: ReturnType<typeof useCalendarData>,
  { confirmAction, setPendingScopeAction, showTaskModal, setShowTaskModal, editTask,
    setEditTask }: ReturnType<typeof useCalendarEditors>,
  { openEditTaskModal }: ReturnType<typeof useCalendarOpenEditors>,
) {
  // A plugin drawing the task view opens a task in the editor
  // (api.ui.openTask), as a click in Bulwark's list does. Not in a tab behind another.
  const inFront = useIsTabInFront();
  useEffect(() => (!inFront ? undefined : onOpenTask((taskId) => {
    const task = useTaskStore.getState().tasks.find((t) => t.id === taskId);
    if (!task) return false;
    openEditTaskModal(asListedTask(task));
    return true;
  })), [inFront, openEditTaskModal]);

  const handleToggleTaskComplete = useCallback((task: CalendarTask) => {
    if (!client) return;
    // The checkbox shows the result; only a failure needs saying.
    toggleTaskCompleteFn(client, task).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error")));
    });
  }, [client, toggleTaskCompleteFn, describeError, t]);

  // false: a plugin stopped it and said why, or the save failed: the task
  // form stays open with what was typed.
  const handleSaveTask = useCallback(async (data: Partial<import("@/lib/jmap/types").CalendarTask>) => {
    if (!client) return false;
    if (editTask && isRecurringTask(editTask)) {
      setPendingScopeAction({ type: "edit_task", task: editTask, updates: data, fromEditor: true });
      return false;
    }
    let saved: boolean;
    try {
      saved = editTask
        ? await taskStore.updateTask(client, editTask.id, data)
        : (await taskStore.createTask(client, data)) !== null;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_save_error")));
      return false;
    }
    if (!saved) return false;
    toast.success(t(editTask ? "notifications.task_updated" : "notifications.task_created"));
    setShowTaskModal(false);
    setEditTask(null);
    return true;
  }, [
    client, editTask, taskStore, describeError, t, setShowTaskModal, setEditTask,
    setPendingScopeAction,
  ]);

  // A task delete can't be taken back: ask first (R3), then say how it went.
  const handleDeleteTask = useCallback(async (id: string) => {
    if (!client) return;
    const task = editTask?.id === id ? editTask : taskStore.tasks.find((x) => x.id === id);
    if (task && isRecurringTask(task)) {
      setPendingScopeAction({
        type: "delete_task",
        task,
        fromEditor: showTaskModal && editTask?.id === task.id,
      });
      return;
    }
    const ok = await confirmAction({
      title: t("delete_dialog.task_title"),
      message: t("delete_dialog.task_message", { title: task?.title || t("tasks.no_title") }),
      confirmText: t("delete_dialog.confirm"),
      variant: "destructive",
    });
    if (!ok) return;
    try {
      // false: a plugin stopped it and said why.
      if (!(await taskStore.deleteTask(client, id))) return;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_delete_error")));
      return;
    }
    toast.success(t("notifications.task_deleted"));
    setShowTaskModal(false);
    setEditTask(null);
  }, [
    client, editTask, showTaskModal, taskStore, confirmAction, describeError, t, setShowTaskModal,
    setEditTask, setPendingScopeAction,
  ]);

  // Del and the list's right-click Delete (pim-p3-10): at once, with Undo instead of a
  // question, as Mail does. Recurring tasks ask for the scope first so Del does not
  // silently wipe the whole series.
  const handleDeleteTaskWithUndo = useCallback(async (task: CalendarTask) => {
    if (!client) return;
    if (isRecurringTask(task)) {
      setPendingScopeAction({ type: "delete_task", task });
      return;
    }
    const raw = useTaskStore.getState().tasks.find((t) => t.id === task.id) ?? task;
    try {
      if (!(await taskStore.deleteTask(client, raw.id))) return;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_delete_error")));
      return;
    }
    const { id: _id, created: _c, updated: _u, localAccountId: _l, originalId: _o, accountId: _a, isShared: _s, progressUpdated: _p, seriesId: _sid, recurrenceId: _rid, ...kept } = raw;
    toast.success(t("notifications.task_deleted"), {
      action: {
        label: t("notifications.undo"),
        onClick: () => {
          void taskStore.createTask(client, kept).catch((error: unknown) => {
            toast.error(describeError(error, t("notifications.task_save_error")));
          });
        },
      },
    });
  }, [client, taskStore, describeError, t, setPendingScopeAction]);

  const handleSetTaskDue = useCallback((task: CalendarTask, choice: TaskDueChoice) => {
    if (!client) return;
    if (isRecurringTask(task)) {
      if (choice === "none") return;
      setPendingScopeAction({ type: "edit_task", task, updates: dueFor(task, choice) });
      return;
    }
    taskStore.updateTask(client, task.id, dueFor(task, choice)).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error")));
    });
  }, [client, taskStore, describeError, t, setPendingScopeAction]);

  const handleMoveTask = useCallback((task: CalendarTask, calendarId: string) => {
    if (!client) return;
    taskStore.updateTask(client, task.id, { calendarIds: { [calendarId]: true } }).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error")));
    });
  }, [client, taskStore, describeError, t]);

  return {
    handleToggleTaskComplete, handleSaveTask, handleDeleteTask, handleDeleteTaskWithUndo,
    handleSetTaskDue, handleMoveTask,
  };
}
