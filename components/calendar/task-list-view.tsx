"use client";

import { useCallback, useEffect, useMemo, useId, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { parseISO, isBefore } from "date-fns";
import {
  displayNow,
  isDisplayToday,
  isDisplayTomorrow,
} from "@/lib/timezone";
import { filterTasksForList, taskDueDisplayDate, taskSeriesId } from "@/lib/calendar-tasks";
import { isComposingKey } from "@/lib/composing-key";
import { Check, Flag, GripVertical, Plus, X, ListCheck, CalendarDue } from "@/components/icons";
import { cn } from "@/lib/cn";
import type { CalendarTask, Calendar } from "@/lib/jmap/types";
import { isTaskLoginUnreachable, useTaskStore, type TaskViewFilter } from "@/stores/task-store";
import { useSettingsStore } from "@/stores/settings-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useAuthStore } from "@/stores/auth-store";
import { useAccountStore } from "@/stores/account-store";
import { useOfflineStore } from "@/lib/offline/state";
import { useBrowserOnline } from "@/hooks/use-browser-online";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { defaultTaskList, disambiguateCalendarLabel } from "@/lib/calendar-targets";
export { defaultTaskList };
import { canCreateEventsIn } from "@/lib/calendar-editability";
import { parseTaskDue } from "@/lib/task-due-parser";
import { useContextMenu } from "@/hooks/use-context-menu";
import { useMenuTarget } from "@/hooks/use-menu-target";
import { TaskContextMenu, type TaskDueChoice } from "./task-context-menu";
import { nestTasks, type NestedTaskRow } from "@/lib/task-subtasks";
import { announce } from "@/lib/announce";
import {
  computeTaskOrderUpdatesForAnchor,
  edgeScrollStep,
  groupNestedTasksByList,
  isTaskReorderable,
  primaryTaskCalendarId,
  type TaskOrderDropAnchor,
  type TaskSortOrderUpdate,
} from "@/lib/task-order";

export interface TaskMenuOrderControl {
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
}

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
  /** Tasks in read-only calendars only offer Open in their context menu. */
  isReadOnly?: (task: CalendarTask) => boolean;
}

/** A task's menu for whatever shows tasks: spread `task(shown)` on each and draw `menu` once. `tasks` are the stored ones. */
export function useTaskMenu(
  tasks: CalendarTask[],
  { onSelectTask, onToggleComplete, onDeleteTask, onSetDue, moveLists, onMoveTask, onAddSubtask, isReadOnly }: TaskMenuActions,
  orderFor?: (task: CalendarTask) => TaskMenuOrderControl | null,
) {
  const menu = useContextMenu<CalendarTask>();
  const task = useMenuTarget(menu);
  const shown = menu.contextMenu.data;
  const raw = shown ? (tasks.find((x) => x.id === taskSeriesId(shown)) ?? shown) : null;
  const readOnly = shown ? Boolean(isReadOnly?.(raw ?? shown)) : false;
  const order = shown && !readOnly ? orderFor?.(shown) ?? null : null;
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
        onToggleComplete={readOnly ? undefined : () => onToggleComplete(shown)}
        onSetDue={!readOnly && onSetDue ? (choice) => onSetDue(shown, choice) : undefined}
        lists={readOnly ? undefined : moveLists}
        onMoveTo={!readOnly && onMoveTask ? (calendarId) => onMoveTask(raw, calendarId) : undefined}
        onAddSubtask={!readOnly && onAddSubtask && (!moveLists || moveLists.some((list) => raw.calendarIds?.[list.id])) ? () => onAddSubtask(raw) : undefined}
        onMoveUp={order?.onMoveUp}
        onMoveDown={order?.onMoveDown}
        canMoveUp={order?.canMoveUp}
        canMoveDown={order?.canMoveDown}
        onDelete={!readOnly && onDeleteTask ? () => onDeleteTask(shown) : undefined}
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
  /** Reorders tasks by writing their `X-APPLE-SORT-ORDER` updates (#2626). */
  onReorderTasks?: (updates: TaskSortOrderUpdate[]) => void;
  /** Client-side iCal subscriptions are read-only and never offer a drag handle. */
  isSubscriptionCalendar?: (calendarId: string) => boolean;
}

// A subtask's row starts further in, one step per level, up to four.
const DEPTH_INDENT = ["ps-4", "ps-10", "ps-16", "ps-[5.5rem]", "ps-28"];

/**
 * The task lists the tasks view shows in the sidebar: own task-only lists,
 * own calendars made to take tasks, and any calendar (own or shared) that
 * already holds a task, in the calendars' order. Empty shared calendars stay
 * out of the sidebar and are offered in the task form's List field instead.
 */
export function taskListsOf(calendars: Calendar[], tasks: CalendarTask[]): Calendar[] {
  const holding = new Set(tasks.flatMap((task) => Object.keys(task.calendarIds ?? {})));
  return calendars.filter((c) => (c.isShared ? holding.has(c.id) : (c.isTasksOnly || c.takesTasks || holding.has(c.id))));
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

interface DragState {
  taskId: string;
  groupKey: string;
  fromIndex: number;
  overIndex: number | null;
  active: boolean;
  startY: number;
  lastClientY: number;
  pointerId: number;
}

function siblingGroupKey(row: NestedTaskRow): string {
  return `${primaryTaskCalendarId(row.task)}\u0000${row.parent?.uid ?? ""}\u0000${row.task.progress === "completed" ? "done" : "open"}`;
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
  isReadOnly: isReadOnlyProp,
  asking,
  onReorderTasks,
  isSubscriptionCalendar,
}: TaskListViewProps) {
  const shownName = useCollectionNames();
  const t = useTranslations("calendar");
  const paint = useCvdColor();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const taskTimeZone = useSettingsStore((s) => s.timeZone);
  const taskSortOrder = useSettingsStore((s) => s.taskSortOrder);
  const hiddenTaskListIds = useCalendarStore((s) => s.hiddenTaskListIds);
  const browserOnline = useBrowserOnline();
  const activeClient = useAuthStore((s) => s.client);
  const serverUrl = useAuthStore((s) => s.serverUrl);
  const accountClients = useTaskStore((s) => s.accountClients);
  const savedAccounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const calendarLabelById = useMemo(
    () => new Map(
      calendars.map((cal) => [
        cal.id,
        disambiguateCalendarLabel(cal, calendars, (c) => shownName.calendar(c as Calendar), savedAccounts, activeAccountId),
      ]),
    ),
    [calendars, shownName, savedAccounts, activeAccountId],
  );
  const browserOffline = useOfflineStore((s) => s.browserOffline);
  const startedOffline = useOfflineStore((s) => s.startedOffline);
  const downServers = useOfflineStore((s) => s.downServers);
  const { dateTime: formatDate } = useDisplayDateFormatter();
  const listRef = useRef<HTMLDivElement>(null);

  const isTaskOffline = useCallback((task: CalendarTask): boolean => {
    if (!browserOnline) return true;
    return isTaskLoginUnreachable(
      task,
      { browserOffline, startedOffline, downServers },
      accountClients,
      activeClient,
      serverUrl,
      savedAccounts,
    );
  }, [browserOnline, browserOffline, startedOffline, downServers, accountClients, activeClient, serverUrl, savedAccounts]);

  const rawById = useMemo(() => new Map(tasks.map((item) => [item.id, item])), [tasks]);
  const calendarsById = useMemo(() => new Map(calendars.map((c) => [c.id, c])), [calendars]);

  const filteredTasks = useMemo(
    () => filterTasksForList(tasks, hiddenTaskListIds, filter, taskTimeZone, taskSortOrder),
    [tasks, hiddenTaskListIds, filter, taskTimeZone, taskSortOrder],
  );
  // Subtasks right under their parent (#1048).
  const rows = useMemo(() => nestTasks(filteredTasks), [filteredTasks]);

  // In "My order", multiple task lists show clean section headers so each
  // list's independent order is clear. Default sort stays one flat list.
  const { sections, showHeaders } = useMemo(() => {
    if (taskSortOrder === "manual") return groupNestedTasksByList(rows, calendars);
    return {
      sections: rows.length > 0 ? [{ calendarId: "", calendar: null, rows }] : [],
      showHeaders: false,
    };
  }, [rows, calendars, taskSortOrder]);

  // Full unfiltered task set in manual order so reordering in "Due date" view
  // or under a filter (Pending / Overdue / Completed) never discards an
  // existing manual order or renumbers visible tasks past hidden siblings.
  const { allGroups, canonicalGroupById } = useMemo(() => {
    const allManual = filterTasksForList(tasks, [], "all", taskTimeZone, "manual");
    const allNested = nestTasks(allManual);
    const groupsMap = new Map<string, CalendarTask[]>();
    const keyById = new Map<string, string>();
    for (const row of allNested) {
      const key = siblingGroupKey(row);
      keyById.set(row.task.id, key);
      const list = groupsMap.get(key);
      if (list) list.push(row.task);
      else groupsMap.set(key, [row.task]);
    }
    return { allGroups: groupsMap, canonicalGroupById: keyById };
  }, [tasks, taskTimeZone]);

  // Build visible sibling groups (same task list, same real parent, same
  // completion bucket) and track each task's descendant block so subtasks
  // visually move with their parent.
  const { groups, rowInfo, blockEndById, descendantsById } = useMemo(() => {
    const groupsMap = new Map<string, NestedTaskRow[]>();
    const infoMap = new Map<string, { groupKey: string; index: number }>();
    const blockEnd = new Map<string, string>();
    const descendants = new Map<string, Set<string>>();

    for (const section of sections) {
      for (let i = 0; i < section.rows.length; i++) {
        const row = section.rows[i];
        const key = canonicalGroupById.get(row.task.id) ?? siblingGroupKey(row);
        const list = groupsMap.get(key) ?? [];
        const idx = list.length;
        list.push(row);
        groupsMap.set(key, list);
        infoMap.set(row.task.id, { groupKey: key, index: idx });

        // Descendants immediately follow a parent with depth > row.depth.
        let lastId = row.task.id;
        const desc = new Set<string>([row.task.id]);
        for (let j = i + 1; j < section.rows.length && section.rows[j].depth > row.depth; j++) {
          lastId = section.rows[j].task.id;
          desc.add(lastId);
        }
        blockEnd.set(row.task.id, lastId);
        descendants.set(row.task.id, desc);
      }
    }
    return { groups: groupsMap, rowInfo: infoMap, blockEndById: blockEnd, descendantsById: descendants };
  }, [sections, canonicalGroupById]);

  const canReorderTask = useCallback((task: CalendarTask): boolean => {
    if (!onReorderTasks || isTaskOffline(task)) return false;
    const info = rowInfo.get(task.id);
    if (!info) return false;
    const siblings = groups.get(info.groupKey);
    if (!siblings || siblings.length < 2) return false;
    return isTaskReorderable(task, calendarsById, isSubscriptionCalendar);
  }, [onReorderTasks, isTaskOffline, rowInfo, groups, calendarsById, isSubscriptionCalendar]);

  const focusTaskButton = useCallback((taskId: string) => {
    const root = listRef.current;
    if (!root) return;
    for (const el of root.querySelectorAll<HTMLButtonElement>("[data-task-focus]")) {
      if (el.getAttribute("data-task-focus") === taskId) {
        el.focus();
        break;
      }
    }
  }, []);

  const moveTaskTo = useCallback((taskId: string, toIndex: number, keepFocus = false) => {
    if (!onReorderTasks) return;
    const info = rowInfo.get(taskId);
    if (!info) return;
    const siblings = groups.get(info.groupKey);
    if (!siblings || toIndex < 0 || toIndex >= siblings.length || toIndex === info.index) return;
    const movedRow = siblings[info.index];
    if (isTaskOffline(movedRow.task) || !isTaskReorderable(movedRow.task, calendarsById, isSubscriptionCalendar)) return;

    // Anchor on the task the user dropped behind (or before, when dropped at
    // the top of the visible list) and place the moved task there inside ALL
    // siblings in manual order.
    const visibleAfter = [...siblings];
    const [spliced] = visibleAfter.splice(info.index, 1);
    visibleAfter.splice(toIndex, 0, spliced);
    const anchor: TaskOrderDropAnchor = toIndex > 0
      ? { afterId: visibleAfter[toIndex - 1].task.id }
      : { beforeId: visibleAfter[1].task.id };

    const manualSiblings = (allGroups.get(info.groupKey) ?? siblings.map((r) => r.task))
      .map((item) => rawById.get(item.id) ?? item);
    const updates = computeTaskOrderUpdatesForAnchor(manualSiblings, taskId, anchor);

    if (updates.length === 0) {
      // Already in that spot in manual order; still switch from Due date view.
      if (taskSortOrder !== "manual") {
        useSettingsStore.getState().updateSetting("taskSortOrder", "manual");
      }
      return;
    }

    onReorderTasks(updates);
    announce(
      t("tasks.moved_position", {
        title: movedRow.task.title || t("tasks.no_title"),
        position: toIndex + 1,
        total: siblings.length,
      }),
      { key: "task-reorder" },
    );
    if (keepFocus) {
      requestAnimationFrame(() => focusTaskButton(taskId));
    }
  }, [onReorderTasks, rowInfo, groups, allGroups, calendarsById, isSubscriptionCalendar, isTaskOffline, rawById, taskSortOrder, t, focusTaskButton]);

  const orderControlFor = useCallback((task: CalendarTask): TaskMenuOrderControl | null => {
    if (!canReorderTask(task)) return null;
    const info = rowInfo.get(task.id);
    if (!info) return null;
    const siblings = groups.get(info.groupKey);
    if (!siblings || siblings.length < 2) return null;
    return {
      canMoveUp: info.index > 0,
      canMoveDown: info.index < siblings.length - 1,
      onMoveUp: () => moveTaskTo(task.id, info.index - 1, true),
      onMoveDown: () => moveTaskTo(task.id, info.index + 1, true),
    };
  }, [canReorderTask, rowInfo, groups, moveTaskTo]);

  const isTaskReadOnly = useCallback((task: CalendarTask): boolean => {
    if (isReadOnlyProp?.(task)) return true;
    return Object.keys(task.calendarIds ?? {}).some((id) => {
      if (!task.calendarIds[id]) return false;
      const cal = calendarsById.get(id);
      return !!cal && (cal.isCompany || !canCreateEventsIn(cal, isSubscriptionCalendar));
    });
  }, [isReadOnlyProp, calendarsById, isSubscriptionCalendar]);

  const { task: menuTarget, menu: rowMenu } = useTaskMenu(
    tasks,
    { onSelectTask, onToggleComplete, onDeleteTask, onSetDue, moveLists, onMoveTask, onAddSubtask, isReadOnly: isTaskReadOnly },
    orderControlFor,
  );

  // Pointer drag state (handle only, so scrolling/swiping on the row is unaffected).
  const [dragState, setDragState] = useState<DragState | null>(null);
  const dragRef = useRef<DragState | null>(null);

  const cancelDrag = useCallback(() => {
    dragRef.current = null;
    setDragState(null);
  }, []);

  // Cancel an active or pre-threshold pointer drag if the dragged task
  // disappears, becomes read-only/offline, or no longer has a sibling.
  useEffect(() => {
    const current = dragState ?? dragRef.current;
    if (!current) return;
    const info = rowInfo.get(current.taskId);
    const siblings = info ? groups.get(info.groupKey) : undefined;
    const draggedTask = rawById.get(current.taskId);
    if (!info || !siblings || siblings.length < 2 || !draggedTask || isTaskOffline(draggedTask)) {
      cancelDrag();
    }
  }, [dragState, rowInfo, groups, rawById, isTaskOffline, cancelDrag]);

  useEffect(() => () => {
    dragRef.current = null;
  }, []);

  useEffect(() => {
    if (!dragState?.active) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        cancelDrag();
      }
    };
    const onBlur = () => cancelDrag();
    window.addEventListener("keydown", onKeyDown);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("blur", onBlur);
    };
  }, [dragState?.active, cancelDrag]);

  const findRowElement = (taskId: string): HTMLElement | null => {
    const root = listRef.current;
    if (!root) return null;
    for (const el of root.querySelectorAll<HTMLElement>("[data-task-id]")) {
      if (el.getAttribute("data-task-id") === taskId) return el;
    }
    return null;
  };

  const resolveDropIndex = useCallback((groupKey: string, clientY: number): number | null => {
    const siblings = groups.get(groupKey);
    if (!siblings || siblings.length < 2) return null;
    const containerRect = listRef.current?.getBoundingClientRect();
    const hasContainerBox = !!containerRect && containerRect.height > 0;
    // Refuse drops well outside the visible scroll container (e.g. dragged onto the toolbar).
    if (hasContainerBox && (clientY < containerRect.top - 24 || clientY > containerRect.bottom + 24)) {
      return null;
    }

    const bands: Array<{ index: number; top: number; bottom: number }> = [];
    for (let i = 0; i < siblings.length; i++) {
      const id = siblings[i].task.id;
      const startEl = findRowElement(id);
      if (!startEl) continue;
      const endId = blockEndById.get(id) ?? id;
      const endEl = endId === id ? startEl : (findRowElement(endId) ?? startEl);
      const top = startEl.getBoundingClientRect().top;
      const bottom = endEl.getBoundingClientRect().bottom;
      if (hasContainerBox && (bottom <= containerRect.top || top >= containerRect.bottom)) continue;
      bands.push({ index: i, top, bottom });
    }
    if (bands.length === 0) return null;
    const minTop = hasContainerBox ? Math.max(bands[0].top, containerRect.top) : bands[0].top;
    const maxBottom = hasContainerBox ? Math.min(bands[bands.length - 1].bottom, containerRect.bottom) : bands[bands.length - 1].bottom;
    // Outside this list / sibling block (e.g. dragged over another list): refuse drop.
    if (clientY < minTop - 24 || clientY > maxBottom + 24) return null;
    for (const band of bands) {
      if (clientY <= band.bottom) return band.index;
    }
    return bands[bands.length - 1].index;
  }, [groups, blockEndById]);

  const handleDragPointerDown = (
    e: React.PointerEvent<HTMLButtonElement>,
    task: CalendarTask,
    groupKey: string,
    fromIndex: number,
  ) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    // Ignore a second finger / pointer while another drag is already under way.
    if (dragRef.current) return;
    e.stopPropagation();
    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // jsdom or synthetic pointer events may not have an active pointer id
    }
    const next: DragState = {
      taskId: task.id,
      groupKey,
      fromIndex,
      overIndex: null,
      active: e.pointerType !== "mouse",
      startY: e.clientY,
      lastClientY: e.clientY,
      pointerId: e.pointerId,
    };
    dragRef.current = next;
    if (next.active) setDragState(next);
  };

  const handleDragPointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== e.pointerId) return;
    current.lastClientY = e.clientY;
    const active = current.active || Math.abs(e.clientY - current.startY) >= 4;
    if (!active) return;
    const liveInfo = rowInfo.get(current.taskId);
    if (!liveInfo) {
      cancelDrag();
      return;
    }
    const overIndex = resolveDropIndex(liveInfo.groupKey, e.clientY);
    if (current.active === active && current.overIndex === overIndex && current.fromIndex === liveInfo.index && current.groupKey === liveInfo.groupKey) return;
    const next: DragState = { ...current, active, groupKey: liveInfo.groupKey, fromIndex: liveInfo.index, overIndex };
    dragRef.current = next;
    setDragState(next);
  };

  const handleDragPointerCancel = (e: React.PointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== e.pointerId) return;
    cancelDrag();
  };

  // Auto-scroll the task list when dragging near the top or bottom edge, and
  // keep the drop target in sync when scrolling with the wheel/trackpad.
  useEffect(() => {
    if (!dragState?.active) return;
    const scroller = listRef.current;
    const updateOverFromScroll = () => {
      const current = dragRef.current;
      if (!current?.active) return;
      const liveInfo = rowInfo.get(current.taskId);
      if (!liveInfo) {
        cancelDrag();
        return;
      }
      const overIndex = resolveDropIndex(liveInfo.groupKey, current.lastClientY);
      if (overIndex !== current.overIndex || liveInfo.index !== current.fromIndex || liveInfo.groupKey !== current.groupKey) {
        const next: DragState = { ...current, groupKey: liveInfo.groupKey, fromIndex: liveInfo.index, overIndex };
        dragRef.current = next;
        setDragState(next);
      }
    };
    scroller?.addEventListener("scroll", updateOverFromScroll, { passive: true });
    let frameId = 0;
    let lastTime = performance.now();
    const tick = (now: number) => {
      const current = dragRef.current;
      const el = listRef.current;
      if (!current?.active || !el) return;
      const dt = now - lastTime;
      lastTime = now;
      const rect = el.getBoundingClientRect();
      const delta = edgeScrollStep(current.lastClientY, rect.top, rect.bottom, dt);
      if (delta !== 0) {
        const prevTop = el.scrollTop;
        el.scrollTop = prevTop + delta;
        if (el.scrollTop !== prevTop) {
          updateOverFromScroll();
        }
      }
      frameId = requestAnimationFrame(tick);
    };
    frameId = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frameId);
      scroller?.removeEventListener("scroll", updateOverFromScroll);
    };
  }, [dragState?.active, rowInfo, resolveDropIndex, cancelDrag]);

  const handleDragPointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const current = dragRef.current;
    if (!current || current.pointerId !== e.pointerId) return;
    try {
      e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // ignore if not captured
    }
    dragRef.current = null;
    setDragState(null);
    if (!current.active) return;
    const liveInfo = rowInfo.get(current.taskId);
    if (!liveInfo) return;
    // Always resolve from the live pointer position and live row index so a
    // push or wheel scroll during the drag never drops at a stale slot.
    const overIndex = resolveDropIndex(liveInfo.groupKey, e.clientY);
    if (overIndex !== null && overIndex !== liveInfo.index) {
      moveTaskTo(current.taskId, overIndex);
    }
  };

  // The task that asks has left the list (a filter, done tasks hidden, another view):
  // nobody can answer any more.
  const askingId = asking?.taskId ?? null;
  const askingListed = askingId === null || rows.some(({ task }) => task.id === askingId);
  const onGoneRef = useRef<(() => void) | undefined>(undefined);
  useEffect(() => { onGoneRef.current = asking?.onGone; });
  useEffect(() => { if (!askingListed) onGoneRef.current?.(); }, [askingListed]);
  useEffect(() => () => { onGoneRef.current?.(); }, []);

  // Del deletes; Alt+Up / Alt+Down reorders the focused task within its list (#2626).
  const handleRowKeyDown = (e: React.KeyboardEvent, task: CalendarTask) => {
    if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      if (!canReorderTask(task)) return;
      const info = rowInfo.get(task.id);
      if (!info) return;
      const siblings = groups.get(info.groupKey);
      if (!siblings) return;
      const nextIndex = info.index + (e.key === "ArrowUp" ? -1 : 1);
      if (nextIndex < 0 || nextIndex >= siblings.length) return;
      e.preventDefault();
      e.stopPropagation();
      moveTaskTo(task.id, nextIndex, true);
      return;
    }
    if (e.key !== "Delete" || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || !onDeleteTask || isTaskReadOnly(task)) return;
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

  // Compute drop line marker (above or below a task row) while dragging, using
  // the dragged task's live index in case a push updated the list mid-drag.
  let dropTopId: string | null = null;
  let dropBottomId: string | null = null;
  const draggedIds = dragState?.active ? descendantsById.get(dragState.taskId) : undefined;
  const liveDraggedInfo = dragState?.active ? rowInfo.get(dragState.taskId) : undefined;
  if (dragState?.active && liveDraggedInfo && dragState.overIndex !== null && dragState.overIndex !== liveDraggedInfo.index) {
    const siblings = groups.get(liveDraggedInfo.groupKey);
    const targetRow = siblings?.[dragState.overIndex];
    if (targetRow && targetRow.task.id !== dragState.taskId) {
      if (liveDraggedInfo.index < dragState.overIndex) {
        dropBottomId = blockEndById.get(targetRow.task.id) ?? targetRow.task.id;
      } else {
        dropTopId = targetRow.task.id;
      }
    }
  }

  return (
    <div ref={listRef} className="flex-1 overflow-y-auto max-md:pb-20">
      {onQuickCreate && <QuickAddTask onQuickCreate={onQuickCreate} />}
      {sections.map((section) => (
        <div key={section.calendarId || "all"} data-task-list-section={section.calendarId || undefined}>
          {showHeaders && section.calendar && (
            <div className="flex items-center gap-2 px-4 pt-3 pb-1.5 text-xs font-medium text-muted-foreground border-b border-border">
              <span
                className="w-2 h-2 rounded-full flex-shrink-0"
                style={{ backgroundColor: paint(section.calendar.color || "#3b82f6") }}
              />
              <span className="truncate">{calendarLabelById.get(section.calendar.id) ?? shownName.calendar(section.calendar)}</span>
            </div>
          )}
          <div className="divide-y divide-border">
            {section.rows.map(({ task, depth, parent }) => {
              const cal = calendarsById.get(primaryTaskCalendarId(task));
              const readOnly = isTaskReadOnly(task);
              const question = asking?.taskId === task.id ? asking.question : null;
              const isCompleted = task.progress === "completed";
              const priorityIcon = getTaskPriorityIcon(task.priority);
              const dueDateInfo = task.due ? getDueDateLabel(task.due, task.showWithoutTime, t, timeFormat, formatDate, task.progress === "completed" || task.progress === "cancelled", task.timeZone) : null;
              const info = rowInfo.get(task.id);
              const reorderable = canReorderTask(task);
              const isDragged = !!draggedIds?.has(task.id);
              const showDropTop = dropTopId === task.id;
              const showDropBottom = dropBottomId === task.id;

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
                      "group flex items-start gap-3 pe-3 py-3 cursor-pointer hover:bg-muted/50 transition-colors",
                      DEPTH_INDENT[Math.min(depth, DEPTH_INDENT.length - 1)],
                      question && "hidden",
                      isDragged && "opacity-50",
                      showDropTop && "border-t-2 border-t-primary",
                      showDropBottom && "border-b-2 border-b-primary",
                    )}
                  >
                    {/* Checkbox */}
                    {readOnly ? (
                      <span
                        aria-hidden="true"
                        className={cn(
                          "mt-0.5 flex-shrink-0 w-5 h-5 rounded-full border-2 flex items-center justify-center",
                          isCompleted
                            ? "bg-success border-success text-success-foreground"
                            : "border-muted-foreground/30",
                        )}
                      >
                        {isCompleted && <Check className="h-3 w-3" />}
                      </span>
                    ) : (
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
                    )}

                    {/* Content: a button, so Tab reaches the task and Enter opens it. */}
                    <button
                      type="button"
                      data-task-focus={task.id}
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
                        {cal && !showHeaders && (
                          <span className="text-xs text-muted-foreground flex items-center gap-1">
                            <span className="w-2 h-2 rounded-full flex-shrink-0" style={{ backgroundColor: paint(cal.color || "#3b82f6") }} />
                            {calendarLabelById.get(cal.id) ?? shownName.calendar(cal)}
                          </span>
                        )}
                      </span>
                    </button>

                    {/* Drag handle: on hover/focus on desktop, always visible on touch. Hidden on read-only lists. */}
                    {reorderable && info && (
                      <button
                        type="button"
                        tabIndex={-1}
                        data-testid="task-drag-handle"
                        data-task-handle={task.id}
                        aria-label={t("tasks.drag_handle", { title: task.title || t("tasks.no_title") })}
                        onClick={(e) => e.stopPropagation()}
                        onTouchStart={(e) => e.stopPropagation()}
                        onContextMenu={(e) => { e.preventDefault(); e.stopPropagation(); }}
                        onPointerDown={(e) => handleDragPointerDown(e, task, info.groupKey, info.index)}
                        onPointerMove={handleDragPointerMove}
                        onPointerUp={handleDragPointerUp}
                        onPointerCancel={handleDragPointerCancel}
                        onLostPointerCapture={handleDragPointerCancel}
                        className={cn(
                          "flex-shrink-0 flex items-center justify-center w-7 h-7 rounded text-muted-foreground",
                          "touch-none cursor-grab active:cursor-grabbing select-none",
                          "opacity-0 group-hover:opacity-60 group-focus-within:opacity-60 hover:!opacity-100 [@media(pointer:coarse)]:opacity-60 transition-opacity",
                          dragState?.taskId === task.id && dragState.active && "opacity-100 cursor-grabbing",
                        )}
                      >
                        <GripVertical className="h-4 w-4" aria-hidden="true" />
                      </button>
                    )}
                  </div>
                  {question}
                </div>
              );
            })}
          </div>
        </div>
      ))}
      {rowMenu}
    </div>
  );
}
