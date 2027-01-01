import { create } from 'zustand';
import { registerAccountStore } from '@/lib/account-state-manager';
import type { CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { debug } from '@/lib/debug';
import { getEffectiveTimeZone } from '@/lib/timezone';
import { taskHooks } from '@/lib/plugin-hooks';
import { taskToView } from '@/lib/plugin-projection';
import { applyPatchObject, patchedProperties } from '@/lib/jmap/patch-object';
import { buildCrossAccountIdPrefix, loginKeys, resolveAccountClient, splitLoginId } from '@/lib/cross-account-ids';
import { scopedId, splitScopedId } from '@/lib/jmap/scoped-ids';
import { isUnclearMoveOutcome } from '@/lib/jmap/calendar-move-error';
import { notifyOfflineCalendarChanged } from '@/lib/jmap/offline-hooks';
import type { CalendarAccountClient } from './calendar/types';
import { findTaskOverride, nextOpenOccurrence, occurrenceRecurrenceId, overridePatch, taskSeriesId } from '@/lib/calendar-tasks';
import { isPartialTaskUpdateError, markPartialTaskUpdateError } from '@/lib/jmap/calendars';
import { taskSortOrderPatch } from '@/lib/task-order';
import { currentStoreEpoch, setUntilSwitch } from '@/lib/store-epoch';
import { mailServerKey, serverKey, useOfflineStore } from '@/lib/offline/state';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { toast, useToastStore } from '@/stores/toast-store';
import { isDuplicateCalendarId } from '@/stores/calendar/slices/calendar-list';

export interface TaskOfflineCheckState {
  browserOffline: boolean;
  startedOffline: boolean;
  downServers: string[];
}

/**
 * Whether the login that owns `taskRef` cannot currently reach its server.
 * Matches the rest of the app: browser offline, started offline without a
 * connection, an offline-only client, or that login's server in `downServers`.
 */
export function isTaskLoginUnreachable(
  taskRef: string | Pick<CalendarTask, 'id' | 'localAccountId'>,
  offlineState: TaskOfflineCheckState = useOfflineStore.getState(),
  accountClients: CalendarAccountClient[] | null = useTaskStore.getState().accountClients,
  activeClient: IJMAPClient | null = useAuthStore.getState().client,
  activeServerUrl: string | null = useAuthStore.getState().serverUrl,
  savedAccounts: ReadonlyArray<{ id: string; serverUrl?: string }> = useAccountStore.getState().accounts,
): boolean {
  if (typeof navigator !== 'undefined' && navigator.onLine === false) return true;
  if (offlineState.browserOffline || offlineState.startedOffline) return true;

  const localAccountId = typeof taskRef === 'string'
    ? splitLoginId(taskRef).localAccountId
    : (taskRef.localAccountId ?? splitLoginId(taskRef.id).localAccountId);

  const loginClient = localAccountId
    ? accountClients?.find((a) => a.localAccountId === localAccountId)?.client
    : activeClient;
  if (loginClient?.isOfflineOnly?.()) return true;

  const serverUrl = loginClient?.getServerUrl?.()
    || (localAccountId
      ? savedAccounts.find((a) => a.id === localAccountId)?.serverUrl
      : activeServerUrl)
    || '';
  return serverUrl
    ? offlineState.downServers.includes(serverKey(serverUrl))
    : offlineState.downServers.length > 0;
}

export interface TaskReorderEntry {
  id: string;
  beforeOrder: number | null;
  afterOrder: number | null;
}

interface QueuedOrderItem {
  id: string;
  rawId: string;
  sortOrder: number | null;
  seq: number;
}

interface WaitingBatch {
  epoch: number;
  authClient: IJMAPClient | null;
  items: Map<string, QueuedOrderItem>;
  waiters: Array<{ resolve: () => void; reject: (err: unknown) => void }>;
}

// Per-client promise chain so Stalwart never sees concurrent sort-order writes
// on the same object, even across a quick switch-away-and-back (#2626).
const clientChains = new WeakMap<object, Promise<void>>();
// Waiting (not yet sent) batches for the current sign-in only; dropped in
// clearTasks() on sign-out or account switch.
const waitingByClient = new Map<object, WaitingBatch>();
let nextReorderSeq = 0;
const taskLatestReorderSeq = new Map<string, number>();
const taskUncommittedBefore = new Map<string, number | null>();

function isSignInCurrent(epoch: number, authClient: IJMAPClient | null): boolean {
  return currentStoreEpoch() === epoch && useAuthStore.getState().client === authClient;
}

function dropWaitingBatch(client: object): void {
  const batch = waitingByClient.get(client);
  if (!batch) return;
  waitingByClient.delete(client);
  batch.items.clear();
  for (const w of batch.waiters) w.resolve();
}

function dismissTaskOrderToasts(): void {
  for (const item of useToastStore.getState().toasts) {
    if (item.group === 'task-order') toast.dismiss(item.id);
  }
}

function applyLocalSortOrder(task: CalendarTask, sortOrder: number | null): CalendarTask {
  const patch = taskSortOrderPatch(task, sortOrder);
  if (Object.keys(patch).length === 0) return task;
  return applyPatchObject(task, patch) as CalendarTask;
}

function prefixTask(task: CalendarTask, localAccountId: string): CalendarTask {
  return {
    ...task,
    id: `${buildCrossAccountIdPrefix(localAccountId)}${task.id}`,
    calendarIds: loginKeys(task.calendarIds ?? {}, localAccountId),
    localAccountId,
  };
}

function stripCalendarIds(calendarIds: Record<string, boolean>): { localAccountId: string | null; calendarIds: Record<string, boolean> } {
  let localAccountId: string | null = null;
  const out: Record<string, boolean> = {};
  for (const [id, v] of Object.entries(calendarIds)) {
    const parts = splitLoginId(id);
    localAccountId = localAccountId ?? parts.localAccountId;
    out[parts.raw] = v;
  }
  return { localAccountId, calendarIds: out };
}

/**
 * Reads the current server copy of a task, routing multi-login ids through
 * the owning login's client and re-prefixing the result. Falls back to
 * `fallback` when the client does not support `getCalendarTask` or the server
 * returns null.
 */
export async function readFreshTask(
  client: IJMAPClient,
  masterId: string,
  fallback: CalendarTask,
): Promise<CalendarTask> {
  const target = splitLoginId(masterId);
  const targetClient = resolveAccountClient(client, target.localAccountId);
  const fresh = await targetClient.getCalendarTask?.(target.raw);
  return fresh
    ? (target.localAccountId ? prefixTask(fresh, target.localAccountId) : fresh)
    : fallback;
}

export type TaskViewFilter = 'all' | 'pending' | 'completed' | 'overdue';

/**
 * The `error` a failed task load leaves. The tasks loaded before stay; the
 * task list shows a notice for it.
 */
export const TASKS_LOAD_ERROR = 'Failed to fetch tasks';

interface TaskStore {
  tasks: CalendarTask[];
  filter: TaskViewFilter;
  showCompleted: boolean;
  isLoading: boolean;
  /**
   * How often the list was asked for since it was cleared. 0 means it was
   * never read, which an empty list alone does not say.
   */
  loads: number;
  error: string | null;
  setFilter: (filter: TaskViewFilter) => void;
  setShowCompleted: (show: boolean) => void;
  fetchTasks: (client: IJMAPClient, calendarIds?: string[]) => Promise<void>;
  /** Resolves to null when a plugin stopped the create. */
  createTask: (client: IJMAPClient, task: Partial<CalendarTask>) => Promise<CalendarTask | null>;
  /** false when a plugin stopped it (the plugin tells the user why). */
  /**
   * `updates` may name members by path (`alerts/<id>/acknowledged`). `base`
   * is the task as the caller read it, for a task the list does not hold
   * or holds in an older state.
   */
  updateTask: (client: IJMAPClient, id: string, updates: Partial<CalendarTask>, base?: CalendarTask) => Promise<boolean>;
  deleteTask: (client: IJMAPClient, id: string) => Promise<boolean>;
  toggleTaskComplete: (client: IJMAPClient, task: CalendarTask) => Promise<void>;
  /**
   * Optimistically applies `entries` (order patches) and writes them in one
   * CalendarEvent/set per account. Reverts only the touched tasks' `iCalendar`
   * if the server refuses.
   */
  reorderTasks: (client: IJMAPClient, entries: TaskReorderEntry[]) => Promise<void>;
  clearTasks: () => void;
  /**
   * The logins whose tasks the list shows, set while the calendar shows
   * several logins; null for the active one only. Task and calendar ids
   * are then `<localAccountId>::<id>`, and each change goes through the
   * task's own login.
   */
  accountClients: CalendarAccountClient[] | null;
  /** `refetchWith`: loads the list again in the new form when it was loaded. */
  setAccountClients: (accounts: CalendarAccountClient[] | null, refetchWith?: IJMAPClient | null) => void;
}

// Each fetch gets a number: only the latest one's answer is kept, so an
// answer that comes late never puts an older list back.
let latestFetch = 0;

type TaskStateUpdate = Partial<TaskStore> | ((state: TaskStore) => Partial<TaskStore>);

function rawTaskCalendarIds(task: CalendarTask): string {
  const prefix = task.accountId ? `${task.accountId}:` : '';
  return Object.keys(task.calendarIds ?? {})
    .filter((id) => task.calendarIds[id])
    .map((id) => {
      const raw = splitLoginId(id).raw;
      return prefix && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    })
    .sort()
    .join(',');
}

/**
 * Deduplicates tasks across multiple signed-in logins on the same server using
 * what each task carries itself (server, account id, raw calendar ids, raw task
 * id, and uid), so shared tasks are never counted twice before calendars load
 * and distinct tasks without a server or with different uids are never merged.
 * Own copies win over shared copies; among shared copies, a kept (stronger-rights)
 * calendar wins over a dropped duplicate copy; a lone copy is never dropped.
 */
function deduplicateAccountTasks(tasks: CalendarTask[], accounts: CalendarAccountClient[]): CalendarTask[] {
  if (tasks.length < 2) return tasks;
  const servers = new Map(accounts.map((a) => [a.localAccountId, mailServerKey(a.client.getServerUrl?.() ?? '')]));
  const primaryAccounts = new Map(accounts.map((a) => [a.localAccountId, a.client.getCalendarsAccountId?.() ?? '']));

  const keyOf = (task: CalendarTask): string | null => {
    const server = servers.get(task.localAccountId ?? '') ?? '';
    if (!server) return null;
    const acct = task.accountId || primaryAccounts.get(task.localAccountId ?? '') || '';
    const uid = task.uid ?? '';
    if (!acct || !uid) return null;
    const rawId = task.originalId || (() => {
      const raw = splitLoginId(task.id).raw;
      const prefix = task.accountId ? `${task.accountId}:` : '';
      return prefix && raw.startsWith(prefix) ? raw.slice(prefix.length) : raw;
    })();
    return `${server}\0${acct}\0${rawTaskCalendarIds(task)}\0${rawId}\0${uid}`;
  };

  const rankOf = (task: CalendarTask): number => {
    if (!task.isShared) return 3;
    const ids = Object.keys(task.calendarIds ?? {});
    return ids.length > 0 && ids.every((id) => isDuplicateCalendarId(id)) ? 1 : 2;
  };

  const bestByKey = new Map<string, CalendarTask>();
  for (const task of tasks) {
    const k = keyOf(task);
    if (!k) continue;
    const prev = bestByKey.get(k);
    if (!prev || rankOf(task) > rankOf(prev)) bestByKey.set(k, task);
  }
  return tasks.filter((task) => {
    const k = keyOf(task);
    return !k || bestByKey.get(k) === task;
  });
}

export const useTaskStore = create<TaskStore>((set, get) => ({
  tasks: [],
  filter: 'all',
  showCompleted: false,
  isLoading: false,
  loads: 0,
  error: null,
  accountClients: null,
  setAccountClients: (accounts, refetchWith) => {
    const before = get().accountClients;
    const same = before === accounts || (!!before && !!accounts && before.length === accounts.length
      && before.every((a, i) => a.localAccountId === accounts[i].localAccountId && a.client === accounts[i].client));
    if (same) return;
    const loaded = get().tasks.length > 0 || get().isLoading || get().loads > 0;
    // The ids change form: tasks of the old form must not stay.
    latestFetch += 1;
    set({ accountClients: accounts, tasks: [], isLoading: false });
    if (loaded && refetchWith) void get().fetchTasks(refetchWith);
  },
  setFilter: (filter) => {
    if (get().filter === filter) return;
    set({ filter });
    void taskHooks.onTaskFilterChange.emit({ filter, showCompleted: get().showCompleted });
  },
  setShowCompleted: (show) => {
    if (get().showCompleted === show) return;
    set({ showCompleted: show });
    void taskHooks.onTaskFilterChange.emit({ filter: get().filter, showCompleted: show });
  },

  fetchTasks: async (client, calendarIds) => {
    debug.log('tasks', 'TaskStore/fetchTasks start', { calendarIds: calendarIds || 'all' });
    const fetch = ++latestFetch;
    const epoch = currentStoreEpoch();
    const stillCurrent = () => fetch === latestFetch && currentStoreEpoch() === epoch;
    const setHere = setUntilSwitch<TaskStateUpdate>(set);
    setHere({ isLoading: true, loads: get().loads + 1, error: null });
    try {
      const accounts = get().accountClients;
      const loadedTasks = accounts
        ? (await Promise.all(accounts.map(async (a) => {
            const own = calendarIds
              ?.map(splitLoginId)
              .filter((parts) => parts.localAccountId === a.localAccountId)
              .map((parts) => parts.raw);
            if (own && own.length === 0) return [];
            const list = await a.client.getCalendarTasks(own);
            return list.map((task) => prefixTask(task, a.localAccountId));
          }))).flat()
        : await client.getCalendarTasks(calendarIds);
      const tasks = accounts ? deduplicateAccountTasks(loadedTasks, accounts) : loadedTasks;
      // A fetch started later (or a switch/sign-out) decides the list.
      if (!stillCurrent()) return;
      debug.log('tasks', 'TaskStore/fetchTasks received', tasks.length, 'tasks');
      tasks.forEach((t, i) => {
        debug.log('tasks', `TaskStore/fetchTasks [${i}]`, {
          id: t.id, uid: t.uid, '@type': t['@type'],
          title: t.title, due: t.due, progress: t.progress,
          showWithoutTime: t.showWithoutTime, calendarIds: t.calendarIds,
        });
      });
      setHere({ tasks, isLoading: false });
      if (taskHooks.onTasksLoaded.size > 0) void taskHooks.onTasksLoaded.emit(tasks.map(taskToView));
    } catch (error) {
      debug.error('TaskStore/fetchTasks failed', error);
      if (stillCurrent()) setHere({ isLoading: false, error: TASKS_LOAD_ERROR });
    }
  },

  createTask: async (client, task) => {
    debug.log('tasks', 'TaskStore/createTask', task);
    if (!(await taskHooks.onBeforeTaskCreate.intercept(taskToView({ id: '', ...task } as CalendarTask)))) return null;
    const target = stripCalendarIds(task.calendarIds ?? {});
    const created = target.localAccountId
      ? prefixTask(await resolveAccountClient(client, target.localAccountId).createCalendarTask({ ...task, calendarIds: target.calendarIds }), target.localAccountId)
      : await client.createCalendarTask(task);
    debug.log('tasks', 'TaskStore/createTask result', { id: created.id, uid: created.uid, title: created.title });
    set({ tasks: [...get().tasks, created] });
    void taskHooks.onTaskCreate.emit(taskToView(created));
    return created;
  },

  updateTask: async (client, id, updates, base) => {
    const before = base ?? get().tasks.find(t => t.id === id);

    // Assign a zone when a floating task's timed due date changes (#1974).
    // Preserve existing zones and leave unrelated updates untouched.
    if (
      before &&
      !before.timeZone &&
      !before.start &&
      updates.timeZone === undefined &&
      typeof updates.due === 'string' &&
      updates.due.includes('T') &&
      (updates.showWithoutTime ?? before.showWithoutTime) === false &&
      (updates.due !== before.due || before.showWithoutTime)
    ) {
      updates = { ...updates, timeZone: getEffectiveTimeZone() };
    }

    // `updates` may name members by path (`alerts/<id>/acknowledged`);
    // plugins read the patch as whole properties.
    const patch = patchedProperties(before ?? { id }, updates);
    if (!(await taskHooks.onBeforeTaskUpdate.intercept({ taskId: id, patch }))) return false;
    const startEpoch = currentStoreEpoch();
    const startAuthClient = useAuthStore.getState().client;
    const isSameSession = () => currentStoreEpoch() === startEpoch && useAuthStore.getState().client === startAuthClient;

    const source = splitLoginId(id);
    let newId: string;
    if (source.localAccountId) {
      const dest = updates.calendarIds ? stripCalendarIds(updates.calendarIds) : null;
      const sourceClient = resolveAccountClient(client, source.localAccountId);
      if (dest?.localAccountId && dest.localAccountId !== source.localAccountId) {
        // Into a list of another login: use the safe cross-account move
        // (fresh read, uid pre-check, attachment transfer, verification, rollback).
        const destClient = resolveAccountClient(client, dest.localAccountId);
        const srcScoped = splitScopedId(source.raw);
        const srcAccountId = srcScoped?.accountId ?? sourceClient.getCalendarsAccountId();
        const srcRawId = srcScoped?.id ?? source.raw;
        const destCalKey = Object.entries(dest.calendarIds).find(([, v]) => v)?.[0];
        if (!destCalKey) throw new Error('Destination calendar is required');
        const dstScoped = splitScopedId(destCalKey);
        const dstAccountId = dstScoped?.accountId ?? destClient.getCalendarsAccountId();
        const dstRawCalId = dstScoped?.id ?? destCalKey;
        const { assertMoveClientsOnline, moveCalendarObjectAcrossAccounts } = await import('@/lib/jmap/calendar-move');
        assertMoveClientsOnline([sourceClient, destClient], 'task');
        let sourceCalendar: { name?: string; defaultAlertsWithTime?: CalendarTask['alerts']; defaultAlertsWithoutTime?: CalendarTask['alerts'] } | null = null;
        let destCalendar: { name?: string; defaultAlertsWithTime?: CalendarTask['alerts']; defaultAlertsWithoutTime?: CalendarTask['alerts'] } | null = null;
        try {
          const { useCalendarStore } = await import('@/stores/calendar-store');
          const cals = useCalendarStore.getState().calendars;
          const srcCalId = before?.calendarIds ? Object.entries(before.calendarIds).find(([, v]) => v)?.[0] : undefined;
          const dstFullCalId = Object.entries(updates.calendarIds ?? {}).find(([, v]) => v)?.[0];
          sourceCalendar = srcCalId ? cals.find((c) => c.id === srcCalId) ?? null : null;
          destCalendar = dstFullCalId ? cals.find((c) => c.id === dstFullCalId) ?? null : null;
        } catch {
          // Calendar store unavailable in isolated task tests.
        }
        const fetchTaskCalendarDefaults = async (
          targetClient: IJMAPClient,
          targetAccountId: string,
          rawCalId: string | null,
        ) => {
          if (!rawCalId) return null;
          try {
            const list = typeof targetClient.getAllCalendars === 'function'
              ? await targetClient.getAllCalendars()
              : (typeof targetClient.getCalendars === 'function' ? await targetClient.getCalendars() : []);
            const match = list.find((c) =>
              (c.originalId ?? c.id) === rawCalId && (!c.accountId || c.accountId === targetAccountId),
            ) ?? list.find((c) => c.id === rawCalId || c.originalId === rawCalId);
            return match ?? null;
          } catch {
            return null;
          }
        };
        try {
          const result = await moveCalendarObjectAcrossAccounts(
            { client: sourceClient, accountId: srcAccountId, id: srcRawId },
            { client: destClient, accountId: dstAccountId, calendarId: dstRawCalId },
            {
              kind: 'task',
              patch: { ...updates, calendarIds: { [dstRawCalId]: true } } as Record<string, unknown>,
              sourceCalendar,
              destCalendar,
              sourceCalendarName: sourceCalendar?.name,
              destCalendarName: destCalendar?.name,
              resolveCalendarDefaults: async (freshSourceCalId) => {
                const [resolvedSource, resolvedDest] = await Promise.all([
                  sourceCalendar ? Promise.resolve(sourceCalendar) : fetchTaskCalendarDefaults(sourceClient, srcAccountId, freshSourceCalId),
                  destCalendar ? Promise.resolve(destCalendar) : fetchTaskCalendarDefaults(destClient, dstAccountId, dstRawCalId),
                ]);
                return { sourceCalendar: resolvedSource, destCalendar: resolvedDest };
              },
            },
          );
          const scopedCreatedId = dstAccountId === destClient.getCalendarsAccountId()
            ? result.createdId
            : scopedId(dstAccountId, result.createdId);
          newId = `${buildCrossAccountIdPrefix(dest.localAccountId)}${scopedCreatedId}`;
        } catch (error) {
          if (isUnclearMoveOutcome(error)) {
            notifyOfflineCalendarChanged(sourceClient, srcAccountId);
            notifyOfflineCalendarChanged(destClient, dstAccountId);
            if (isSameSession()) {
              void get().fetchTasks(client).catch(() => {});
            }
          }
          throw error;
        }
      } else {
        try {
          const raw = await sourceClient.updateCalendarTask(source.raw, dest ? { ...updates, calendarIds: dest.calendarIds } : updates);
          newId = !raw || raw === source.raw ? id : `${buildCrossAccountIdPrefix(source.localAccountId)}${raw}`;
        } catch (error) {
          if (isUnclearMoveOutcome(error)) {
            const srcScoped = splitScopedId(source.raw);
            const srcAccountId = srcScoped?.accountId ?? sourceClient.getCalendarsAccountId?.();
            const destCalKey = dest ? Object.entries(dest.calendarIds).find(([, v]) => v)?.[0] : undefined;
            const dstScoped = destCalKey ? splitScopedId(destCalKey) : null;
            const dstAccountId = dstScoped?.accountId ?? sourceClient.getCalendarsAccountId?.();
            notifyOfflineCalendarChanged(sourceClient, srcAccountId);
            if (dstAccountId && dstAccountId !== srcAccountId) {
              notifyOfflineCalendarChanged(sourceClient, dstAccountId);
            }
            if (isSameSession()) {
              void get().fetchTasks(client).catch(() => {});
            }
          }
          throw error;
        }
      }
    } else {
      try {
        newId = await client.updateCalendarTask(id, updates);
      } catch (error) {
        if (isUnclearMoveOutcome(error)) {
          const srcScoped = splitScopedId(id);
          const srcAccountId = srcScoped?.accountId ?? client.getCalendarsAccountId?.();
          const destCalKey = updates.calendarIds ? Object.entries(updates.calendarIds).find(([, v]) => v)?.[0] : undefined;
          const dstScoped = destCalKey ? splitScopedId(destCalKey) : null;
          const dstAccountId = dstScoped?.accountId ?? client.getCalendarsAccountId?.();
          notifyOfflineCalendarChanged(client, srcAccountId);
          if (dstAccountId && dstAccountId !== srcAccountId) {
            notifyOfflineCalendarChanged(client, dstAccountId);
          }
          if (isSameSession()) {
            void get().fetchTasks(client).catch(() => {});
          }
        }
        throw error;
      }
    }
    if (!isSameSession()) return true;
    if (newId && newId !== id) {
      // Moved into a calendar of another account: the server recreated it
      // under a new id, so reload rather than patch the old entry. (#1204)
      await get().fetchTasks(client);
      if (!isSameSession()) return true;
      const moved = get().tasks.find(t => t.id === newId)
        ?? ({ ...applyPatchObject(before ?? {}, updates), id: newId } as CalendarTask);
      void taskHooks.onTaskUpdate.emit(taskToView(moved));
      return true;
    }
    // Applied to the task the caller read, else as the store holds it now:
    // another update may have finished meanwhile (two alerts acknowledged
    // at once).
    const current = base ?? get().tasks.find(t => t.id === id) ?? { id };
    const updated = { ...applyPatchObject(current, updates), updated: new Date().toISOString() } as CalendarTask;
    set({
      tasks: get().tasks.map(t => t.id === id ? updated : t),
    });
    void taskHooks.onTaskUpdate.emit(taskToView(updated));
    return true;
  },

  deleteTask: async (client, id) => {
    const title = get().tasks.find(t => t.id === id)?.title || '';
    if (!(await taskHooks.onBeforeTaskDelete.intercept({ taskId: id, title }))) return false;
    const target = splitLoginId(id);
    await resolveAccountClient(client, target.localAccountId).deleteCalendarTask(target.raw);
    set({ tasks: get().tasks.filter(t => t.id !== id) });
    void taskHooks.onTaskDelete.emit({ taskId: id, title });
    return true;
  },

  toggleTaskComplete: async (client, task) => {
    // Expanded occurrences carry recurrenceId and their master's id in
    // seriesId; a `:` in the id is no sign of one, other logins' and shared
    // accounts' ids have it. originalId is a shared task's id in its account.
    const masterId = taskSeriesId(task);
    const localMaster = get().tasks.find((t) => t.id === masterId) || task;
    const target = splitLoginId(masterId);
    const targetClient = resolveAccountClient(client, target.localAccountId);
    // A series is read from the server first: another device may have set
    // overrides the list doesn't have yet, and writing the whole map from the
    // list's copy would wipe them.
    const isOccurrence = !!(task.recurrenceId && task.seriesId);
    const master = isOccurrence || localMaster.recurrenceRules?.length
      ? await readFreshTask(client, masterId, localMaster)
      : localMaster;
    // Ticking off a series completes one occurrence, the first still open,
    // wherever it is ticked; the series keeps its dates, so the done date
    // stays done in the calendar.
    const occurrence = isOccurrence ? task : nextOpenOccurrence(master);
    const recurrenceId = occurrence ? occurrenceRecurrenceId(occurrence) : null;

    if (occurrence && recurrenceId) {
      const newProgress: CalendarTask['progress'] = occurrence.progress === 'completed' ? 'needs-action' : 'completed';
      const overrideEntry: Record<string, unknown> = {
        ...(findTaskOverride(master.recurrenceOverrides, recurrenceId) || {}),
        progress: newProgress,
      };
      for (const key of ['id', 'uid', '@type', 'calendarIds', 'recurrenceRules', 'recurrenceOverrides']) delete overrideEntry[key];
      const overrides = { ...(master.recurrenceOverrides || {}), [recurrenceId]: overrideEntry } as CalendarTask['recurrenceOverrides'];
      // The series is done when no occurrence is left open, and open again
      // when one of them is reopened.
      const seriesProgress: CalendarTask['progress'] | undefined = newProgress === 'completed'
        ? (nextOpenOccurrence({ ...master, recurrenceOverrides: overrides }) ? undefined : 'completed')
        : (master.progress === 'completed' ? 'needs-action' : undefined);
      const patch = {
        ...overridePatch(master, recurrenceId, overrideEntry),
        ...(seriesProgress ? { progress: seriesProgress } : {}),
      };

      await targetClient.updateCalendarTask(target.raw, patch);
      set({
        tasks: get().tasks.map((t) => t.id !== masterId ? t : {
          ...master,
          recurrenceOverrides: overrides,
          ...(seriesProgress ? { progress: seriesProgress } : {}),
          updated: new Date().toISOString(),
        }),
      });
      // Plugins know the series' id, not the occurrence's.
      void taskHooks.onTaskToggleComplete.emit({ taskId: masterId, complete: newProgress === 'completed' });
      return;
    }

    const updates: Partial<CalendarTask> = { progress: master.progress === 'completed' ? 'needs-action' : 'completed' };
    await targetClient.updateCalendarTask(target.raw, updates);
    set({
      tasks: get().tasks.map(t => t.id === masterId ? { ...t, ...updates, updated: new Date().toISOString() } : t),
    });
    // A toggle is reported as onTaskToggleComplete only, not also as
    // onTaskUpdate, so a plugin that listens to both sees each change once.
    void taskHooks.onTaskToggleComplete.emit({ taskId: task.id, complete: updates.progress === 'completed' });
  },

  reorderTasks: async (client, entries) => {
    if (entries.length === 0) return;
    const epoch = currentStoreEpoch();
    const startedAuthClient = useAuthStore.getState().client;
    const isSameLogin = () => currentStoreEpoch() === epoch && useAuthStore.getState().client === startedAuthClient;
    const setHere = setUntilSwitch<TaskStateUpdate>(set);
    const moveSeq = ++nextReorderSeq;
    const byId = new Map(entries.map((entry) => [entry.id, entry]));
    const nowIso = new Date().toISOString();

    for (const entry of entries) {
      if (!taskUncommittedBefore.has(entry.id)) {
        taskUncommittedBefore.set(entry.id, entry.beforeOrder);
      }
      taskLatestReorderSeq.set(entry.id, moveSeq);
    }

    // Optimistic update: change only the local X-APPLE-SORT-ORDER number for
    // immediate display; the server write reads fresh iCalendar before patching.
    setHere({
      tasks: get().tasks.map((task) => {
        const entry = byId.get(task.id);
        if (!entry) return task;
        return { ...applyLocalSortOrder(task, entry.afterOrder), updated: nowIso };
      }),
    });

    // Group writes by owning login client and serialize per client, coalescing
    // waiting writes for the same task into one batch.
    const byLogin = new Map<string | null, QueuedOrderItem[]>();
    for (const entry of entries) {
      const target = splitLoginId(entry.id);
      const list = byLogin.get(target.localAccountId) ?? [];
      list.push({ id: entry.id, rawId: target.raw, sortOrder: entry.afterOrder, seq: moveSeq });
      byLogin.set(target.localAccountId, list);
    }

    const sendBatchForClient = async (targetClient: IJMAPClient, batchItems: QueuedOrderItem[]): Promise<void> => {
      if (typeof targetClient.batchSetTaskSortOrder === 'function') {
        await targetClient.batchSetTaskSortOrder(batchItems.map((b) => ({ id: b.rawId, sortOrder: b.sortOrder })));
        return;
      }
      let anySent = false;
      try {
        for (const item of batchItems) {
          const fresh = await targetClient.getCalendarTask?.(item.rawId);
          const fallback = get().tasks.find((t) => t.id === item.id);
          const patch = taskSortOrderPatch(fresh ?? fallback ?? {}, item.sortOrder);
          if (Object.keys(patch).length > 0) {
            await targetClient.updateCalendarTask(item.rawId, patch);
            anySent = true;
          }
        }
      } catch (err) {
        throw anySent ? markPartialTaskUpdateError(err) : err;
      }
    };

    const runBatch = async (targetClient: IJMAPClient, batch: WaitingBatch): Promise<void> => {
      if (waitingByClient.get(targetClient) === batch) {
        waitingByClient.delete(targetClient);
      }
      if (batch.items.size === 0 || !isSignInCurrent(batch.epoch, batch.authClient)) {
        for (const w of batch.waiters) w.resolve();
        return;
      }
      const batchItems = [...batch.items.values()];
      try {
        await sendBatchForClient(targetClient, batchItems);
        if (isSignInCurrent(batch.epoch, batch.authClient)) {
          for (const item of batchItems) {
            if (taskLatestReorderSeq.get(item.id) === item.seq) {
              taskUncommittedBefore.delete(item.id);
            } else {
              taskUncommittedBefore.set(item.id, item.sortOrder);
            }
          }
        }
        for (const w of batch.waiters) w.resolve();
      } catch (err) {
        for (const w of batch.waiters) w.reject(err);
      }
    };

    const enqueueForClient = (targetClient: IJMAPClient, items: QueuedOrderItem[]): Promise<void> => {
      return new Promise<void>((resolve, reject) => {
        const prev = clientChains.get(targetClient);
        if (prev) {
          const existing = waitingByClient.get(targetClient);
          if (existing && existing.epoch === epoch && existing.authClient === startedAuthClient) {
            for (const item of items) existing.items.set(item.rawId, item);
            existing.waiters.push({ resolve, reject });
            return;
          }
          if (existing) dropWaitingBatch(targetClient);
          const batch: WaitingBatch = {
            epoch,
            authClient: startedAuthClient,
            items: new Map(items.map((item) => [item.rawId, item])),
            waiters: [{ resolve, reject }],
          };
          waitingByClient.set(targetClient, batch);
          const next = prev.catch(() => {}).then(() => runBatch(targetClient, batch));
          const tracked = next.finally(() => {
            if (clientChains.get(targetClient) === tracked) clientChains.delete(targetClient);
          });
          clientChains.set(targetClient, tracked);
          return;
        }
        const batch: WaitingBatch = {
          epoch,
          authClient: startedAuthClient,
          items: new Map(items.map((item) => [item.rawId, item])),
          waiters: [{ resolve, reject }],
        };
        const running = runBatch(targetClient, batch);
        const tracked = running.finally(() => {
          if (clientChains.get(targetClient) === tracked) clientChains.delete(targetClient);
        });
        clientChains.set(targetClient, tracked);
      });
    };

    let anySucceeded = false;
    try {
      for (const [localAccountId, batch] of byLogin) {
        const targetClient = resolveAccountClient(client, localAccountId);
        await enqueueForClient(targetClient, batch);
        anySucceeded = true;
      }
      if (!isSameLogin()) return;
      const updatedTasks = get().tasks;
      for (const entry of entries) {
        if (taskLatestReorderSeq.get(entry.id) !== moveSeq) continue;
        const task = updatedTasks.find((t) => t.id === entry.id);
        if (task) void taskHooks.onTaskUpdate.emit(taskToView(task));
      }
    } catch (error) {
      if (!isSameLogin()) throw error;
      // When the server already accepted some updates (within a batch or an
      // earlier batch), do not put stale numbers back: callers re-read from
      // the server after showing the notice so the list matches server state.
      if (isPartialTaskUpdateError(error) || anySucceeded) {
        for (const entry of entries) {
          if (taskLatestReorderSeq.get(entry.id) === moveSeq) {
            taskUncommittedBefore.delete(entry.id);
          }
        }
        throw markPartialTaskUpdateError(error);
      }
      // Roll back ONLY the tasks of this move that no newer move has replaced.
      const revertOrders = new Map<string, number | null>();
      for (const entry of entries) {
        if (taskLatestReorderSeq.get(entry.id) !== moveSeq) continue;
        const serverOrder = taskUncommittedBefore.has(entry.id)
          ? (taskUncommittedBefore.get(entry.id) ?? null)
          : entry.beforeOrder;
        revertOrders.set(entry.id, serverOrder);
        taskUncommittedBefore.delete(entry.id);
      }
      if (revertOrders.size > 0) {
        setHere({
          tasks: get().tasks.map((task) => {
            if (!revertOrders.has(task.id)) return task;
            return applyLocalSortOrder(task, revertOrders.get(task.id) ?? null);
          }),
        });
      }
      throw error;
    }
  },

  clearTasks: () => {
    latestFetch += 1;
    nextReorderSeq += 1;
    for (const client of [...waitingByClient.keys()]) dropWaitingBatch(client);
    taskLatestReorderSeq.clear();
    taskUncommittedBefore.clear();
    dismissTaskOrderToasts();
    set({ tasks: [], error: null, isLoading: false, loads: 0 });
  },
}));

/**
 * Drops the tasks of login `localAccountId` (the calendar lists every
 * login's): it was removed, or has no client for longer, so nothing done to
 * them could reach its server.
 */
export function forgetLoginTasks(localAccountId: string): void {
  const client = useTaskStore.getState().accountClients?.find((a) => a.localAccountId === localAccountId)?.client;
  if (client) dropWaitingBatch(client);
  const ofLogin = (task: CalendarTask) => task.localAccountId === localAccountId;
  if (!useTaskStore.getState().tasks.some(ofLogin)) return;
  useTaskStore.setState((s) => ({ tasks: s.tasks.filter((task) => !ofLogin(task)) }));
}

/**
 * When calendars load after tasks and another login won a shared calendar that
 * stored tasks came through, reload tasks once so the winning login's copy
 * replaces the superseded one.
 */
export function reloadTasksIfUsingDuplicateCalendars(): void {
  const { accountClients, tasks } = useTaskStore.getState();
  if (!accountClients || accountClients.length === 0 || tasks.length === 0) return;
  const usesSupersededCalendar = tasks.some((task) =>
    Object.keys(task.calendarIds ?? {}).some((id) => task.calendarIds[id] && isDuplicateCalendarId(id)),
  );
  if (!usesSupersededCalendar) return;
  void useTaskStore.getState().fetchTasks(accountClients[0].client);
}

registerAccountStore('task', {
  clear: () => useTaskStore.getState().clearTasks(),
  forgetLogin: forgetLoginTasks,
});
