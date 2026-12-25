import { format, parseISO } from "date-fns";
import type { CalendarTask } from "@/lib/jmap/types";
import { applyLocalShift, findTaskOverride, localShift, occurrenceRecurrenceId, overridePatch, taskRecurrenceId, taskSeriesId, type LocalShift } from "@/lib/calendar-tasks";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { generateDates } from "@/lib/recurrence-expansion";
import { readFreshTask } from "@/stores/task-store";

export type PendingTaskScopeAction =
  | { type: "edit_task"; task: CalendarTask; updates: Partial<CalendarTask>; fromEditor?: boolean }
  | { type: "delete_task"; task: CalendarTask; fromEditor?: boolean };

export interface TaskStoreOperations {
  tasks: CalendarTask[];
  updateTask: (client: IJMAPClient, id: string, updates: Partial<CalendarTask>) => Promise<unknown>;
  createTask: (client: IJMAPClient, task: Partial<CalendarTask>) => Promise<CalendarTask | null>;
  deleteTask: (client: IJMAPClient, id: string) => Promise<unknown>;
}

export function isRecurringTask(task: CalendarTask): boolean {
  return (task.recurrenceRules?.length ?? 0) > 0 || task.recurrenceId != null;
}

const OCCURRENCE_DROPPED_KEYS = new Set([
  'id',
  'uid',
  '@type',
  'calendarIds',
  'recurrenceRules',
  'recurrenceOverrides',
  'excludedRecurrenceRules',
  'baseEventId',
  'originalId',
  'seriesId',
  'recurrenceId',
  'recurrenceIdTimeZone',
  'created',
  'updated',
  'isDraft',
  'isOrigin',
  'utcStart',
  'utcEnd',
  'useDefaultAlerts',
  'mayInviteSelf',
  'mayInviteOthers',
  'hideAttendees',
]);

type TaskOverrides = NonNullable<CalendarTask["recurrenceOverrides"]>;

/**
 * Fields a split-off series must not copy from the old one: its identity,
 * what the server sets, the overrides (carried separately) and the start,
 * which follows the new due date.
 */
const SERIES_COPY_DROPPED_KEYS = new Set([
  'id', 'uid', 'created', 'updated', 'sequence', 'blobId', 'isDraft', 'isOrigin',
  'baseEventId', 'originalId', 'seriesId', 'recurrenceId', 'recurrenceIdTimeZone',
  'recurrenceOverrides', 'utcStart', 'utcEnd', 'accountId', 'accountName',
  'localAccountId', 'isShared', 'progressUpdated', 'start',
]);

/** The series' start at the same distance before `due` as before, or none. */
function startKeepingOffset(series: Pick<CalendarTask, "start" | "due">, due: string | null | undefined): Partial<CalendarTask> {
  if (!series.start || !series.due || !due) return {};
  return { start: applyLocalShift(series.start, localShift(series.due, due)) };
}

const NO_SHIFT: LocalShift = { days: 0, minutes: 0 };

/**
 * Ends the series just before `occurrenceDate`. Overrides from that day on are
 * removed in the same patch and returned, so the new series can take them
 * over: RFC 8984 shows an override without a matching rule date as an extra
 * occurrence, so left behind they would duplicate the new series. Also returns
 * the occurrences a counted series has left and whether nothing of the old
 * series remains.
 */
function truncateSeries(master: CalendarTask, occurrenceDate: string) {
  const splitAt = parseISO(occurrenceDate);
  const untilDate = new Date(splitAt);
  // UNTIL takes the value type of DTSTART (RFC 5545 §3.3.10): an all-day
  // series ends on the day before, at midnight, which servers write as a
  // DATE; one with a time ends a second before.
  if (master.showWithoutTime) untilDate.setDate(untilDate.getDate() - 1);
  else untilDate.setSeconds(untilDate.getSeconds() - 1);
  const until = format(untilDate, master.showWithoutTime ? "yyyy-MM-dd'T'00:00:00" : "yyyy-MM-dd'T'HH:mm:ss");

  const rules = master.recurrenceRules || [];
  // The series repeats from its start when present, else its due date.
  const anchorValue = master.start || master.due;
  const anchor = anchorValue ? parseISO(anchorValue) : null;
  const count = rules[0]?.count;
  const remainingCount = count != null && anchor
    ? count - generateDates(anchor, rules[0], anchor, untilDate).length
    : null;

  const patch: Record<string, unknown> = {
    recurrenceRules: rules.map((r) => ({ ...r, until, count: null })),
  };
  const laterOverrides: TaskOverrides = {};
  for (const [key, entry] of Object.entries(master.recurrenceOverrides ?? {})) {
    if (parseISO(key) < splitAt) continue;
    patch[`recurrenceOverrides/${key}`] = null;
    laterOverrides[key] = entry;
  }
  return {
    patch: patch as Partial<CalendarTask>,
    remainingCount,
    laterOverrides,
    nothingLeft: anchor != null && anchor >= splitAt,
  };
}

/**
 * Fields the edit actually changes. The task modal always sends every form
 * field, so unchanged ones must not count as edits: they would overwrite
 * per-occurrence values such as a completed occurrence.
 */
const IDENTITY_KEYS = new Set(["id", "uid", "@type", "recurrenceId", "originalId", "seriesId"]);

function changedFields(updates: Partial<CalendarTask>, occurrence: CalendarTask): Partial<CalendarTask> {
  const occurrenceRecord = occurrence as unknown as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(updates).filter(([key, value]) =>
      !IDENTITY_KEYS.has(key) && JSON.stringify(value ?? null) !== JSON.stringify(occurrenceRecord[key] ?? null)),
  ) as Partial<CalendarTask>;
}

/**
 * Overrides re-keyed for the new series, moved by the change of its time.
 * Fields the user just edited for all following occurrences win over the
 * override; server-set fields are dropped, as are overrides left empty.
 */
function carryOverrides(
  overrides: TaskOverrides,
  shift: LocalShift,
  newSeries: Pick<CalendarTask, "showWithoutTime">,
  editedFields: string[],
): TaskOverrides {
  const carried: TaskOverrides = {};
  for (const [key, entry] of Object.entries(overrides)) {
    const rest = Object.fromEntries(
      Object.entries(entry).filter(([field]) => field !== "updated" && !editedFields.includes(field)),
    );
    if (Object.keys(rest).length === 0) continue;
    carried[taskRecurrenceId(newSeries, parseISO(applyLocalShift(key, shift)))] = rest;
  }
  return carried;
}

/**
 * Applies a recurring task edit or delete for the chosen scope.
 * Returns false when a plugin intercepts and cancels the operation (the plugin
 * tells the user why); true when the operation completed (or was a no-op).
 */
export async function executeTaskScopeAction(
  client: IJMAPClient,
  taskStore: TaskStoreOperations,
  action: PendingTaskScopeAction,
  scope: RecurrenceEditScope,
): Promise<boolean> {
  const { task } = action;
  // seriesId, not originalId: a shared task's originalId is its id in the sharer's account.
  const masterId = taskSeriesId(task);
  const localMaster = taskStore.tasks.find((t) => t.id === masterId) || task;
  // Read-before-write for occurrence overrides and series splits so concurrent
  // server overrides are preserved, routed through the owning login's client.
  const master = scope === "all"
    ? localMaster
    : await readFreshTask(client, masterId, localMaster);
  const occurrenceDate = occurrenceRecurrenceId(task) ?? master.due;

  if (action.type === "edit_task") {
    const { updates } = action;
    switch (scope) {
      case "all": {
        // Only real changes reach the series: an unchanged progress of a
        // completed occurrence would otherwise complete every occurrence.
        const changes = changedFields(updates, task);
        if (changes.due && task.due && master.due) {
          // Moving one occurrence moves the series by the same amount, from its own start.
          const shift = localShift(task.due, changes.due);
          changes.due = applyLocalShift(master.due, shift);
          // The rule repeats from the start: it moves with the due date.
          if (master.start && !changes.start) changes.start = applyLocalShift(master.start, shift);
        }
        if (Object.keys(changes).length > 0) {
          if ((await taskStore.updateTask(client, master.id, changes)) === false) return false;
        }
        return true;
      }
      case "this_and_future": {
        const split = occurrenceDate ? truncateSeries(master, occurrenceDate) : null;
        const remainingCount = split?.remainingCount ?? null;
        const changes = changedFields(updates, task);
        // A cleared due date stays cleared: the new series then repeats from
        // the occurrence's own start.
        const dueCleared = "due" in changes && !changes.due;
        const newDue = dueCleared ? null : changes.due || task.due || occurrenceDate;
        const newShowWithoutTime = changes.showWithoutTime ?? master.showWithoutTime;

        if (remainingCount == null || remainingCount > 0) {
          // Later overrides move as far as this occurrence's due date does.
          const movedFrom = task.due || occurrenceDate;
          const shift = newDue && movedFrom ? localShift(movedFrom, newDue) : NO_SHIFT;
          const carried = split
            ? carryOverrides(split.laterOverrides, shift, { showWithoutTime: newShowWithoutTime }, Object.keys(changes))
            : {};
          // Everything the series has, reminders and categories included,
          // except what identifies the old one.
          const kept = Object.fromEntries(
            Object.entries(master).filter(([key]) => !SERIES_COPY_DROPPED_KEYS.has(key)),
          ) as Partial<CalendarTask>;
          const newTaskData: Partial<CalendarTask> = {
            ...kept,
            ...(dueCleared ? { start: occurrenceDate } : startKeepingOffset(master, newDue)),
            calendarIds: { ...master.calendarIds },
            progress: "needs-action",
            recurrenceRules: remainingCount != null
              ? (master.recurrenceRules || []).map((r) => ({ ...r, count: remainingCount }))
              : master.recurrenceRules,
            ...(Object.keys(carried).length > 0 ? { recurrenceOverrides: carried } : {}),
            ...changes,
            due: newDue,
          };
          // Create first: if it fails or a plugin cancels it, the old series stays intact.
          if ((await taskStore.createTask(client, newTaskData)) === null) return false;
        }

        if (split?.nothingLeft) {
          if ((await taskStore.deleteTask(client, master.id)) === false) return false;
        } else if (split) {
          if ((await taskStore.updateTask(client, master.id, split.patch)) === false) return false;
        }
        return true;
      }
      case "this": {
        const recKey = occurrenceRecurrenceId(task);
        if (!recKey) {
          return (await taskStore.updateTask(client, master.id, updates)) !== false;
        }
        const changes = changedFields(updates, task);
        const cleanUpdates: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(changes)) {
          if (!OCCURRENCE_DROPPED_KEYS.has(k)) {
            cleanUpdates[k] = v;
          }
        }
        if (Object.keys(cleanUpdates).length === 0) return true;
        const overrideEntry = {
          ...findTaskOverride(master.recurrenceOverrides, recKey),
          ...cleanUpdates,
        };

        return (await taskStore.updateTask(client, master.id, overridePatch(master, recKey, overrideEntry))) !== false;
      }
    }
  } else {
    // delete_task
    switch (scope) {
      case "all": {
        return (await taskStore.deleteTask(client, master.id)) !== false;
      }
      case "this_and_future": {
        const split = occurrenceDate ? truncateSeries(master, occurrenceDate) : null;
        if (split && !split.nothingLeft) {
          return (await taskStore.updateTask(client, master.id, split.patch)) !== false;
        }
        return (await taskStore.deleteTask(client, master.id)) !== false;
      }
      case "this": {
        const recKey = occurrenceRecurrenceId(task);
        if (!recKey) {
          return (await taskStore.deleteTask(client, master.id)) !== false;
        }
        const overrideEntry = {
          ...findTaskOverride(master.recurrenceOverrides, recKey),
          excluded: true,
        };

        return (await taskStore.updateTask(client, master.id, overridePatch(master, recKey, overrideEntry))) !== false;
      }
    }
  }
}
