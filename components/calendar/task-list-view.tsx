"use client";

import { useEffect, useMemo, useId, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { parseISO, isBefore, isSameDay } from "date-fns";
import {
  displayNow,
  isDisplayToday,
  isDisplayTomorrow,
  getEffectiveTimeZone,
  resolveTimeZone,
  toDisplayDate,
} from "@/lib/timezone";
import { taskDueDisplayDate } from "@/lib/calendar-tasks";
import { isComposingKey } from "@/lib/composing-key";
import { Check, Flag, Plus, X, ListCheck, CalendarDue } from "@/components/icons";
import { cn } from "@/lib/cn";
import type { CalendarTask, Calendar } from "@/lib/jmap/types";
import type { TaskViewFilter } from "@/stores/task-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { parseTaskDue } from "@/lib/task-due-parser";
import { asListedTask } from "@/lib/calendar-tasks";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { TaskContextMenu, type TaskDueChoice } from "./task-context-menu";
import { nestTasks } from "@/lib/task-subtasks";

/** What a task's right-click menu can do, in the list and in the grids. */
export interface TaskMenuActions {
  onSelectTask: (task: CalendarTask) => void;
  onToggleComplete: (task: CalendarTask) => void;
  /** Right-click Delete and the Del key (pim-p3-10). */
  onDeleteTask?: (task: CalendarTask) => void;
  onSetDue?: (task: CalendarTask, choice: TaskDueChoice) => void;
  /** The lists a task can be moved to. */
  moveLists?: Calendar[];
  onMoveTask?: (task: CalendarTask, calendarId: string) => void;
  /** Right-click "Add subtask…" (#1048). */
  onAddSubtask?: (parent: CalendarTask) => void;
}

/** A task's menu for whatever shows tasks: spread `task(shown)` on each and draw `menu` once. `tasks` are the stored ones. */
export function useTaskMenu(tasks: CalendarTask[], { onSelectTask, onToggleComplete, onDeleteTask, onSetDue, moveLists, onMoveTask, onAddSubtask }: TaskMenuActions) {
  const menu = useContextMenu<CalendarTask>();
  const task = useMenuTarget(menu);
  const shown = menu.contextMenu.data;
  const raw = shown ? (tasks.find((x) => x.id === shown.id) ?? shown) : null;
  return {
    task,
    menu: shown && raw && (
      <TaskContextMenu
        task={shown}
        position={menu.contextMenu.position}
        isOpen={menu.contextMenu.isOpen}
        onClose={menu.closeContextMenu}
        menuRef={menu.menuRef}
        onOpen={() => onSelectTask(shown)}
        onToggleComplete={() => onToggleComplete(shown)}
        onSetDue={onSetDue ? (choice) => onSetDue(shown, choice) : undefined}
        lists={moveLists}
        onMoveTo={onMoveTask ? (calendarId) => onMoveTask(raw, calendarId) : undefined}
        onAddSubtask={onAddSubtask && (!moveLists || moveLists.some((list) => raw.calendarIds?.[list.id])) ? () => onAddSubtask(raw) : undefined}
        onDelete={onDeleteTask ? () => onDeleteTask(shown) : undefined}
      />
    ),
  };
}

interface TaskListViewProps extends TaskMenuActions {
  tasks: CalendarTask[];
  calendars: Calendar[];
  filter: TaskViewFilter;
  /** `due`: the date read from the end of the title (yyyy-MM-dd), or null. */
  onQuickCreate?: (title: string, due: string | null) => void;
  /** The row that asks something in place of the task. */
  asking?: { taskId: string; question: ReactNode; onGone: () => void } | null;
}

// A subtask's row starts further in, one step per level, up to four.
const DEPTH_INDENT = ["ps-4", "ps-10", "ps-16", "ps-[5.5rem]", "ps-28"];

/**
 * Where a new task goes (pim-8): the first task-only list, else the default
 * calendar, else the first one. `calendars` are the ones the user may write.
 * The user's own calendars of the active login come first: a colleague's
 * shared list or another login's is never picked over them.
 */
export function defaultTaskList(calendars: Calendar[], activeAccountId?: string | null): Calendar | undefined {
  const pick = (list: Calendar[]) => list.find((c) => c.isTasksOnly) ?? list.find((c) => c.isDefault) ?? list[0];
  // With several accounts every calendar names its login: the one on screen counts as the user's own (pim-p2-4).
  const own = (c: Calendar) => !c.isShared && (!c.localAccountId || (!!activeAccountId && c.localAccountId === activeAccountId));
  return pick(calendars.filter(own)) ?? pick(calendars);
}

/**
 * The task lists the tasks view offers (pim-1): every task-only calendar,
 * every calendar that holds a task and every calendar made to take tasks
 * (still empty, #1595), in the calendars' order.
 */
export function taskListsOf(calendars: Calendar[], tasks: CalendarTask[]): Calendar[] {
  const holding = new Set(tasks.flatMap((task) => Object.keys(task.calendarIds ?? {})));
  return calendars.filter((c) => c.isTasksOnly || c.takesTasks || holding.has(c.id));
}

/**
 * "Add a task…": reads a date at the end of the title (pim-24) and shows it
 * as a chip before the task is made; the chip's × keeps the words in the
 * title instead.
 */
function QuickAddTask({ onQuickCreate }: { onQuickCreate: (title: string, due: string | null) => void }) {
  const t = useTranslations("calendar");
  const tUx = useTranslations("ux_pim_calendar");
  const locale = useLocale();
  const { dateTime: formatDate } = useDisplayDateFormatter();
  const dueId = useId();
  const [title, setTitle] = useState("");
  // The text whose date the user turned down with the chip's ×.
  const [declined, setDeclined] = useState<string | null>(null);
  const parsed = useMemo(
    () => (title.trim() && title !== declined ? parseTaskDue(title, locale, displayNow()) : null),
    [title, declined, locale],
  );

  const submit = () => {
    const trimmed = title.trim();
    if (!trimmed) return;
    if (parsed) onQuickCreate(parsed.title, parsed.due);
    else onQuickCreate(trimmed, null);
    setTitle("");
    setDeclined(null);
  };

  return (
    <div className="px-4 py-2 border-b border-border">
      <div className="flex items-center gap-2">
        <Plus className="h-4 w-4 text-muted-foreground flex-shrink-0" />
        <input
          type="text"
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !isComposingKey(e) && title.trim()) submit();
          }}
          placeholder={t("tasks.quick_add_placeholder")}
          aria-label={t("tasks.quick_add_placeholder")}
          aria-describedby={parsed ? dueId : undefined}
          className="flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
        />
        {parsed && (
          <span
            id={dueId}
            data-testid="quick-task-due"
            className="flex flex-shrink-0 items-center gap-1 rounded-full bg-primary/10 ps-2 pe-0.5 py-0.5 text-xs text-primary"
          >
            <CalendarDue className="h-3 w-3" aria-hidden="true" />
            {tUx("quick_task_due", { date: formatDate(parseISO(parsed.due), { weekday: "short", month: "short", day: "numeric" }) })}
            <button
              type="button"
              onClick={() => setDeclined(title)}
              className="rounded-full p-0.5 hover:bg-primary/15"
              aria-label={tUx("quick_task_due_remove", { words: parsed.matched })}
              title={tUx("quick_task_due_remove", { words: parsed.matched })}
            >
              <X className="h-3 w-3" aria-hidden="true" />
            </button>
          </span>
        )}
      </div>
    </div>
  );
}

function getTaskPriorityIcon(priority: number) {
  if (priority >= 1 && priority <= 4) return <Flag className="h-3.5 w-3.5 shrink-0 text-red-600 dark:text-red-400" />;
  if (priority === 5) return <Flag className="h-3.5 w-3.5 shrink-0 text-amber-600 dark:text-amber-400" />;
  if (priority >= 6 && priority <= 9) return <Flag className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />;
  return null;
}

type FormatDate = ReturnType<typeof useDisplayDateFormatter>["dateTime"];

/** Done and cancelled tasks are never overdue (pim-p2-12); a task due today isn't yet. */
export function isTaskOverdue(
  task: Pick<CalendarTask, "due" | "progress" | "timeZone" | "showWithoutTime">,
  displayZone = getEffectiveTimeZone(),
): boolean {
  if (!task.due || task.progress === "completed" || task.progress === "cancelled") return false;
  const zone = resolveTimeZone(displayZone);
  const dueDate = taskDueDisplayDate(task, zone);
  const now = toDisplayDate(new Date(), zone);
  return dueDate !== null && isBefore(dueDate, now) && !isSameDay(dueDate, now);
}

export function getDueDateLabel(due: string, showWithoutTime: boolean, t: ReturnType<typeof useTranslations>, timeFormat: string, formatDate: FormatDate, done = false, timeZone?: CalendarTask["timeZone"]): { label: string; className: string } {
  const dueDate = taskDueDisplayDate({ due, showWithoutTime, timeZone: timeZone ?? null });
  if (!dueDate) return { label: "", className: "text-muted-foreground" };
  const overdue = !done && isBefore(dueDate, displayNow()) && !isDisplayToday(dueDate);

  // A finished task's date is a fact, not a warning: plain date, grey.
  if (done) {
    const formatted = showWithoutTime
      ? formatDate(dueDate, { month: "short", day: "numeric" })
      : formatDate(dueDate, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: timeFormat === "12h" });
    return { label: formatted, className: "text-muted-foreground" };
  }

  if (isDisplayToday(dueDate)) {
    return {
      label: t("tasks.due_today"),
      className: "text-primary",
    };
  }
  if (isDisplayTomorrow(dueDate)) {
    return {
      label: t("tasks.due_tomorrow"),
      className: "text-muted-foreground",
    };
  }
  if (overdue) {
    return {
      label: t("tasks.overdue"),
      className: "text-red-600 dark:text-red-400",
    };
  }

  // In the app's language, like every other date (R10).
  const formatted = showWithoutTime
    ? formatDate(dueDate, { month: "short", day: "numeric" })
    : formatDate(dueDate, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: timeFormat === "12h" });

  return {
    label: formatted,
    className: "text-muted-foreground",
  };
}

/**
 * The tasks the list shows, in its order: filtered by task list and status.
 * "All" is all of them. The lists are the tasks view's own (pim-1), not the
 * grid's calendar selection, which never holds a task-only list: a task
 * leaves the list only when the user unticks its list.
 */
export function filterTasksForList(
  tasks: CalendarTask[],
  hiddenTaskListIds: string[],
  filter: TaskViewFilter,
  displayZone = getEffectiveTimeZone(),
): CalendarTask[] {
  const hidden = new Set(hiddenTaskListIds);
  // A series is listed as its first open occurrence.
  let result = tasks.map(asListedTask).filter(task => {
    const calIds = Object.keys(task.calendarIds ?? {});
    return calIds.length === 0 || calIds.some(id => !hidden.has(id));
  });

  switch (filter) {
    case "pending":
      result = result.filter(task => {
        // A personal task without an explicit progress value still needs action.
        const progress = task.progress ?? "needs-action";
        return progress === "needs-action" || progress === "in-process";
      });
      break;
    case "completed":
      result = result.filter(task => task.progress === "completed");
      break;
    case "overdue":
      result = result.filter(task => isTaskOverdue(task, displayZone));
      break;
  }

  // Sort: overdue first, then by due date (no due date last), then by priority
  result.sort((a, b) => {
    // Completed tasks at the bottom
    if (a.progress === "completed" && b.progress !== "completed") return 1;
    if (a.progress !== "completed" && b.progress === "completed") return -1;

    // Tasks with due dates before those without
    if (a.due && !b.due) return -1;
    if (!a.due && b.due) return 1;
    if (a.due && b.due) {
      const dateCompare =
        (taskDueDisplayDate(a, displayZone)?.getTime() ?? Infinity) -
        (taskDueDisplayDate(b, displayZone)?.getTime() ?? Infinity);
      if (!Number.isNaN(dateCompare) && dateCompare !== 0) return dateCompare;
    }

    // Higher priority first (lower number = higher priority, but 0 = no priority goes last)
    const aPri = a.priority || 10;
    const bPri = b.priority || 10;
    return aPri - bPri;
  });

  return result;
}

export function TaskListView({
  tasks,
  calendars,
  filter,
  onSelectTask,
  onToggleComplete,
  onQuickCreate,
  onDeleteTask,
  onSetDue,
  moveLists,
  onMoveTask,
  onAddSubtask,
  asking,
}: TaskListViewProps) {
  const shownName = useCollectionNames();
  const t = useTranslations("calendar");
  const paint = useCvdColor();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const taskTimeZone = useSettingsStore((s) => s.timeZone);
  const hiddenTaskListIds = useCalendarStore((s) => s.hiddenTaskListIds);
  const { dateTime: formatDate } = useDisplayDateFormatter();

  const filteredTasks = useMemo(
    () => filterTasksForList(tasks, hiddenTaskListIds, filter, taskTimeZone),
    [tasks, hiddenTaskListIds, filter, taskTimeZone],
  );
  // Subtasks right under their parent (#1048).
  const rows = useMemo(() => nestTasks(filteredTasks), [filteredTasks]);

  const { task: menuTarget, menu: rowMenu } = useTaskMenu(tasks, { onSelectTask, onToggleComplete, onDeleteTask, onSetDue, moveLists, onMoveTask, onAddSubtask });

  // The task that asks has left the list (a filter, done tasks hidden, another view):
  // nobody can answer any more.
  const askingId = asking?.taskId ?? null;
  const askingListed = askingId === null || rows.some(({ task }) => task.id === askingId);
  const onGoneRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => { onGoneRef.current = asking?.onGone; });
  useEffect(() => { if (!askingListed) onGoneRef.current?.(); }, [askingListed]);
  useEffect(() => () => { onGoneRef.current?.(); }, []);

  // Del on a task (its row has the focus) asks to delete it.
  const handleRowKeyDown = (e: React.KeyboardEvent, task: CalendarTask) => {
    if (e.key !== "Delete" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !onDeleteTask) return;
    e.preventDefault();
    e.stopPropagation();
    onDeleteTask(task);
  };

  if (filteredTasks.length === 0) {
    return (
      <div className="flex flex-col flex-1">
        {onQuickCreate && <QuickAddTask onQuickCreate={onQuickCreate} />}
        <div className="flex flex-col items-center justify-center flex-1 text-muted-foreground py-12">
          <ListCheck className="h-12 w-12 mb-3 opacity-30" />
          <p className="text-sm">{t("tasks.no_tasks")}</p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex-1 overflow-y-auto max-md:pb-20">
      {onQuickCreate && <QuickAddTask onQuickCreate={onQuickCreate} />}
      <div className="divide-y divide-border">
        {rows.map(({ task, depth, parent }) => {
          const cal = calendars.find(c => task.calendarIds[c.id]);
          const question = asking?.taskId === task.id ? asking.question : null;
          const isCompleted = task.progress === "completed";
          const priorityIcon = getTaskPriorityIcon(task.priority);
          const dueDateInfo = task.due ? getDueDateLabel(task.due, task.showWithoutTime, t, timeFormat, formatDate, task.progress === "completed" || task.progress === "cancelled", task.timeZone) : null;

          return (
            <div key={task.id}>
              <div
                data-menu-row=""
                data-task-id={task.id}
                data-task-depth={depth}
                onClick={() => onSelectTask(task)}
                {...menuTarget(task)}
                onKeyDown={(e) => handleRowKeyDown(e, task)}
                className={cn(
                  "flex items-start gap-3 pe-4 py-3 cursor-pointer hover:bg-muted/50 transition-colors",
                  DEPTH_INDENT[Math.min(depth, DEPTH_INDENT.length - 1)],
                  question && "hidden",
                )}
              >
                {/* Checkbox */}
                <button
                  onClick={(e) => { e.stopPropagation(); onToggleComplete(task); }}
                  className={cn(
                    "mt-0.5 flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center transition-colors",
                    isCompleted
                      ? "bg-success border-success text-success-foreground"
                      : "border-muted-foreground/40 hover:border-primary"
                  )}
                  aria-label={isCompleted ? t("tasks.mark_incomplete") : t("tasks.mark_complete")}
                >
                  {isCompleted && <Check className="h-3 w-3" />}
                </button>

                {/* Content: a button, so Tab reaches the task and Enter opens it. */}
                <button
                  type="button"
                  onClick={(e) => { e.stopPropagation(); onSelectTask(task); }}
                  className="flex-1 min-w-0 text-start rounded-sm focus-visible:outline-hidden"
                >
                  {parent && <span className="sr-only">{t("tasks.subtask_of", { title: parent.title || t("tasks.no_title") })}</span>}
                  <span className="flex items-center gap-1.5">
                    <span className={cn(
                      "text-sm font-medium truncate",
                      isCompleted && "line-through text-muted-foreground"
                    )} title={task.title || t("tasks.no_title")}>
                      {task.title || t("tasks.no_title")}
                    </span>
                    {priorityIcon}
                  </span>

                  <span className="flex items-center gap-2 mt-0.5">
                    {dueDateInfo && (
                      <span className={cn("text-xs flex items-center gap-1", dueDateInfo.className)}>
                        <CalendarDue className="h-3 w-3" />
                        {dueDateInfo.label}
                      </span>
                    )}
                    {cal && (
                      <span className="text-xs text-muted-foreground flex items-center gap-1">
                        <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: paint(cal.color || "#3b82f6") }} />
                        {shownName.calendar(cal)}
                      </span>
                    )}
                  </span>
                </button>
              </div>
              {question}
            </div>
          );
        })}
      </div>
      {rowMenu}
    </div>
  );
}
