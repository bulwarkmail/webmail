"use client";

import { useEffect, useCallback, useRef } from "react";
import { toast } from "@/stores/toast-store";
import { onOpenNewTask, onOpenTask } from "@/lib/plugin-sandbox/open-task";
import { dueFor, type TaskDueChoice } from "@/components/calendar/task-context-menu";
import { useIsTabInFront } from "@/hooks/use-pane-context";
import { isTaskLoginUnreachable, useTaskStore } from "@/stores/task-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useAuthStore } from "@/stores/auth-store";
import { currentStoreEpoch } from "@/lib/store-epoch";
import type { CalendarTask } from "@/lib/jmap/types";
import { getTaskSortOrder, primaryTaskCalendarId, type TaskSortOrderUpdate } from "@/lib/task-order";
import { isPartialTaskUpdateError } from "@/lib/jmap/calendars";
import { executeTaskScopeAction, isRecurringTask, type PendingTaskScopeAction } from "@/lib/calendar-task-scope";
import { debug } from "@/lib/debug";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { asListedTask, taskSeriesId } from "@/lib/calendar-tasks";
import type { useCalendarShell } from "@/components/calendar/use-calendar-shell";
import type { useCalendarData } from "@/components/calendar/use-calendar-data";
import type { useCalendarEditors, useCalendarOpenEditors } from "@/components/calendar/use-calendar-editors";

export function useCalendarTaskActions(
  { t, describeError, client }: ReturnType<typeof useCalendarShell>,
  { calendars, taskStore, toggleTaskCompleteFn }: ReturnType<typeof useCalendarData>,
  { setPendingScopeAction, setShowTaskModal, editTask, setEditTask, setDeleteAsk }: ReturnType<typeof useCalendarEditors>,
  { openCreateTaskModal, openEditTaskModal }: ReturnType<typeof useCalendarOpenEditors>,
) {
  const ownOnlyOption = useCallback((task?: Pick<CalendarTask, "calendarIds"> | null) => ({
    ownOnlyList: Boolean(
      task && (calendars ?? []).some((c) => task.calendarIds?.[c.id] && c.myRights?.mayWriteOwn === true && !c.myRights?.mayWriteAll),
    ),
  }), [calendars]);
  // A plugin drawing the task view opens a task in the editor
  // (api.ui.openTask), as a click in Bulwark's list does. Not in a tab behind another.
  const inFront = useIsTabInFront();
  useEffect(() => (!inFront ? undefined : onOpenTask((taskId) => {
    const task = useTaskStore.getState().tasks.find((t) => t.id === taskId);
    if (!task) return false;
    openEditTaskModal(asListedTask(task));
    return true;
  })), [inFront, openEditTaskModal]);
  useEffect(() => (!inFront ? undefined : onOpenNewTask((title) => {
    openCreateTaskModal(undefined, title);
    return true;
  })), [inFront, openCreateTaskModal]);

  const handleToggleTaskComplete = useCallback((task: CalendarTask) => {
    if (!client) return;
    // The checkbox shows the result; only a failure needs saying.
    toggleTaskCompleteFn(client, task).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error"), ownOnlyOption(task)));
    });
  }, [client, toggleTaskCompleteFn, describeError, t, ownOnlyOption]);

  /** Changes or deletes the part of a recurring task `scope` names, and says how it went. False when it wasn't done. */
  const changeTaskSeries = useCallback(async (scope: RecurrenceEditScope, action: PendingTaskScopeAction): Promise<boolean> => {
    if (!client) return false;
    const deletes = action.type === "delete_task";
    try {
      // false: a plugin stopped it and said why; keep the editor open.
      if (!(await executeTaskScopeAction(client, taskStore, action, scope))) return false;
      if (action.fromEditor) {
        setShowTaskModal(false);
        setEditTask(null);
      }
      toast.success(t(deletes ? "notifications.task_deleted" : "notifications.task_updated"));
      return true;
    } catch (error) {
      debug.error("Failed to execute task scope action:", error);
      toast.error(describeError(error, t(deletes ? "notifications.task_delete_error" : "notifications.task_save_error"), ownOnlyOption(action.task)));
      return false;
    }
  }, [client, taskStore, describeError, t, setShowTaskModal, setEditTask, ownOnlyOption]);

  // false: a plugin stopped it and said why, or the save failed: the task
  // form stays open with what was typed.
  const handleSaveTask = useCallback(async (data: Partial<import("@/lib/jmap/types").CalendarTask>, scope: RecurrenceEditScope = "this") => {
    if (!client) return false;
    if (editTask && isRecurringTask(editTask)) {
      return changeTaskSeries(scope, { type: "edit_task", task: editTask, updates: data, fromEditor: true });
    }
    let saved: boolean;
    try {
      saved = editTask
        ? await taskStore.updateTask(client, editTask.id, data)
        : (await taskStore.createTask(client, data)) !== null;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_save_error"), ownOnlyOption(editTask)));
      return false;
    }
    if (!saved) return false;
    toast.success(t(editTask ? "notifications.task_updated" : "notifications.task_created"));
    setShowTaskModal(false);
    setEditTask(null);
    return true;
  }, [
    client, editTask, taskStore, describeError, t, setShowTaskModal, setEditTask, changeTaskSeries, ownOnlyOption,
  ]);

  // A task delete can't be taken back, so it is asked first (R3): in the
  // editor's button row, or in the task's row for Del and the list's menu
  // (pim-p3-10). A chip in the grids has no room for it and opens the task.
  const askDeleteInTaskEditor = useCallback(() => {
    if (editTask) setDeleteAsk({ item: "task", task: editTask, at: "editor" });
  }, [editTask, setDeleteAsk]);
  const askDeleteTaskInRow = useCallback((task: CalendarTask) => {
    setDeleteAsk({ item: "task", task, at: "row" });
  }, [setDeleteAsk]);
  const askDeleteTaskFromGrid = useCallback((task: CalendarTask) => {
    openEditTaskModal(task);
    setDeleteAsk({ item: "task", task, at: "editor" });
  }, [openEditTaskModal, setDeleteAsk]);

  const deleteTask = useCallback(async (task: CalendarTask, scope: RecurrenceEditScope, fromEditor: boolean) => {
    if (!client) return;
    if (isRecurringTask(task)) {
      await changeTaskSeries(scope, { type: "delete_task", task, fromEditor });
      return;
    }
    try {
      // false: a plugin stopped it and said why.
      if (!(await taskStore.deleteTask(client, task.id))) return;
    } catch (error) {
      toast.error(describeError(error, t("notifications.task_delete_error"), ownOnlyOption(task)));
      return;
    }
    toast.success(t("notifications.task_deleted"));
    if (editTask?.id !== task.id) return;
    setShowTaskModal(false);
    setEditTask(null);
  }, [client, editTask, taskStore, describeError, t, setShowTaskModal, setEditTask, changeTaskSeries, ownOnlyOption]);

  const handleSetTaskDue = useCallback((task: CalendarTask, choice: TaskDueChoice) => {
    if (!client) return;
    if (isRecurringTask(task)) {
      if (choice === "none") return;
      setPendingScopeAction({ type: "edit_task", task, updates: dueFor(task, choice) });
      return;
    }
    taskStore.updateTask(client, task.id, dueFor(task, choice)).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error"), ownOnlyOption(task)));
    });
  }, [client, taskStore, describeError, t, setPendingScopeAction, ownOnlyOption]);

  const handleMoveTask = useCallback((task: CalendarTask, calendarId: string) => {
    if (!client) return;
    taskStore.updateTask(client, taskSeriesId(task), { calendarIds: { [calendarId]: true } }).catch((error: unknown) => {
      toast.error(describeError(error, t("notifications.task_update_error"), ownOnlyOption(task)));
    });
  }, [client, taskStore, describeError, t, ownOnlyOption]);

  const latestReorderActionRef = useRef(0);

  const handleReorderTasks = useCallback((updates: TaskSortOrderUpdate[]) => {
    if (!client || updates.length === 0) return;
    if (updates.some((u) => isTaskLoginUnreachable(u.task))) return;

    const epoch = currentStoreEpoch();
    const startedAuthClient = useAuthStore.getState().client;
    const isSameLogin = () => currentStoreEpoch() === epoch && useAuthStore.getState().client === startedAuthClient;
    const actionSeq = ++latestReorderActionRef.current;

    const settings = useSettingsStore.getState();
    const switchedSort = settings.taskSortOrder !== "manual";
    if (switchedSort) settings.updateSetting("taskSortOrder", "manual");

    const entries = updates.map((u) => ({
      id: u.task.id,
      beforeOrder: u.beforeOrder,
      afterOrder: u.afterOrder,
    }));

    void taskStore.reorderTasks(client, entries).then(() => {
      // Belongs to this login, and an older answer never replaces a newer notice.
      if (!isSameLogin() || latestReorderActionRef.current !== actionSeq) return;
      toast.success(t("notifications.task_reordered"), {
        group: "task-order",
        action: {
          label: t("notifications.undo"),
          onClick: () => {
            if (!isSameLogin()) return;
            if (updates.some((u) => isTaskLoginUnreachable(u.task))) return;
            const currentTasks = useTaskStore.getState().tasks;
            const undoEntries = updates.flatMap((u) => {
              const current = currentTasks.find((item) => item.id === u.task.id);
              if (!current) return [];
              // Skip tasks that moved to another list or were reordered elsewhere since.
              if (primaryTaskCalendarId(current) !== primaryTaskCalendarId(u.task)) return [];
              if (getTaskSortOrder(current) !== u.afterOrder) return [];
              return [{ id: current.id, beforeOrder: u.afterOrder, afterOrder: u.beforeOrder }];
            });
            if (undoEntries.length === 0) return;
            const undoActionSeq = ++latestReorderActionRef.current;
            if (switchedSort) useSettingsStore.getState().updateSetting("taskSortOrder", "default");
            void taskStore.reorderTasks(client, undoEntries).catch((error: unknown) => {
              if (!isSameLogin()) return;
              const partial = isPartialTaskUpdateError(error);
              if (switchedSort && !partial && latestReorderActionRef.current === undoActionSeq) {
                useSettingsStore.getState().updateSetting("taskSortOrder", "manual");
              }
              toast.error(describeError(error, t("notifications.task_order_error"), ownOnlyOption(updates[0]?.task)), { group: "task-order" });
              if (partial) void taskStore.fetchTasks(client);
            });
          },
        },
      });
    }).catch((error: unknown) => {
      if (!isSameLogin()) return;
      const partial = isPartialTaskUpdateError(error);
      const isLatest = latestReorderActionRef.current === actionSeq;
      if (switchedSort && !partial && isLatest) {
        useSettingsStore.getState().updateSetting("taskSortOrder", "default");
      }
      toast.error(describeError(error, t("notifications.task_order_error"), ownOnlyOption(updates[0]?.task)), { group: "task-order" });
      if (partial) void taskStore.fetchTasks(client);
    });
  }, [client, taskStore, describeError, t, ownOnlyOption]);

  return {
    handleToggleTaskComplete, handleSaveTask, changeTaskSeries, deleteTask, askDeleteInTaskEditor,
    askDeleteTaskInRow, askDeleteTaskFromGrid, handleSetTaskDue, handleMoveTask, handleReorderTasks,
  };
}
