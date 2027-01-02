"use client";

import { PANE_HEAD_CLASS, PANE_HEAD_TITLE_CLASS } from "@/components/ui/pane-head";
import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, useId, type ReactNode } from "react";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeField } from "@/components/ui/time-field";
import { DateField } from "@/components/ui/date-field";
import { Check, X, Trash2, Pencil, Repeat, Bell, Flag, Subtask, Mail, ExternalLink, CalendarDue } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { parseISO } from "date-fns";
import { formStart, formatDateInput, formatTimeInput } from "@/lib/calendar-event-form-values";
import type { Calendar, CalendarEventAlert, CalendarRecurrenceRule, CalendarTask } from "@/lib/jmap/types";
import { withOwnAlertIds, offsetToAlertUnit } from "@/lib/calendar-alerts";
import { RecurrenceEditor } from "./recurrence-editor";
import {
  displayNow,
  getEffectiveTimeZone,
  isValidTimeZone,
  moveLocalDateTime,
} from "@/lib/timezone";
import { taskDueDisplayDate } from "@/lib/calendar-tasks";
import { CalendarSelect } from "@/components/calendar/calendar-select";
import { useAccountStore } from "@/stores/account-store";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { taskLinkEntries } from "@/lib/task-links";
import { goInApp } from "@/lib/plugin-sandbox/page-navigation";
import { findParentTask, subtaskRelatedTo } from "@/lib/task-subtasks";
import { taskToView } from "@/lib/plugin-projection";
import { generateUUID } from "@/lib/uuid";
import { useWritableTaskLists } from "./use-writable-task-lists";
import { useTaskStore } from "@/stores/task-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { isInOtherAccount } from "@/stores/calendar/routing";
import { useSettingsStore } from "@/stores/settings-store";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { useDisplayDateFormatter } from "@/hooks/use-display-date-formatter";
import { isTaskReadOnly } from "@/lib/calendar-editability";
import { getDuplicateCalendar } from "@/stores/calendar/slices/calendar-list";
import { defaultTaskList, disambiguateCalendarLabel } from "@/lib/calendar-targets";
import { SeriesScopeField, useScopeSeen, useSeriesSaveLabel } from "@/components/calendar/series-scope";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { isRecurringTask } from "@/lib/calendar-task-scope";
import { cn } from "@/lib/cn";
import { useRecurrenceField, RecurrenceSelect, selectedRecurrenceRule, type RecurrenceOption } from "@/components/calendar/recurrence-field";

/** What a task editor held when it closed, for Undo (TaskModal's `restore`). */
export interface TaskFormDraft {
  fields: {
    title: string;
    description: string;
    dueDate: string;
    dueTime: string;
    showTime: boolean;
    priority: PriorityLevel;
    progress: CalendarTask["progress"];
    calendarId: string;
    alertOption: AlertOption;
    recurrence: RecurrenceOption;
    customRule: CalendarRecurrenceRule | null;
  };
  scope: RecurrenceEditScope;
  alertTouched: boolean;
  /** The custom repeat was open. */
  editingRule: boolean;
}

interface TaskModalProps {
  task?: CalendarTask | null;
  /** Default all-day due date when creating a task from a clicked calendar day. */
  defaultDueDate?: Date;
  /** Initial title when opening the form from quick add with no default own list. */
  defaultTitle?: string;
  calendars: Calendar[];
  /** Resolving false keeps the form open (a plugin stopped the save). `scope`: which occurrences of a recurring task it is for. */
  onSave: (data: Partial<CalendarTask>, scope?: RecurrenceEditScope) => void | boolean | Promise<void | boolean>;
  onDelete?: (id: string) => void;
  onClose: () => void;
  /** Asked in place of the button row, before the task is deleted. */
  question?: ReactNode;
  /** Told what the form holds while it has changes that aren't saved, else null, so the page can offer it back. */
  onDraftChange?: (draft: TaskFormDraft | null) => void;
  /** Opens the form with what it held when it was closed. */
  restore?: TaskFormDraft | null;
  isMobile?: boolean;
  /** Subscribed feeds are read-only: no tasks go there. */
  isSubscriptionCalendar?: (calendarId: string) => boolean;
  /** A new task is made as a subtask of this one, in its list (#1048). */
  parentTask?: CalendarTask | null;
  /** "Add subtask…" on a task being edited: opens a new task under it. */
  onAddSubtask?: (parent: CalendarTask) => void;
  /** Focus the title input on mount (disabled when syncing an already-open panel from the store). */
  autoFocus?: boolean;
}

type PriorityLevel = "none" | "high" | "medium" | "low";
type AlertOption = "none" | "at_time" | "5" | "15" | "30" | "60" | "1440";

function priorityToLevel(p: number): PriorityLevel {
  if (p >= 1 && p <= 4) return "high";
  if (p === 5) return "medium";
  if (p >= 6 && p <= 9) return "low";
  return "none";
}

/** Same LocalDateTime, where a bare date is its midnight. */
function sameLocalDateTime(a: string, b: string): boolean {
  const full = (s: string) => (s.length === 10 ? `${s}T00:00:00` : s);
  return full(a) === full(b);
}

function levelToPriority(l: PriorityLevel): number {
  switch (l) {
    case "high": return 1;
    case "medium": return 5;
    case "low": return 9;
    default: return 0;
  }
}

/** The control's option for an alert, or null for one it can't show: a fixed time, or another offset. */
function alertToOption(alert: CalendarEventAlert): AlertOption | null {
  if (alert.trigger["@type"] !== "OffsetTrigger") return null;
  // Only the simple, non-positive offsets the control can represent.
  const parsed = offsetToAlertUnit(alert.trigger.offset);
  if (!parsed) return null;
  if (parsed.unit === "at_time") return "at_time";
  const minutes = parsed.value * { minutes: 1, hours: 60, days: 1440, weeks: 10080 }[parsed.unit];
  return [5, 15, 30, 60, 1440].includes(minutes) ? String(minutes) as AlertOption : null;
}

/** The alert the control shows and edits: the task's first one it can show. */
function shownAlert(task: CalendarTask | null | undefined): { key: string; option: AlertOption } | null {
  for (const [key, alert] of Object.entries(task?.alerts ?? {})) {
    const option = alertToOption(alert);
    if (option) return { key, option };
  }
  return null;
}

function taskAlertPatch(task: CalendarTask | null | undefined, alertOption: AlertOption) {
  const data: Partial<CalendarTask> = {};
  // Merge into the existing map: the control edits the alert it displayed,
  // or adds one when it displayed none, and leaves any others untouched. (#504)
  const merged: Record<string, CalendarEventAlert> = { ...(task?.alerts ?? {}) };
  let editedKey = shownAlert(task)?.key;
  if (alertOption === "none") {
    if (!editedKey) return data;
    delete merged[editedKey];
  } else {
    editedKey ??= "default-alert" in merged ? generateUUID() : "default-alert";
    const offset = alertOption === "at_time" ? "PT0S" : `-PT${alertOption}M`;
    merged[editedKey] = {
      "@type": "Alert",
      // Before the task is due: RFC 8984 "end" of a Task is its due,
      // TRIGGER;RELATED=END in iCalendar. "start" leaves a client
      // without a reference when the task has no start.
      trigger: { "@type": "OffsetTrigger", offset, relativeTo: "end" },
      action: "display",
      acknowledged: null,
      relatedTo: null,
    };
  }
  // A task that uses its calendar's default alerts turns them off:
  // Stalwart 1.0 shows the defaults in `alerts` instead of the task's
  // own while they are on, and drops alerts under the default ids.
  const alerts = task?.useDefaultAlerts
    ? withOwnAlertIds(Object.values(merged), Object.keys(task.alerts ?? {}))
    : merged;
  if (task?.useDefaultAlerts) data.useDefaultAlerts = false;
  data.alerts = Object.keys(alerts).length > 0 ? alerts : null;
  return data;
}

function useTaskFields({
  task,
  defaultDueDate,
  defaultTitle,
  calendars,
  onSave,
  onDelete,
  onClose,
  question,
  onDraftChange,
  restore = null,
  isMobile = false,
  isSubscriptionCalendar,
  parentTask,
  onAddSubtask,
  autoFocus = true,
}: TaskModalProps) {
  const t = useTranslations("calendar");
  const tUx = useTranslations("ux_pim_calendar");
  const tP2 = useTranslations("ux_p2_pim_cal");
  const tCommon = useTranslations("common");
  // The header's close goes to its start when the window's own close is at its end.
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const closeFirst = useCloseBesideControls(header);
  const id = useId();
  const isEdit = !!task;
  const titleRef = useRef<HTMLInputElement>(null);
  // task-detail-section: the saved task, for an existing task only.
  const pluginTaskProps = useMemo(() => (task ? { task: taskToView(task) } : null), [task]);

  // The lists a task can go into: task lists only, never a calendar of
  // events or a read-only one (pim-p2-13). An account without one keeps
  // its default calendar, where its tasks already are.
  const activeLocalAccountId = useAccountStore((s) => s.activeAccountId);
  const savedAccounts = useAccountStore((s) => s.accounts);
  const tasks = useTaskStore((s) => s.tasks);
  const taskCalendarId = task ? Object.keys(task.calendarIds)[0] : undefined;
  const taskCalendar = taskCalendarId ? (calendars.find((c) => c.id === taskCalendarId) ?? getDuplicateCalendar(taskCalendarId)) : undefined;
  const isReadOnly = Boolean(
    isEdit && task && isTaskReadOnly(task, calendars, isSubscriptionCalendar, getDuplicateCalendar),
  );
  const writableCalendars = useWritableTaskLists(calendars, tasks, isSubscriptionCalendar);
  // A new task goes to the first writable own task list of the active login.
  // Never presets a shared list or another login's list; without one the
  // chooser stays on its placeholder until the user picks a list.
  const newParent = task ? null : parentTask ?? null;
  const parentCalendarId = newParent ? Object.keys(newParent.calendarIds ?? {})[0] : undefined;
  const defaultCalendarId = parentCalendarId ?? defaultTaskList(writableCalendars, activeLocalAccountId, isSubscriptionCalendar)?.id ?? "";
  // The task this one is a subtask of: the one it is made under, or the one its relatedTo names.
  const shownParent = useMemo(() => newParent ?? (task ? findParentTask(task, tasks) : null), [newParent, task, tasks]);

  const [title, setTitle] = useState(task?.title ?? defaultTitle ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const links = useMemo(() => taskLinkEntries(task, typeof window === "undefined" ? "" : window.location.origin), [task]);
  const [initialDue] = useState(() => {
    const display = task ? taskDueDisplayDate(task) : (defaultDueDate ?? null);
    return {
      date: display ? formatDateInput(display) : "",
      time: task && display && !task.showWithoutTime ? formatTimeInput(display) : "",
      showTime: task?.due ? !task.showWithoutTime : false,
      timeZone: getEffectiveTimeZone(),
    };
  });
  const [dueDate, setDueDate] = useState(initialDue.date);
  const [dueTime, setDueTime] = useState(initialDue.time);
  const [showTime, setShowTime] = useState(initialDue.showTime);
  const [priority, setPriority] = useState<PriorityLevel>(priorityToLevel(task?.priority ?? 0));
  const [progress, setProgress] = useState<CalendarTask["progress"]>(task?.progress ?? "needs-action");
  const [calendarId, setCalendarIdState] = useState(taskCalendarId ?? defaultCalendarId);
  const [listTouched, setListTouched] = useState(false);
  const [listError, setListError] = useState(false);
  const [listUnavailable, setListUnavailable] = useState(false);
  const setCalendarId = useCallback((nextId: string) => {
    setCalendarIdState(nextId);
    setListTouched(true);
    setListError(false);
    setListUnavailable(false);
  }, []);
  // Keep writable lists in their own-first order; an existing task in a read-only calendar keeps it listed.
  const calendarOptions = useMemo(() => {
    const opts = [...writableCalendars];
    if (isEdit && taskCalendarId && !opts.some((c) => c.id === taskCalendarId)) {
      const found = calendars.find((c) => c.id === taskCalendarId);
      if (found) opts.push(found);
    }
    return opts;
  }, [writableCalendars, isEdit, taskCalendarId, calendars]);

  // If the form opened before own calendars loaded and the user hasn't picked
  // a list yet, adopt the own default when it arrives without marking the
  // untouched form dirty. If a chosen or active list vanishes or loses write
  // access while the form is open, keep the List field visible on its
  // placeholder with a notice instead of switching silently to another list.
  useEffect(() => {
    if (!isEdit && !listTouched && !listUnavailable && !calendarId && defaultCalendarId) {
      setCalendarIdState(defaultCalendarId);
      setInitialForm((prev) => {
        const parsed = JSON.parse(prev) as TaskFormDraft["fields"];
        return parsed.calendarId === "" ? JSON.stringify({ ...parsed, calendarId: defaultCalendarId }) : prev;
      });
      setListError(false);
      return;
    }
    if (calendarId && !calendarOptions.some((c) => c.id === calendarId)) {
      setCalendarIdState("");
      setListUnavailable(true);
      setListError(false);
    }
  }, [isEdit, listTouched, listUnavailable, calendarId, defaultCalendarId, calendarOptions]);

  const recurrenceField = useRecurrenceField(task?.recurrenceRules?.[0]);
  const {
    recurrence, customRule, recurrenceTouched,
    showRecurrenceEditor, setShowRecurrenceEditor, handleRecurrenceEditorSave, handleRecurrenceEditorCancel,
    restoreRecurrence,
  } = recurrenceField;
  const [alertOption, setAlertOption] = useState<AlertOption>(() => shownAlert(task)?.option ?? "none");
  // The control only shows one alert (and only simple offset triggers),
  // so writing `alerts` back on every save silently dropped the others. Track
  // whether the user actually changed it and only patch alerts then. (#504)
  const [alertTouched, setAlertTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  // Which occurrences of a series Save changes. Moving to another list cannot
  // apply to a single occurrence, and moving to another account only to the
  // whole series.
  const [chosenScope, setScope] = useState<RecurrenceEditScope>("this");
  const accountClientsActiveId = useCalendarStore((s) => s.accountClientsActiveId);
  const disabledScopes = useMemo<RecurrenceEditScope[] | undefined>(() => {
    if (!task || calendarId === taskCalendarId) return undefined;
    return isInOtherAccount(task, { [calendarId]: true }, calendars, accountClientsActiveId)
      ? ["this", "this_and_future"]
      : ["this"];
  }, [task, calendarId, taskCalendarId, calendars, accountClientsActiveId]);
  const scope: RecurrenceEditScope = disabledScopes?.includes(chosenScope) ? "all" : chosenScope;
  // What the form holds against what it opened with. The page keeps it, for
  // the Undo of a close that drops it.
  const fields = useMemo<TaskFormDraft["fields"]>(
    () => ({ title, description, dueDate, dueTime, showTime, priority, progress, calendarId, alertOption, recurrence, customRule }),
    [title, description, dueDate, dueTime, showTime, priority, progress, calendarId, alertOption, recurrence, customRule],
  );
  const [initialForm, setInitialForm] = useState(() => JSON.stringify(fields));
  const isDirty = JSON.stringify(fields) !== initialForm;
  const draft = useMemo<TaskFormDraft | null>(
    () => (!isReadOnly && isDirty ? { fields, scope, alertTouched, editingRule: showRecurrenceEditor } : null),
    [isReadOnly, isDirty, fields, scope, alertTouched, showRecurrenceEditor],
  );
  useEffect(() => { onDraftChange?.(draft); }, [draft, onDraftChange]);
  useEffect(() => () => onDraftChange?.(null), [onDraftChange]);
  const repeats = !!task && isRecurringTask(task);

  // Opened again by Undo: over the fields it starts with, so they still say what is changed.
  const restoreRef = useRef(restore);
  useLayoutEffect(() => {
    const held = restoreRef.current;
    if (!held) return;
    const f = held.fields;
    setTitle(f.title); setDescription(f.description); setDueDate(f.dueDate); setDueTime(f.dueTime); setShowTime(f.showTime);
    setPriority(f.priority); setProgress(f.progress); setCalendarIdState(f.calendarId); setListTouched(!!f.calendarId); setListError(false); setListUnavailable(false);
    setAlertOption(f.alertOption); setAlertTouched(held.alertTouched);
    restoreRecurrence({ recurrence: f.recurrence, customRule: f.customRule, editing: held.editingRule });
    setScope(held.scope);
  }, [restoreRecurrence]);

  const autoFocusRef = useRef(autoFocus);
  useEffect(() => {
    if (autoFocusRef.current && !isReadOnly) titleRef.current?.focus();
  }, [isReadOnly]);

  return {
    task, calendars, savedAccounts, activeLocalAccountId, taskCalendar, isReadOnly,
    onSave, onDelete, onClose, isMobile, onAddSubtask, t, tUx, tP2, tCommon, setHeader,
    closeFirst, id, isEdit, titleRef, pluginTaskProps, writableCalendars, newParent, shownParent,
    title, setTitle, description, setDescription, links, initialDue, dueDate, setDueDate, dueTime, setDueTime,
    showTime, setShowTime, priority, setPriority, progress, setProgress, calendarId, setCalendarId, listError, setListError, listUnavailable,
    calendarOptions, taskCalendarId, recurrenceField, recurrence, customRule, recurrenceTouched,
    showRecurrenceEditor, setShowRecurrenceEditor, handleRecurrenceEditorSave,
    handleRecurrenceEditorCancel, alertOption, setAlertOption, alertTouched, setAlertTouched,
    saving, setSaving, onDraftChange, question, isDirty, repeats, scope, setScope, disabledScopes,
  };
}


type TaskForm = ReturnType<typeof useTaskFields>;

function taskChanges(form: TaskForm) {
  const {
    task, isEdit, newParent, title, description, initialDue, dueDate, dueTime, showTime, priority, progress,
    calendarId, recurrence, customRule, recurrenceTouched, alertOption, alertTouched,
  } = form;

  let due: string | null = null;
  let showWithoutTime = true;
  if (dueDate) {
    if (showTime && dueTime) {
      due = `${dueDate}T${dueTime}:00`;
      showWithoutTime = false;
    } else {
      due = dueDate;
      showWithoutTime = true;
    }
  }

  // Keep the original LocalDateTime when the due fields were not edited.
  // Otherwise translate the displayed wall clock back into the task's zone.
  const dueChanged =
    dueDate !== initialDue.date ||
    dueTime !== initialDue.time ||
    showTime !== initialDue.showTime;

  if (task && !dueChanged) {
    due = task.due ?? null;
    showWithoutTime = task.showWithoutTime;
  } else if (due && !showWithoutTime && isValidTimeZone(task?.timeZone)) {
    due = moveLocalDateTime(due, initialDue.timeZone, task.timeZone);
  }

  const data: Partial<CalendarTask> = {
    "@type": "Task",
    title: title.trim(),
    description: description.trim() || "",
    due,
    showWithoutTime,
    progress,
    calendarIds: { [calendarId]: true },
  };
  // The field has three levels for the nine a task can have: one that still
  // shows the task's own level keeps the exact value another app gave it.
  if (!task || priority !== priorityToLevel(task.priority ?? 0)) data.priority = levelToPriority(priority);
  // A task being edited keeps the relatedTo it has, also other apps' links.
  if (newParent) data.relatedTo = subtaskRelatedTo(newParent);

  // A series repeats from its due date, or from its start when it has
  // none; without either there is nothing to repeat from.
  if (recurrenceTouched && (due || task?.start)) {
    const rule = selectedRecurrenceRule(recurrence, customRule);
    if (rule) {
      data.recurrenceRules = [rule];
    } else if (recurrence === "none" && task?.recurrenceRules?.length) {
      data.recurrenceRules = null;
      // Done or moved occurrences belong to the series that goes away.
      if (task.recurrenceOverrides) data.recurrenceOverrides = null;
    }

    // An RRULE needs a DTSTART (RFC 5545). When making an existing task
    // that has no start recurring, anchor start at due.
    if (data.recurrenceRules?.length && !task?.start && due) {
      data.start = due;
    }
  }

  // A start anchored at the due date moves with it, so the task doesn't
  // come to span the days between them, or start after it is due.
  if (task?.start && task.due && due && data.start === undefined && sameLocalDateTime(task.start, task.due) && !sameLocalDateTime(due, task.due)) {
    data.start = due;
  }

  if (alertTouched) Object.assign(data, taskAlertPatch(task, alertOption));

  if (isEdit && task) {
    data.id = task.id;
  }
  return data;
}

function useTaskActions(form: TaskForm) {
  const {
    onSave, onClose, onDraftChange, title, setSaving, isDirty, repeats, scope, question,
    calendarId, calendarOptions, writableCalendars, isEdit, isReadOnly, taskCalendarId, setListError,
  } = form;

  const scoped = repeats && isDirty;
  const seen = useScopeSeen(scoped);
  // The shortcut can come again, or repeat, while a save is still running.
  const savingRef = useRef(false);
  const handleSave = async () => {
    if (isReadOnly || savingRef.current || question || !title.trim()) return;
    // Nothing to save, and nothing to say which occurrences it would be for.
    if (repeats && !isDirty) { onClose(); return; }
    const due = document.getElementById(`${form.id}-due`) as HTMLInputElement | null;
    if (due && !due.checkValidity()) {
      due.focus();
      return;
    }
    const canSaveToList = Boolean(
      calendarId
      && calendarOptions.some((c) => c.id === calendarId)
      && (writableCalendars.some((c) => c.id === calendarId) || (isEdit && calendarId === taskCalendarId)),
    );
    if (!canSaveToList) {
      setListError(true);
      document.getElementById(`${form.id}-calendar`)?.focus();
      return;
    }
    savingRef.current = true;
    setSaving(true);
    try {
      if ((await (repeats ? onSave(taskChanges(form), scope) : onSave(taskChanges(form)))) === false) return;
      onDraftChange?.(null);
      onClose();
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  const saveRef = useRef(handleSave);
  useLayoutEffect(() => {
    saveRef.current = handleSave;
  });

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
    }
    if (!isReadOnly && (e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      // The due time field hands on its typed time on this Enter, and React
      // renders it in a microtask queued before this one: save after that,
      // not with the time from before it.
      seen.press();
      queueMicrotask(() => { if (seen.counts()) void saveRef.current(); });
    }
  }, [isReadOnly, onClose, seen]);
  return { handleSave, handleKeyDown, scoped, seen };
}

function TaskDetails({ form }: { form: TaskForm }) {
  const {
    task, onAddSubtask, t, titleRef, writableCalendars, shownParent, title, setTitle, description,
    setDescription, links,
  } = form;
  return (
    <>
      {shownParent && (
        <p data-testid="task-parent" className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
          <Subtask className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
          <span className="truncate">{t("tasks.subtask_of", { title: shownParent.title || t("tasks.no_title") })}</span>
        </p>
      )}
      {/* Title */}
      <Input
        ref={titleRef}
        value={title}
        onChange={(e) => setTitle(e.target.value)}
        placeholder={t("tasks.title_placeholder")}
        aria-label={t("tasks.title_placeholder")}
        className="text-base font-medium"
      />

      {/* Description */}
      <textarea
        value={description}
        onChange={(e) => setDescription(e.target.value)}
        placeholder={t("tasks.description_placeholder")}
        aria-label={t("form.description")}
        rows={3}
        className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm ring-offset-background placeholder:text-muted-foreground focus-visible:outline-hidden resize-none"
      />

      {/* What the task links to: the message it was made from, a web page. */}
      {links.length > 0 && (
        <ul data-testid="task-links" className="space-y-1">
          {links.map((link) => (
            <li key={link.id} className="flex min-w-0 items-center gap-1.5 text-xs">
              {link.mailPath
                ? <Mail className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                : <ExternalLink className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />}
              <a
                href={link.href}
                {...(link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                onClick={link.mailPath ? (e) => { e.preventDefault(); goInApp(link.mailPath as string, link.href); } : undefined}
                className="truncate text-primary hover:underline underline-offset-2"
              >
                {link.label}
              </a>
            </li>
          ))}
        </ul>
      )}

      {task && onAddSubtask && writableCalendars.some((c) => task.calendarIds?.[c.id]) && (
        <Button variant="ghost" size="sm" className="-ms-2" onClick={() => onAddSubtask(task)} data-testid="task-add-subtask">
          <Subtask className="h-4 w-4 me-1" aria-hidden="true" />
          {t("tasks.add_subtask")}
        </Button>
      )}
    </>
  );
}

function TaskDates({ form }: { form: TaskForm }) {
  const {
    task, t, id, dueDate, setDueDate, dueTime, setDueTime, showTime, setShowTime, recurrenceField,
    recurrence, customRule, showRecurrenceEditor, setShowRecurrenceEditor,
    handleRecurrenceEditorSave, handleRecurrenceEditorCancel,
  } = form;
  return (
    <>
      {/* Due Date */}
      <div className="space-y-2">
        <label htmlFor={`${id}-due`} id={`${id}-due-label`} className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
          <CalendarDue className="h-3.5 w-3.5" />
          {t("tasks.due_date")}
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <DateField
            id={`${id}-due`}
            labelId={`${id}-due-label`}
            pickerLabel={t("tasks.due_date")}
            value={dueDate}
            onChange={setDueDate}
            className="w-[10.5rem]"
            inputClassName="py-1.5"
          />
          {dueDate && (
            <label className="flex items-center gap-1.5 text-xs text-muted-foreground cursor-pointer">
              <input
                type="checkbox"
                checked={showTime}
                onChange={(e) => {
                  setShowTime(e.target.checked);
                  // The field shows a time from the start, and that is the one saved.
                  if (e.target.checked && !dueTime) setDueTime("09:00");
                }}
                className="rounded"
              />
              {t("tasks.include_time")}
            </label>
          )}
          {showTime && (
            <TimeField
              aria-labelledby={`${id}-due-label`}
              value={dueTime}
              onChange={setDueTime}
              className="w-28 rounded-md border border-input bg-background px-3 py-1.5 text-sm"
            />
          )}
        </div>
      </div>

      {/* Recurrence: a series repeats from its due date (or a start another app set). */}
      {(dueDate || task?.start) && (
        <div className="space-y-2">
          <label htmlFor={`${id}-recurrence`} className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            <Repeat className="h-3.5 w-3.5" />
            {t("recurrence.title")}
          </label>
          <div className="flex items-center gap-2">
            <RecurrenceSelect
              id={`${id}-recurrence`}
              field={recurrenceField}
              className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
            />
            {recurrence === "custom" && !showRecurrenceEditor && (
              <button
                type="button"
                onClick={() => setShowRecurrenceEditor(true)}
                className="p-1.5 rounded-md text-muted-foreground hover:text-foreground hover:bg-muted transition-colors"
                aria-label={t("recurrence.edit_custom")}
              >
                <Pencil className="h-4 w-4" />
              </button>
            )}
          </div>
          {showRecurrenceEditor && (
            <RecurrenceEditor
              rule={customRule}
              eventStart={(() => {
                const from = dueDate
                  ? formStart(dueDate, dueTime, !(showTime && dueTime))
                  : task?.start;
                const d = from ? parseISO(from) : null;
                return d && !isNaN(d.getTime()) ? d : displayNow();
              })()}
              onSave={handleRecurrenceEditorSave}
              onCancel={handleRecurrenceEditorCancel}
            />
          )}
        </div>
      )}
    </>
  );
}

function TaskOptions({ form }: { form: TaskForm }) {
  const {
    t, tUx, tP2, id, priority, setPriority, progress, setProgress, calendarId, setCalendarId, listError, listUnavailable,
    calendars, calendarOptions, alertOption, setAlertOption, setAlertTouched,
  } = form;
  return (
    <>
      {/* Priority */}
      <div className="space-y-2">
        <label htmlFor={`${id}-priority`} className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
          <Flag className="h-3.5 w-3.5" />
          {t("tasks.priority")}
        </label>
        <select
          id={`${id}-priority`}
          value={priority}
          onChange={(e) => setPriority(e.target.value as PriorityLevel)}
          className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
        >
          <option value="none">{t("tasks.priority_none")}</option>
          <option value="high">{t("tasks.priority_high")}</option>
          <option value="medium">{t("tasks.priority_medium")}</option>
          <option value="low">{t("tasks.priority_low")}</option>
        </select>
      </div>

      {/* Progress */}
      <div className="space-y-2">
        <label htmlFor={`${id}-progress`} className="text-xs font-medium text-muted-foreground">
          {t("tasks.progress")}
        </label>
        <select
          id={`${id}-progress`}
          value={progress}
          onChange={(e) => setProgress(e.target.value as CalendarTask["progress"])}
          className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
        >
          {/* Plain words; the stored values stay the standard's (pim-19). */}
          <option value="needs-action">{tUx("task_status_not_started")}</option>
          <option value="in-process">{tUx("task_status_in_progress")}</option>
          <option value="completed">{t("tasks.progress_completed")}</option>
          <option value="cancelled">{t("tasks.progress_cancelled")}</option>
        </select>
      </div>

      {/* Calendar */}
      {/* Without a list, only once the calendars are here: until then nobody has to choose. */}
      {(calendarOptions.length > 1 || calendarOptions[0]?.isShared || (!calendarId && calendars.length > 0) || listError || listUnavailable) && (
        <div className="space-y-2">
          <label htmlFor={`${id}-calendar`} className="text-xs font-medium text-muted-foreground">
            {tP2("task_list_label")}
          </label>
          <CalendarSelect
            id={`${id}-calendar`}
            kind="task"
            calendars={calendarOptions}
            value={calendarId}
            onChange={setCalendarId}
            placeholder={!calendarId ? tP2("task_list_placeholder") : undefined}
            aria-invalid={(listError || listUnavailable) || undefined}
            className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
          />
          {(listUnavailable || listError) && (
            <p role="alert" className="text-xs text-destructive">
              {listUnavailable ? tP2("task_list_unavailable") : tP2("task_list_placeholder")}
            </p>
          )}
        </div>
      )}

      {/* Alert */}
      <div className="space-y-2">
        <label htmlFor={`${id}-alert`} className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
          <Bell className="h-3.5 w-3.5" />
          {t("tasks.alert")}
        </label>
        <select
          id={`${id}-alert`}
          value={alertOption}
          onChange={(e) => {
            setAlertOption(e.target.value as AlertOption);
            setAlertTouched(true);
          }}
          className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
        >
          <option value="none">{t("tasks.alert_none")}</option>
          <option value="at_time">{t("tasks.alert_at_time")}</option>
          <option value="5">{t("tasks.alert_5min")}</option>
          <option value="15">{t("tasks.alert_15min")}</option>
          <option value="30">{t("tasks.alert_30min")}</option>
          <option value="60">{t("tasks.alert_1hr")}</option>
          <option value="1440">{t("tasks.alert_1day")}</option>
        </select>
      </div>
    </>
  );
}

function TaskReadOnlyView({ form, onKeyDown }: { form: TaskForm; onKeyDown: (e: React.KeyboardEvent) => void }) {
  const {
    task, calendars, savedAccounts, activeLocalAccountId, taskCalendar, isMobile, t, tUx, tCommon,
    setHeader, closeFirst, id, pluginTaskProps, shownParent, links, priority, onClose,
  } = form;
  const paint = useCvdColor();
  const shownName = useCollectionNames();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const { dateTime: formatDate } = useDisplayDateFormatter();
  if (!task) return null;

  const color = paint(taskCalendar?.color || "#3b82f6");
  const listLabel = taskCalendar
    ? disambiguateCalendarLabel(taskCalendar, calendars, (c) => shownName.calendar(c as Calendar), savedAccounts, activeLocalAccountId)
    : null;
  const isCompleted = task.progress === "completed";
  const dueDisplay = taskDueDisplayDate(task);
  const dueLabel = dueDisplay
    ? (task.showWithoutTime
      ? formatDate(dueDisplay, { weekday: "short", month: "short", day: "numeric", year: "numeric" })
      : formatDate(dueDisplay, { weekday: "short", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", hour12: timeFormat === "12h" }))
    : null;
  const progressLabel = task.progress === "in-process"
    ? tUx("task_status_in_progress")
    : task.progress === "completed"
      ? t("tasks.progress_completed")
      : task.progress === "cancelled"
        ? t("tasks.progress_cancelled")
        : tUx("task_status_not_started");
  const priorityLabel = priority === "high"
    ? t("tasks.priority_high")
    : priority === "medium"
      ? t("tasks.priority_medium")
      : priority === "low"
        ? t("tasks.priority_low")
        : null;
  const close = (
    <IconButton label={tCommon("close")} onClick={onClose} className="flex-shrink-0 mt-0.5 text-muted-foreground">
      <X />
    </IconButton>
  );

  return (
    <div
      role={isMobile ? undefined : "dialog"}
      aria-labelledby={isMobile ? undefined : `${id}-heading`}
      className="flex flex-col h-full bg-background"
      onKeyDown={onKeyDown}
    >
      <div className="h-1 w-full flex-shrink-0" style={{ backgroundColor: color }} />

      <div ref={setHeader} data-window-top-row="" data-side-panel-head="" className={cn(PANE_HEAD_CLASS, "py-1")}>
        {closeFirst && close}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
            <h2 id={`${id}-heading`} className="text-lg font-semibold truncate" title={task.title || t("tasks.no_title")}>
              {task.title || t("tasks.no_title")}
            </h2>
          </div>
          {listLabel && (
            <p className="text-xs text-muted-foreground mt-0.5 ps-[18px]">{listLabel}</p>
          )}
        </div>
        {!closeFirst && close}
      </div>

      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
        {shownParent && (
          <p data-testid="task-parent" className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
            <Subtask className="h-3.5 w-3.5 flex-shrink-0" aria-hidden="true" />
            <span className="truncate">{t("tasks.subtask_of", { title: shownParent.title || t("tasks.no_title") })}</span>
          </p>
        )}

        <div className="flex items-center gap-2 text-sm">
          <span
            aria-hidden="true"
            className={cn(
              "w-4 h-4 rounded-full border-2 flex items-center justify-center flex-shrink-0",
              isCompleted ? "bg-success border-success text-success-foreground" : "border-muted-foreground/40",
            )}
          >
            {isCompleted && <Check className="h-2.5 w-2.5" />}
          </span>
          <span>{progressLabel}</span>
        </div>

        {dueLabel && (
          <div className="flex items-center gap-2 text-sm">
            <CalendarDue className="h-4 w-4 text-muted-foreground flex-shrink-0" aria-hidden="true" />
            <span>{dueLabel}</span>
          </div>
        )}

        {priorityLabel && (
          <div className="flex items-center gap-2 text-sm">
            <Flag className="h-4 w-4 text-muted-foreground flex-shrink-0" aria-hidden="true" />
            <span>{priorityLabel}</span>
          </div>
        )}

        {task.description && (
          <p className="text-sm whitespace-pre-wrap break-words text-foreground">{task.description}</p>
        )}

        {links.length > 0 && (
          <ul data-testid="task-links" className="space-y-1">
            {links.map((link) => (
              <li key={link.id} className="flex min-w-0 items-center gap-1.5 text-xs">
                {link.mailPath
                  ? <Mail className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />
                  : <ExternalLink className="h-3.5 w-3.5 flex-shrink-0 text-muted-foreground" aria-hidden="true" />}
                <a
                  href={link.href}
                  {...(link.external ? { target: "_blank", rel: "noopener noreferrer" } : {})}
                  onClick={link.mailPath ? (e) => { e.preventDefault(); goInApp(link.mailPath as string, link.href); } : undefined}
                  className="truncate text-primary hover:underline underline-offset-2"
                >
                  {link.label}
                </a>
              </li>
            ))}
          </ul>
        )}

        {pluginTaskProps && <PluginSlot name="task-detail-section" className="w-full" extraProps={pluginTaskProps} />}
      </div>
    </div>
  );
}

export function TaskModal(props: TaskModalProps) {
  useCornerInUse();
  const form = useTaskFields(props);
  const { handleSave, handleKeyDown, scoped, seen } = useTaskActions(form);
  const {
    task, onDelete, isMobile, t, tCommon, setHeader, closeFirst, id, isEdit, isReadOnly, pluginTaskProps, title,
    saving, onClose, question, scope, setScope, disabledScopes,
  } = form;
  const saveSeries = useSeriesSaveLabel("task", scope);

  if (isReadOnly && task) {
    return <TaskReadOnlyView form={form} onKeyDown={handleKeyDown} />;
  }
  const close = (
    <IconButton label={tCommon("close")} onClick={onClose}>
      <X />
    </IconButton>
  );

  return (
    // The desktop side panel is a dialog named by its title, like the event
    // editor; on a phone the full-screen wrapper around it is.
    <div
      role={isMobile ? undefined : "dialog"}
      aria-labelledby={isMobile ? undefined : `${id}-heading`}
      className="flex flex-col h-full bg-background"
      onKeyDown={handleKeyDown}
    >
      {/* Header */}
      <div ref={setHeader} data-window-top-row="" data-side-panel-head="" className={PANE_HEAD_CLASS}>
        {closeFirst && close}
        <h2 id={`${id}-heading`} className={PANE_HEAD_TITLE_CLASS}>
          {isEdit ? t("tasks.edit") : t("tasks.create")}
        </h2>
        {!closeFirst && close}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto px-6 py-5 space-y-4">
        <TaskDetails form={form} />
        <TaskDates form={form} />
        <TaskOptions form={form} />
        {pluginTaskProps && <PluginSlot name="task-detail-section" className="w-full" extraProps={pluginTaskProps} />}
      </div>

      {/* Footer */}
      <div data-toast-avoid="bottom" className={cn("px-6 py-4 border-t border-border", question && "hidden")}>
        {scoped && <SeriesScopeField ref={seen.ref} item="task" value={scope} onChange={setScope} disabledScopes={disabledScopes} className="mb-3" />}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            {isEdit && onDelete && task && (
              <Button
                variant="ghost"
                size="sm"
                className="text-destructive hover:text-destructive"
                onClick={() => onDelete(task.id)}
              >
                <Trash2 className="h-4 w-4 me-1" />
                {t("tasks.delete")}
              </Button>
            )}
          </div>
          <div className="ms-auto flex items-center gap-2">
            <Button variant="outline" size="sm" onClick={onClose}>
              {t("tasks.cancel")}
            </Button>
            <Button size="sm" onPointerDown={seen.press} onClick={() => { if (seen.counts()) void handleSave(); }} disabled={!title.trim() || saving}>
              {scoped ? saveSeries : t("tasks.save")}
            </Button>
          </div>
        </div>
      </div>
      {question}
    </div>
  );
}
