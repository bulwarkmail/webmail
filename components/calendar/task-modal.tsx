"use client";

import { useState, useEffect, useLayoutEffect, useCallback, useRef, useMemo, useId } from "react";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { useTranslations, useLocale } from "next-intl";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeField } from "@/components/ui/time-field";
import { IconButton } from "@/components/ui/icon-button";
import { X, Trash2, Bell, Flag, Repeat, Pencil, Subtask, Mail, ExternalLink, CalendarDue } from "@/components/icons";
import { taskLinkEntries } from "@/lib/task-links";
import { goInApp } from "@/lib/plugin-sandbox/page-navigation";
import { findParentTask, subtaskRelatedTo } from "@/lib/task-subtasks";
import { format, parseISO } from "date-fns";
import { RecurrenceEditor, buildRecurrenceSummary, isSimpleRecurrenceRule } from "./recurrence-editor";
import { createRecurrenceRule } from "@/lib/recurrence-rule";
import { displayNow } from "@/lib/timezone";

import type { CalendarTask, Calendar, CalendarEventAlert, CalendarRecurrenceRule } from "@/lib/jmap/types";
import { offsetToAlertUnit, withOwnAlertIds } from "@/lib/calendar-alerts";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { taskToView } from "@/lib/plugin-projection";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { useConfirmDialog } from "@/hooks/use-confirm-dialog";
import { taskTargets } from "@/lib/calendar-targets";
import { CalendarSelect } from "@/components/calendar/calendar-select";
import { useAccountStore } from "@/stores/account-store";
import { useTaskStore } from "@/stores/task-store";
import { defaultTaskList } from "@/components/calendar/task-list-view";

interface TaskModalProps {
  task?: CalendarTask | null;
  calendars: Calendar[];
  /** Resolving false keeps the form open (a plugin stopped the save). */
  onSave: (data: Partial<CalendarTask>) => void | boolean | Promise<void | boolean>;
  onDelete?: (id: string) => void;
  onClose: () => void;
  /** Told whether the form holds changes that aren't saved, so the page can ask before it drops them. */
  onDirtyChange?: (dirty: boolean) => void;
  isMobile?: boolean;
  /** Subscribed feeds are read-only: no tasks go there. */
  isSubscriptionCalendar?: (calendarId: string) => boolean;
  /** A new task is made as a subtask of this one, in its list (#1048). */
  parentTask?: CalendarTask | null;
  /** "Add subtask…" on a task being edited: opens a new task under it. */
  onAddSubtask?: (parent: CalendarTask) => void;
}

type PriorityLevel = "none" | "high" | "medium" | "low";
type AlertOption = "none" | "at_time" | "5" | "15" | "30" | "60" | "1440";
type RecurrenceOption = "none" | "daily" | "weekly" | "monthly" | "yearly" | "custom";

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

export function TaskModal({
  task,
  calendars,
  onSave,
  onDelete,
  onClose,
  onDirtyChange,
  isMobile = false,
  isSubscriptionCalendar,
  parentTask,
  onAddSubtask,
}: TaskModalProps) {
  const t = useTranslations("calendar");
  const tUx = useTranslations("ux_pim_calendar");
  const tP2 = useTranslations("ux_p2_pim_cal");
  const tCommon = useTranslations("common");
  const locale = useLocale();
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
  const tasks = useTaskStore((s) => s.tasks);
  const taskCalendarId = task ? Object.keys(task.calendarIds)[0] : undefined;
  const writableCalendars = useMemo(() => taskTargets(calendars, isSubscriptionCalendar, {
    holdingTasks: tasks.flatMap((x) => Object.keys(x.calendarIds ?? {})),
  }), [calendars, isSubscriptionCalendar, tasks]);
  // A new task goes to the first task-only list of the account on screen (pim-8).
  // A new subtask goes into its parent's list.
  const newParent = task ? null : parentTask ?? null;
  const parentCalendarId = newParent ? Object.keys(newParent.calendarIds ?? {})[0] : undefined;
  const defaultCalendarId = parentCalendarId ?? defaultTaskList(writableCalendars, activeLocalAccountId)?.id ?? calendars[0]?.id ?? "";
  // The task this one is a subtask of: the one it is made under, or the one its relatedTo names.
  const shownParent = useMemo(() => newParent ?? (task ? findParentTask(task, tasks) : null), [newParent, task, tasks]);

  const [title, setTitle] = useState(task?.title ?? "");
  const [description, setDescription] = useState(task?.description ?? "");
  const links = useMemo(() => taskLinkEntries(task, typeof window === "undefined" ? "" : window.location.origin), [task]);
  const [dueDate, setDueDate] = useState(task?.due ? format(parseISO(task.due), "yyyy-MM-dd") : "");
  const [dueTime, setDueTime] = useState(task?.due && !task.showWithoutTime ? format(parseISO(task.due), "HH:mm") : "");
  const [showTime, setShowTime] = useState(task?.due ? !task.showWithoutTime : false);
  const [priority, setPriority] = useState<PriorityLevel>(priorityToLevel(task?.priority ?? 0));
  const [progress, setProgress] = useState<CalendarTask["progress"]>(task?.progress ?? "needs-action");
  const [calendarId, setCalendarId] = useState(() => {
    if (task) return taskCalendarId ?? defaultCalendarId;
    return defaultCalendarId;
  });
  // A task already in a read-only calendar keeps it listed.
  const calendarOptions = calendars.filter((c) => c.id === calendarId || c.id === taskCalendarId || writableCalendars.includes(c));

  const [recurrence, setRecurrence] = useState<RecurrenceOption>(() => {
    if (!task?.recurrenceRules?.length) return "none";
    const rule = task.recurrenceRules[0];
    return isSimpleRecurrenceRule(rule) ? (rule.frequency as RecurrenceOption) : "custom";
  });
  const [customRule, setCustomRule] = useState<CalendarRecurrenceRule | null>(() => {
    if (!task?.recurrenceRules?.length) return null;
    const rule = task.recurrenceRules[0];
    return isSimpleRecurrenceRule(rule) ? null : rule;
  });
  const [recurrenceTouched, setRecurrenceTouched] = useState(false);
  const [showRecurrenceEditor, setShowRecurrenceEditor] = useState(false);
  const recurrenceBeforeCustomRef = useRef<RecurrenceOption>("none");

  const handleRecurrenceEditorSave = useCallback((rule: CalendarRecurrenceRule) => {
    setCustomRule(rule);
    setRecurrence("custom");
    setRecurrenceTouched(true);
    setShowRecurrenceEditor(false);
  }, []);

  const handleRecurrenceEditorCancel = useCallback(() => {
    setShowRecurrenceEditor(false);
    if (!customRule) {
      setRecurrence(recurrenceBeforeCustomRef.current);
    }
  }, [customRule]);

  const customRuleSummary = useMemo(
    () => (customRule ? buildRecurrenceSummary(customRule, t, locale) : null),
    [customRule, t, locale]
  );
  const [alertOption, setAlertOption] = useState<AlertOption>(() => {
    if (!task?.alerts) return "none";
    const first = Object.values(task.alerts)[0];
    if (!first || first.trigger["@type"] !== "OffsetTrigger") return "none";
    // Only the simple, non-positive offsets the control can represent.
    const parsed = offsetToAlertUnit(first.trigger.offset);
    if (!parsed) return "none";
    if (parsed.unit === "at_time") return "at_time";
    const minutes = parsed.value * { minutes: 1, hours: 60, days: 1440, weeks: 10080 }[parsed.unit];
    return [5, 15, 30, 60, 1440].includes(minutes) ? String(minutes) as AlertOption : "none";
  });
  // The control only shows the first alert (and only simple offset triggers),
  // so writing `alerts` back on every save silently dropped the others. Track
  // whether the user actually changed it and only patch alerts then. (#504)
  const [alertTouched, setAlertTouched] = useState(false);
  const [saving, setSaving] = useState(false);

  // A form with changes asks before X, Cancel or Escape drop them (R5).
  const formState = JSON.stringify({ title, description, dueDate, dueTime, showTime, priority, progress, calendarId, alertOption, recurrence, customRule });
  const [initialForm] = useState(formState);
  const isDirty = formState !== initialForm;
  useEffect(() => { onDirtyChange?.(isDirty); }, [isDirty, onDirtyChange]);
  useEffect(() => () => onDirtyChange?.(false), [onDirtyChange]);
  const { dialogProps: discardDialogProps, confirm: confirmDiscard } = useConfirmDialog();
  const askingRef = useRef(false);
  const requestClose = useCallback(() => {
    if (!isDirty) { onClose(); return; }
    if (askingRef.current) return;
    askingRef.current = true;
    void confirmDiscard({
      title: t("discard.title"),
      message: t("discard.message"),
      confirmText: t("discard.confirm"),
      cancelText: t("discard.keep"),
      variant: "destructive",
    }).then((ok) => {
      askingRef.current = false;
      if (ok) onClose();
    });
  }, [isDirty, onClose, confirmDiscard, t]);

  useEffect(() => {
    titleRef.current?.focus();
  }, []);

  const handleSave = useCallback(async () => {
    if (!title.trim()) return;
    setSaving(true);
    try {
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

      const data: Partial<CalendarTask> = {
        "@type": "Task",
        title: title.trim(),
        description: description.trim() || "",
        due,
        showWithoutTime,
        priority: levelToPriority(priority),
        progress,
        calendarIds: { [calendarId]: true },
      };
      // A task being edited keeps the relatedTo it has, also other apps' links.
      if (newParent) data.relatedTo = subtaskRelatedTo(newParent);

      // A series repeats from its due date, or from its start when it has
      // none; without either there is nothing to repeat from.
      if (recurrenceTouched && (due || task?.start)) {
        if (recurrence === "custom" && customRule) {
          data.recurrenceRules = [customRule];
        } else if (recurrence !== "none" && recurrence !== "custom") {
          data.recurrenceRules = [createRecurrenceRule(recurrence)];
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

      if (alertTouched) {
        // Merge into the existing map: the control edits the first alert
        // (the one it displayed) and leaves any others untouched. (#504)
        const merged: Record<string, CalendarEventAlert> = { ...(task?.alerts ?? {}) };
        const editedKey = Object.keys(merged)[0] ?? "default-alert";
        if (alertOption === "none") {
          delete merged[editedKey];
        } else {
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
      }

      if (isEdit && task) {
        data.id = task.id;
      }

      if ((await onSave(data)) === false) return;
      onClose();
    } finally {
      setSaving(false);
    }
  }, [title, description, dueDate, dueTime, showTime, priority, progress, calendarId, recurrence, customRule, recurrenceTouched, alertOption, alertTouched, isEdit, task, newParent, onSave, onClose]);
  const saveRef = useRef(handleSave);
  useLayoutEffect(() => {
    saveRef.current = handleSave;
  });

  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      requestClose();
    }
    if ((e.ctrlKey || e.metaKey) && e.key === "Enter") {
      e.preventDefault();
      // The due time field hands on its typed time on this Enter, and React
      // renders it in a microtask queued before this one: save after that,
      // not with the time from before it.
      queueMicrotask(() => void saveRef.current());
    }
  }, [requestClose]);

  const close = (
    <IconButton label={tCommon("close")} onClick={requestClose}>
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
      <div ref={setHeader} data-window-top-row="" className="flex items-center gap-2 px-4 py-3 border-b border-border">
        {closeFirst && close}
        <h2 id={`${id}-heading`} className="min-w-0 flex-1 text-sm font-semibold">
          {isEdit ? t("tasks.edit") : t("tasks.create")}
        </h2>
        {!closeFirst && close}
      </div>

      {/* Body */}
      <div className="flex-1 overflow-y-auto p-4 space-y-4">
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

        {/* Due Date */}
        <div className="space-y-2">
          <label htmlFor={`${id}-due`} id={`${id}-due-label`} className="text-xs font-medium text-muted-foreground flex items-center gap-1.5">
            <CalendarDue className="h-3.5 w-3.5" />
            {t("tasks.due_date")}
          </label>
          <div className="flex flex-wrap items-center gap-2">
            <input
              id={`${id}-due`}
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="rounded-md border border-input bg-background px-3 py-1.5 text-sm"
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
              <select
                id={`${id}-recurrence`}
                value={recurrence}
                onChange={(e) => {
                  const value = e.target.value as RecurrenceOption;
                  setRecurrenceTouched(true);
                  if (value === "custom") {
                    recurrenceBeforeCustomRef.current = recurrence;
                    setRecurrence("custom");
                    setShowRecurrenceEditor(true);
                  } else {
                    setRecurrence(value);
                    setShowRecurrenceEditor(false);
                  }
                }}
                className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
              >
                <option value="none">{t("recurrence.none")}</option>
                <option value="daily">{t("recurrence.daily")}</option>
                <option value="weekly">{t("recurrence.weekly")}</option>
                <option value="monthly">{t("recurrence.monthly")}</option>
                <option value="yearly">{t("recurrence.yearly")}</option>
                <option value="custom">{customRuleSummary || t("recurrence.custom")}</option>
              </select>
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
                    ? (showTime && dueTime ? `${dueDate}T${dueTime}:00` : `${dueDate}T00:00:00`)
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
        {calendarOptions.length > 1 && (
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
              className="rounded-md border border-input bg-background px-3 py-1.5 text-sm w-full"
            />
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

        {pluginTaskProps && <PluginSlot name="task-detail-section" className="w-full" extraProps={pluginTaskProps} />}
      </div>

      {/* Footer */}
      <div data-toast-avoid="bottom" className="flex items-center justify-between px-4 py-3 border-t border-border">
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
        <div className="flex items-center gap-2">
          <Button variant="outline" size="sm" onClick={requestClose}>
            {t("tasks.cancel")}
          </Button>
          <Button size="sm" onClick={handleSave} disabled={!title.trim() || saving}>
            {t("tasks.save")}
          </Button>
        </div>
      </div>
      <ConfirmDialog {...discardDialogProps} />
    </div>
  );
}
