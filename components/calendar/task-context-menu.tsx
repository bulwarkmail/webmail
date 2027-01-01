"use client";

import { Fragment } from "react";
import { useTranslations } from "next-intl";
import { addDays, format, nextMonday } from "date-fns";
import {
  ContextMenu,
  ContextMenuCheckItem,
  ContextMenuHeader,
  ContextMenuItem,
  ContextMenuSeparator,
  ContextMenuSubMenu,
} from "@/components/ui/context-menu";
import { ArrowDown, ArrowUp, Calendar as CalendarIcon, CalendarDue, CalendarX, Check, Eye, FolderInput, RotateCcw, Subtask, Sun, Trash2, CalendarDot, CalendarWeek } from "@/components/icons";
import {
  displayNow,
  getEffectiveTimeZone,
  isValidTimeZone,
  moveLocalDateTime,
} from "@/lib/timezone";
import { taskDueDisplayDate } from "@/lib/calendar-tasks";
import { isRecurringTask } from "@/lib/calendar-task-scope";
import type { Calendar, CalendarTask } from "@/lib/jmap/types";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { disambiguateCalendarLabel, groupTaskCalendars } from "@/lib/calendar-targets";
import { useAccountStore } from "@/stores/account-store";

/** What the menu's Due date items set: a day, or no date. */
export type TaskDueChoice = "today" | "tomorrow" | "next-week" | "none";

/**
 * The task's new `due` and `showWithoutTime` for a choice, from today in the display time
 * zone. A task with a time keeps its time on the new day.
 */
export function dueFor(task: Pick<CalendarTask, "due" | "showWithoutTime"> & Partial<Pick<CalendarTask, "timeZone">>, choice: TaskDueChoice, now: Date = displayNow()): Pick<CalendarTask, "due" | "showWithoutTime"> {
  if (choice === "none") return { due: null, showWithoutTime: task.showWithoutTime };
  const day = choice === "today" ? now : choice === "tomorrow" ? addDays(now, 1) : nextMonday(now);
  const date = format(day, "yyyy-MM-dd");
  if (task.due && !task.showWithoutTime) {
    const display = taskDueDisplayDate({
      ...task,
      timeZone: task.timeZone ?? null,
    });

    if (display) {
      const localDue = `${date}T${format(display, "HH:mm")}:00`;
      const due = isValidTimeZone(task.timeZone)
        ? moveLocalDateTime(localDue, getEffectiveTimeZone(), task.timeZone)
        : localDue;

      return { due, showWithoutTime: false };
    }
  }
  return { due: date, showWithoutTime: true };
}

interface TaskContextMenuProps {
  task: CalendarTask;
  position: { x: number; y: number };
  isOpen: boolean;
  onClose: () => void;
  menuRef: React.RefObject<HTMLDivElement | null>;
  onOpen: () => void;
  onToggleComplete?: () => void;
  onSetDue?: (choice: TaskDueChoice) => void;
  /** The lists the task can go to; the one it's in is marked. */
  lists?: Calendar[];
  onMoveTo?: (calendarId: string) => void;
  /** Opens a new task under this one (#1048). */
  onAddSubtask?: () => void;
  /** Reorder within the task's list (#2626). */
  onMoveUp?: () => void;
  onMoveDown?: () => void;
  canMoveUp?: boolean;
  canMoveDown?: boolean;
  onDelete?: () => void;
}

/**
 * A task's right-click menu (pim-p3-10), as events, contacts and files have: open it,
 * tick it off, give it a day, move it to another list, delete it (Del).
 */
export function TaskContextMenu({ task, position, isOpen, onClose, menuRef, onOpen, onToggleComplete, onSetDue, lists, onMoveTo, onAddSubtask, onMoveUp, onMoveDown, canMoveUp, canMoveDown, onDelete }: TaskContextMenuProps) {
  const t = useTranslations("calendar");
  const tPc = useTranslations("ux_p3_pim_pc");
  const shownName = useCollectionNames();
  const accounts = useAccountStore((s) => s.accounts);
  const activeAccountId = useAccountStore((s) => s.activeAccountId);
  const done = task.progress === "completed";
  const handle = (fn: () => void) => () => {
    fn();
    onClose();
  };
  const moveTargets = lists ?? [];
  const moveGroups = groupTaskCalendars(moveTargets, accounts, activeAccountId, t("my_calendars"));
  const listLabel = (list: Calendar) => disambiguateCalendarLabel(
    list,
    moveTargets,
    (c) => shownName.calendar(c as Calendar),
    accounts,
    activeAccountId,
  );

  return (
    <ContextMenu ref={menuRef} isOpen={isOpen} position={position} onClose={onClose} label={task.title || t("tasks.no_title")}>
      <ContextMenuItem icon={Eye} label={tPc("task_open")} onClick={handle(onOpen)} shortcut="Enter" />
      {onToggleComplete && <ContextMenuItem icon={done ? RotateCcw : Check} label={done ? t("tasks.mark_incomplete") : t("tasks.mark_complete")} onClick={handle(onToggleComplete)} testId="task-menu-toggle" />}
      {onAddSubtask && <ContextMenuItem icon={Subtask} label={t("tasks.add_subtask")} onClick={handle(onAddSubtask)} testId="task-menu-add-subtask" />}
      {onSetDue && (
        <ContextMenuSubMenu icon={CalendarDue} label={t("tasks.due_date")} testId="task-menu-due">
          <ContextMenuItem icon={CalendarDot} label={t("tasks.due_today")} onClick={handle(() => onSetDue("today"))} />
          <ContextMenuItem icon={Sun} label={t("tasks.due_tomorrow")} onClick={handle(() => onSetDue("tomorrow"))} />
          <ContextMenuItem icon={CalendarWeek} label={tPc("due_next_week")} onClick={handle(() => onSetDue("next-week"))} />
          {task.due && !isRecurringTask(task) && <ContextMenuItem icon={CalendarX} label={tPc("due_none")} onClick={handle(() => onSetDue("none"))} />}
          <ContextMenuSeparator />
          <ContextMenuItem icon={CalendarIcon} label={tPc("due_pick")} onClick={handle(onOpen)} />
        </ContextMenuSubMenu>
      )}
      {onMoveTo && moveTargets.length > 1 && (
        <ContextMenuSubMenu icon={FolderInput} label={tPc("move_to_list")} testId="task-menu-move">
          {moveGroups.map((group, groupIndex) => (
            <Fragment key={group.key}>
              {groupIndex > 0 && <ContextMenuSeparator />}
              {group.label !== null && <ContextMenuHeader>{group.label}</ContextMenuHeader>}
              {group.calendars.map((list) => (
                <ContextMenuCheckItem
                  key={list.id}
                  kind="radio"
                  label={listLabel(list)}
                  checked={!!task.calendarIds?.[list.id]}
                  onClick={handle(() => { if (!task.calendarIds?.[list.id]) onMoveTo(list.id); })}
                />
              ))}
            </Fragment>
          ))}
        </ContextMenuSubMenu>
      )}
      {(onMoveUp || onMoveDown) && (canMoveUp || canMoveDown) && (
        <>
          <ContextMenuSeparator />
          {onMoveUp && (
            <ContextMenuItem
              icon={ArrowUp}
              label={t("tasks.move_up")}
              shortcut="Alt+↑"
              disabled={!canMoveUp}
              onClick={handle(onMoveUp)}
              testId="task-menu-move-up"
            />
          )}
          {onMoveDown && (
            <ContextMenuItem
              icon={ArrowDown}
              label={t("tasks.move_down")}
              shortcut="Alt+↓"
              disabled={!canMoveDown}
              onClick={handle(onMoveDown)}
              testId="task-menu-move-down"
            />
          )}
        </>
      )}
      {onDelete && (
        <>
          <ContextMenuSeparator />
          <ContextMenuItem icon={Trash2} label={t("tasks.delete")} shortcut="Del" onClick={handle(onDelete)} destructive testId="task-menu-delete" />
        </>
      )}
    </ContextMenu>
  );
}
