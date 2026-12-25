import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { executeTaskScopeAction, isRecurringTask, type TaskStoreOperations } from '../calendar-task-scope';
import { setClientLookup } from '@/stores/client-registry';
import type { CalendarTask } from '@/lib/jmap/types';
import { createRecurrenceRule } from '@/lib/recurrence-rule';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { parseISO } from 'date-fns';
import { groupTasksByDueDay } from '@/lib/calendar-tasks';
import { normalizeCalendarEventLike } from '@/lib/calendar-event-normalization';
import stalwartFixtures from '@/lib/__fixtures__/stalwart-recurring-task.json';

function makeTask(overrides: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id: 'master-task-1',
    '@type': 'Task',
    uid: 'master-task-1',
    title: 'Daily Jog 🏃',
    description: 'Jog in the park',
    due: '2026-10-01T08:00:00',
    start: null,
    duration: null,
    timeZone: 'Europe/Berlin',
    showWithoutTime: false,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: null,
    updated: '2026-09-01T00:00:00Z',
    recurrenceRules: [createRecurrenceRule('daily')],
    alerts: null,
    relatedTo: null,
    calendarIds: { 'cal-1': true },
    ...overrides,
  };
}

describe('calendar-task-scope', () => {
  const dummyClient = {} as unknown as IJMAPClient;

  function createMockStore(tasks: CalendarTask[]): TaskStoreOperations {
    return {
      tasks,
      updateTask: vi.fn().mockResolvedValue(undefined),
      createTask: vi.fn().mockImplementation(async (_client, t) => ({ id: 'new-series-task', ...t } as CalendarTask)),
      deleteTask: vi.fn().mockResolvedValue(undefined),
    };
  }

  describe('isRecurringTask', () => {
    it('returns true when recurrenceRules is present', () => {
      const task = makeTask({ recurrenceRules: [createRecurrenceRule('daily')] });
      expect(isRecurringTask(task)).toBe(true);
    });

    it('returns true when recurrenceId is present on an occurrence', () => {
      const task = makeTask({ recurrenceRules: null, recurrenceId: '2026-10-02T08:00:00' });
      expect(isRecurringTask(task)).toBe(true);
    });

    it('returns false for single non-recurring task', () => {
      const task = makeTask({ recurrenceRules: null, recurrenceId: undefined });
      expect(isRecurringTask(task)).toBe(false);
    });
  });

  describe('edit_task scope handling', () => {
    it('applies updates to master task when scope is "all"', async () => {
      const master = makeTask();
      const occurrence: CalendarTask = {
        ...master,
        id: 'master-task-1:2026-10-03T08:00:00',
        seriesId: 'master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'edit_task',
        task: occurrence,
        updates: { title: 'Daily Run 🏃' },
      }, 'all');

      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'master-task-1', {
        title: 'Daily Run 🏃',
      });
      expect(store.createTask).not.toHaveBeenCalled();
    });

    it('finds the series of a shared occurrence by seriesId, not by originalId', async () => {
      // A shared task's originalId is its id in the sharer's account.
      const master = makeTask({ id: 'acct-2:master-task-1', originalId: 'master-task-1', accountId: 'acct-2', isShared: true });
      const occurrence: CalendarTask = {
        ...master,
        id: 'acct-2:master-task-1:2026-10-03T08:00:00',
        seriesId: 'acct-2:master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'edit_task',
        task: occurrence,
        updates: { title: 'Shared Run' },
      }, 'all');

      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'acct-2:master-task-1', { title: 'Shared Run' });
    });

    it('moves the start with the due date of the whole series, keeping their distance', async () => {
      const master = makeTask({ start: '2026-09-29T08:00:00', due: '2026-10-01T08:00:00' });
      const occurrence: CalendarTask = { ...master, id: 'master-task-1:2026-10-08T08:00:00', seriesId: 'master-task-1', recurrenceId: '2026-10-08T08:00:00', due: '2026-10-08T08:00:00' };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, { type: 'edit_task', task: occurrence, updates: { due: '2026-10-10T08:00:00' } }, 'all');

      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'master-task-1', { due: '2026-10-03T08:00:00', start: '2026-10-01T08:00:00' });
    });

    it('splits off a series with everything the old one has, start at the same distance', async () => {
      const alerts = { a1: { '@type': 'Alert', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'end' } } } as unknown as CalendarTask['alerts'];
      const master = makeTask({ start: '2026-09-29T08:00:00', due: '2026-10-01T08:00:00', alerts, keywords: { Haushalt: true }, color: 'red' });
      const occurrence: CalendarTask = { ...master, id: 'master-task-1:2026-10-08T08:00:00', seriesId: 'master-task-1', recurrenceId: '2026-10-08T08:00:00', due: '2026-10-08T08:00:00' };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, { type: 'edit_task', task: occurrence, updates: { title: 'Evening Jog' } }, 'this_and_future');

      const created = vi.mocked(store.createTask).mock.calls[0][1];
      expect(created).toMatchObject({ title: 'Evening Jog', alerts, keywords: { Haushalt: true }, color: 'red', due: '2026-10-08T08:00:00', start: '2026-10-06T08:00:00' });
      expect(created).not.toHaveProperty('id');
      expect(created).not.toHaveProperty('uid');
    });

    it('splits off a series without a due date when the due date was cleared', async () => {
      const master = makeTask({ start: '2026-09-29T08:00:00', due: '2026-10-01T08:00:00' });
      const occurrence: CalendarTask = { ...master, id: 'master-task-1:2026-10-06T08:00:00', seriesId: 'master-task-1', recurrenceId: '2026-10-06T08:00:00', due: '2026-10-08T08:00:00' };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, { type: 'edit_task', task: occurrence, updates: { title: 'Daily Jog 🏃', due: null } }, 'this_and_future');

      expect(vi.mocked(store.createTask).mock.calls[0][1]).toMatchObject({ due: null, start: '2026-10-06T08:00:00', recurrenceRules: master.recurrenceRules });
    });

    it('truncates master recurrence and creates new series when scope is "this_and_future"', async () => {
      const master = makeTask();
      const occurrence: CalendarTask = {
        ...master,
        id: 'master-task-1:2026-10-03T08:00:00',
        seriesId: 'master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
        due: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'edit_task',
        task: occurrence,
        updates: { title: 'Evening Run 🏃', due: '2026-10-03T18:00:00' },
      }, 'this_and_future');

      // Master truncated with until right before occurrence
      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'master-task-1', {
        recurrenceRules: [
          expect.objectContaining({
            until: '2026-10-03T07:59:59',
            count: null,
          }),
        ],
      });

      // New series created from occurrence onwards
      expect(store.createTask).toHaveBeenCalledWith(dummyClient, expect.objectContaining({
        title: 'Evening Run 🏃',
        due: '2026-10-03T18:00:00',
        recurrenceRules: master.recurrenceRules,
      }));
    });

    it('strips calendarIds and @type from recurrenceOverrides when marking progress completed on scope "this"', async () => {
      const master = makeTask();
      const occurrence: CalendarTask = {
        ...master,
        id: 'master-task-1:2026-10-03T08:00:00',
        seriesId: 'master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
        due: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'edit_task',
        task: occurrence,
        updates: {
          '@type': 'Task',
          calendarIds: { 'cal-1': true },
          progress: 'completed',
        } as unknown as Partial<CalendarTask>,
      }, 'this');

      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'master-task-1', {
        recurrenceOverrides: {
          '2026-10-03T08:00:00': {
            progress: 'completed',
          },
        },
      });
      const passedPatch = (store.updateTask as ReturnType<typeof vi.fn>).mock.calls[0][2];
      const overrideObj = passedPatch.recurrenceOverrides['2026-10-03T08:00:00'];
      expect(overrideObj).not.toHaveProperty('calendarIds');
      expect(overrideObj).not.toHaveProperty('@type');
    });
  });

  describe('delete_task scope handling', () => {
    it('deletes master task when scope is "all"', async () => {
      const master = makeTask();
      const occurrence: CalendarTask = {
        ...master,
        id: 'master-task-1:2026-10-03T08:00:00',
        seriesId: 'master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'delete_task',
        task: occurrence,
      }, 'all');

      expect(store.deleteTask).toHaveBeenCalledWith(dummyClient, 'master-task-1');
    });

    it('truncates master recurrence when scope is "this_and_future"', async () => {
      const master = makeTask();
      const occurrence: CalendarTask = {
        ...master,
        id: 'master-task-1:2026-10-03T08:00:00',
        seriesId: 'master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'delete_task',
        task: occurrence,
      }, 'this_and_future');

      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'master-task-1', {
        recurrenceRules: [
          expect.objectContaining({
            until: '2026-10-03T07:59:59',
            count: null,
          }),
        ],
      });
      expect(store.deleteTask).not.toHaveBeenCalled();
    });

    it('excludes single occurrence in recurrenceOverrides when scope is "this"', async () => {
      const master = makeTask();
      const occurrence: CalendarTask = {
        ...master,
        id: 'master-task-1:2026-10-03T08:00:00',
        seriesId: 'master-task-1',
        recurrenceId: '2026-10-03T08:00:00',
      };
      const store = createMockStore([master]);

      await executeTaskScopeAction(dummyClient, store, {
        type: 'delete_task',
        task: occurrence,
      }, 'this');

      expect(store.updateTask).toHaveBeenCalledWith(dummyClient, 'master-task-1', {
        recurrenceOverrides: {
          '2026-10-03T08:00:00': {
            excluded: true,
          },
        },
      });
      expect(store.deleteTask).not.toHaveBeenCalled();
    });
  });
});

describe('splitting a task series with "this_and_future"', () => {
  const client = {} as unknown as IJMAPClient;

  /** Store that applies updates like Stalwart: patch paths, null removes the override. */
  function serverLikeStore(initial: CalendarTask[]) {
    const state = { tasks: initial };
    const store: TaskStoreOperations = {
      get tasks() { return state.tasks; },
      updateTask: vi.fn(async (_c, id, updates) => {
        state.tasks = state.tasks.map((t) => {
          if (t.id !== id) return t;
          const next: CalendarTask = { ...t, recurrenceOverrides: { ...(t.recurrenceOverrides ?? {}) } };
          for (const [k, v] of Object.entries(updates)) {
            if (!k.startsWith('recurrenceOverrides/')) { (next as unknown as Record<string, unknown>)[k] = v; continue; }
            const key = k.slice('recurrenceOverrides/'.length);
            if (v === null) delete next.recurrenceOverrides![key];
            else next.recurrenceOverrides![key] = v as never;
          }
          return next;
        });
      }),
      createTask: vi.fn(async (_c, t) => {
        const created = { ...t, id: `new-${state.tasks.length}` } as CalendarTask;
        state.tasks = [...state.tasks, created];
        return created;
      }),
      deleteTask: vi.fn(async (_c, id) => { state.tasks = state.tasks.filter((t) => t.id !== id); }),
    };
    return { store, state };
  }

  function fixtureMaster(): CalendarTask {
    return normalizeCalendarEventLike(structuredClone(stalwartFixtures.timedTask) as never) as unknown as CalendarTask;
  }

  function occurrenceOf(master: CalendarTask, recurrenceId: string): CalendarTask {
    return { ...master, id: `${master.id}:${recurrenceId}`, seriesId: master.id, recurrenceId, due: recurrenceId };
  }

  function titlesByDay(tasks: CalendarTask[], from: string, to: string) {
    const map = groupTasksByDueDay(tasks, { start: parseISO(from), end: parseISO(to) });
    return Object.fromEntries([...map.entries()].sort().map(([day, list]) => [day, list.map((t) => t.title)]));
  }

  it('edit: every later day shows exactly the new series, the old overrides are gone', async () => {
    const master = fixtureMaster();
    const { store, state } = serverLikeStore([master]);

    await executeTaskScopeAction(client, store, { type: 'edit_task', task: occurrenceOf(master, '2026-10-14T09:00:00'), updates: { title: 'Neu' } }, 'this_and_future');

    expect(store.updateTask).toHaveBeenCalledWith(client, master.id, expect.objectContaining({
      'recurrenceOverrides/2026-10-14T09:00:00': null,
      'recurrenceOverrides/2026-10-21T09:00:00': null,
    }));
    expect(titlesByDay(state.tasks, '2026-10-01', '2026-10-31')).toEqual({
      '2026-10-07': ['Wöchentliche Team-Aufgabe'],
      '2026-10-14': ['Neu'],
      '2026-10-21': ['Neu'],
      '2026-10-28': ['Neu'],
    });
  });

  it('delete: nothing is left from the split day on', async () => {
    const master = fixtureMaster();
    const { store, state } = serverLikeStore([master]);

    await executeTaskScopeAction(client, store, { type: 'delete_task', task: occurrenceOf(master, '2026-10-14T09:00:00') }, 'this_and_future');

    expect(titlesByDay(state.tasks, '2026-10-01', '2026-10-31')).toEqual({
      '2026-10-07': ['Wöchentliche Team-Aufgabe'],
    });
  });

  it('a counted series keeps its total number of occurrences', async () => {
    const master = makeCountedMaster();
    const { store, state } = serverLikeStore([master]);

    await executeTaskScopeAction(client, store, { type: 'edit_task', task: occurrenceOf(master, '2026-10-15T09:00:00'), updates: { title: 'C2' } }, 'this_and_future');

    expect(state.tasks[1].recurrenceRules).toEqual([expect.objectContaining({ count: 2 })]);
    expect(Object.values(titlesByDay(state.tasks, '2026-09-25', '2027-01-31')).flat()).toEqual(['C', 'C', 'C2', 'C2']);
  });

  function progressByDay(tasks: CalendarTask[], from: string, to: string) {
    const map = groupTasksByDueDay(tasks, { start: parseISO(from), end: parseISO(to) });
    return Object.fromEntries([...map.entries()].sort().map(([day, list]) => [day, list.map((t) => `${t.title}|${t.progress}|${t.due?.slice(11, 16)}`)]));
  }

  /** What task-modal.tsx sends on save: always every form field, changed or not. */
  function modalPayload(occurrence: CalendarTask, changes: Partial<CalendarTask>): Partial<CalendarTask> {
    const { title, description, due, showWithoutTime, priority, progress, calendarIds, recurrenceRules } = occurrence;
    return { '@type': 'Task', title, description: description || '', due, showWithoutTime, priority, progress, calendarIds, recurrenceRules, id: occurrence.id, ...changes };
  }

  function dailyWithSecondDone(): CalendarTask {
    return makeTask({
      id: 'd', title: 'Daily', due: '2026-10-03T12:00:00', recurrenceRules: [createRecurrenceRule('daily', { count: 4 })],
      recurrenceOverrides: { '2026-10-04T12:00:00': { progress: 'completed', updated: '2026-10-01T21:00:00Z' } as never },
    });
  }

  it('edit from the first occurrence keeps later completions and leaves no empty series behind (UAT 3b)', async () => {
    const master = dailyWithSecondDone();
    const { store, state } = serverLikeStore([master]);

    const first = occurrenceOf(master, '2026-10-03T12:00:00');
    await executeTaskScopeAction(client, store, { type: 'edit_task', task: first, updates: modalPayload(first, { title: 'Neu' }) }, 'this_and_future');

    expect(state.tasks.map((t) => t.id)).not.toContain('d');
    expect(progressByDay(state.tasks, '2026-10-01', '2026-10-31')).toEqual({
      '2026-10-03': ['Neu|needs-action|12:00'],
      '2026-10-04': ['Neu|completed|12:00'],
      '2026-10-05': ['Neu|needs-action|12:00'],
      '2026-10-06': ['Neu|needs-action|12:00'],
    });
  });

  it('a new time moves the carried-over completions with the series', async () => {
    const master = dailyWithSecondDone();
    const { store, state } = serverLikeStore([master]);

    const first = occurrenceOf(master, '2026-10-03T12:00:00');
    await executeTaskScopeAction(client, store, { type: 'edit_task', task: first, updates: modalPayload(first, { due: '2026-10-03T14:00:00' }) }, 'this_and_future');

    expect(progressByDay(state.tasks, '2026-10-01', '2026-10-31')['2026-10-04']).toEqual(['Daily|completed|14:00']);
    expect(state.tasks.at(-1)?.recurrenceOverrides).toEqual({ '2026-10-04T14:00:00': { progress: 'completed' } });
  });

  it('editing a completed occurrence does not complete the whole new series', async () => {
    const master = dailyWithSecondDone();
    const { store, state } = serverLikeStore([master]);
    const second = { ...occurrenceOf(master, '2026-10-04T12:00:00'), progress: 'completed' as const };

    await executeTaskScopeAction(client, store, { type: 'edit_task', task: second, updates: modalPayload(second, { title: 'Neu' }) }, 'this_and_future');

    expect(progressByDay(state.tasks, '2026-10-01', '2026-10-31')).toEqual({
      '2026-10-03': ['Daily|needs-action|12:00'],
      '2026-10-04': ['Neu|completed|12:00'],
      '2026-10-05': ['Neu|needs-action|12:00'],
      '2026-10-06': ['Neu|needs-action|12:00'],
    });
  });

  it('"all" on a completed occurrence renames the series without completing it', async () => {
    const master = dailyWithSecondDone();
    const { store, state } = serverLikeStore([master]);
    const second = { ...occurrenceOf(master, '2026-10-04T12:00:00'), progress: 'completed' as const };

    await executeTaskScopeAction(client, store, { type: 'edit_task', task: second, updates: modalPayload(second, { title: 'Neu' }) }, 'all');

    expect(progressByDay(state.tasks, '2026-10-01', '2026-10-31')).toEqual({
      '2026-10-03': ['Neu|needs-action|12:00'],
      '2026-10-04': ['Neu|completed|12:00'],
      '2026-10-05': ['Neu|needs-action|12:00'],
      '2026-10-06': ['Neu|needs-action|12:00'],
    });
  });

  it('"all" with a new time on a later occurrence shifts the series instead of moving its start there', async () => {
    const master = dailyWithSecondDone();
    const { store, state } = serverLikeStore([master]);
    const third = occurrenceOf(master, '2026-10-05T12:00:00');

    await executeTaskScopeAction(client, store, { type: 'edit_task', task: third, updates: modalPayload(third, { due: '2026-10-05T15:00:00' }) }, 'all');

    expect(state.tasks[0].due).toBe('2026-10-03T15:00:00');
  });

  it('creates the new series before shortening the old one, so a failed create loses nothing', async () => {
    const master = dailyWithSecondDone();
    const { store, state } = serverLikeStore([master]);
    store.createTask = vi.fn().mockRejectedValue(new Error('rejected'));

    await expect(executeTaskScopeAction(client, store, { type: 'edit_task', task: occurrenceOf(master, '2026-10-05T12:00:00'), updates: { title: 'Neu' } }, 'this_and_future')).rejects.toThrow('rejected');
    expect(state.tasks).toEqual([master]);
  });

  it('delete from the first occurrence removes the series instead of leaving an empty one', async () => {
    const master = dailyWithSecondDone();
    const { store } = serverLikeStore([master]);

    await executeTaskScopeAction(client, store, { type: 'delete_task', task: occurrenceOf(master, '2026-10-03T12:00:00') }, 'this_and_future');

    expect(store.deleteTask).toHaveBeenCalledWith(client, 'd');
    expect(store.updateTask).not.toHaveBeenCalled();
  });

  it('refreshes master before writing a single-occurrence override so concurrent server overrides stay intact', async () => {
    const localMaster = makeTask({
      id: 'm-conc',
      title: 'Weekly',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const serverMaster = makeTask({
      ...localMaster,
      recurrenceOverrides: { '2026-10-08T09:00:00': { progress: 'completed' } },
    });
    const { store } = serverLikeStore([localMaster]);
    const concClient = { ...client, getCalendarTask: vi.fn().mockResolvedValue(serverMaster) } as IJMAPClient;

    await executeTaskScopeAction(
      concClient,
      store,
      { type: 'edit_task', task: occurrenceOf(localMaster, '2026-10-15T09:00:00'), updates: { title: 'Edited' } },
      'this',
    );

    expect(concClient.getCalendarTask).toHaveBeenCalledWith('m-conc');
    expect(store.updateTask).toHaveBeenCalledWith(concClient, 'm-conc', {
      'recurrenceOverrides/2026-10-15T09:00:00': { title: 'Edited' },
    });
  });

  it('refreshes master before splitting this_and_future so concurrent later overrides are carried', async () => {
    const localMaster = makeTask({
      id: 'm-split-conc',
      title: 'Weekly',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const serverMaster = makeTask({
      ...localMaster,
      recurrenceOverrides: { '2026-10-22T09:00:00': { progress: 'completed' } },
    });
    const { store } = serverLikeStore([localMaster]);
    const concClient = { ...client, getCalendarTask: vi.fn().mockResolvedValue(serverMaster) } as IJMAPClient;

    await executeTaskScopeAction(
      concClient,
      store,
      { type: 'edit_task', task: occurrenceOf(localMaster, '2026-10-15T09:00:00'), updates: { title: 'New Series' } },
      'this_and_future',
    );

    expect(concClient.getCalendarTask).toHaveBeenCalledWith('m-split-conc');
    expect(store.createTask).toHaveBeenCalledWith(
      concClient,
      expect.objectContaining({
        title: 'New Series',
        recurrenceOverrides: { '2026-10-22T09:00:00': { progress: 'completed' } },
      }),
    );
    expect(store.updateTask).toHaveBeenCalledWith(
      concClient,
      'm-split-conc',
      expect.objectContaining({ 'recurrenceOverrides/2026-10-22T09:00:00': null }),
    );
  });

  it('routes read-before-write through the owning login client for a secondary login task', async () => {
    const localMaster = makeTask({
      id: 'acct-2::m-multi',
      localAccountId: 'acct-2',
      calendarIds: { 'acct-2::cal-2': true },
      title: 'Weekly',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const rawServerMaster = makeTask({
      id: 'm-multi',
      calendarIds: { 'cal-2': true },
      title: 'Weekly',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
      recurrenceOverrides: { '2026-10-08T09:00:00': { progress: 'completed' } },
    });
    const primaryClient = { getCalendarTask: vi.fn() } as unknown as IJMAPClient;
    const secondaryClient = { getCalendarTask: vi.fn().mockResolvedValue(rawServerMaster) } as unknown as IJMAPClient;
    setClientLookup((id) => (id === 'acct-2' ? secondaryClient : undefined));
    try {
      const { store } = serverLikeStore([localMaster]);
      const occ = occurrenceOf(localMaster, '2026-10-15T09:00:00');
      const ok = await executeTaskScopeAction(
        primaryClient,
        store,
        { type: 'edit_task', task: occ, updates: { title: 'Edited' } },
        'this',
      );
      expect(ok).toBe(true);
      expect(primaryClient.getCalendarTask).not.toHaveBeenCalled();
      expect(secondaryClient.getCalendarTask).toHaveBeenCalledWith('m-multi');
      expect(store.updateTask).toHaveBeenCalledWith(primaryClient, 'acct-2::m-multi', {
        'recurrenceOverrides/2026-10-15T09:00:00': { title: 'Edited' },
      });
    } finally {
      setClientLookup(() => undefined);
    }
  });

  it('writes only changed fields into a single-occurrence override and skips no-op edits', async () => {
    const master = makeTask({
      id: 'm-min',
      title: 'Weekly',
      description: 'Notes',
      priority: 5,
      progress: 'needs-action',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const { store } = serverLikeStore([master]);
    const occ = occurrenceOf(master, '2026-10-08T09:00:00');

    // Full modal payload where only title changed.
    const ok = await executeTaskScopeAction(
      client,
      store,
      {
        type: 'edit_task',
        task: occ,
        updates: {
          title: 'Renamed once',
          description: 'Notes',
          priority: 5,
          progress: 'needs-action',
          due: '2026-10-08T09:00:00',
          showWithoutTime: false,
          recurrenceRules: master.recurrenceRules,
        },
      },
      'this',
    );
    expect(ok).toBe(true);
    expect(store.updateTask).toHaveBeenCalledWith(client, 'm-min', {
      recurrenceOverrides: { '2026-10-08T09:00:00': { title: 'Renamed once' } },
    });

    // No-op edit: nothing changed -> no write at all.
    (store.updateTask as ReturnType<typeof vi.fn>).mockClear();
    const noopOk = await executeTaskScopeAction(
      client,
      store,
      {
        type: 'edit_task',
        task: occ,
        updates: {
          title: 'Weekly',
          description: 'Notes',
          priority: 5,
          progress: 'needs-action',
          due: '2026-10-08T09:00:00',
        },
      },
      'this',
    );
    expect(noopOk).toBe(true);
    expect(store.updateTask).not.toHaveBeenCalled();
  });

  it('returns false and leaves the old series intact when a plugin cancels createTask on this_and_future', async () => {
    const master = makeTask({
      id: 'm-plugin',
      title: 'Weekly',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const store: TaskStoreOperations = {
      tasks: [master],
      createTask: vi.fn().mockResolvedValue(null),
      updateTask: vi.fn().mockResolvedValue(true),
      deleteTask: vi.fn().mockResolvedValue(true),
    };

    const ok = await executeTaskScopeAction(
      client,
      store,
      { type: 'edit_task', task: occurrenceOf(master, '2026-10-15T09:00:00'), updates: { title: 'Blocked' } },
      'this_and_future',
    );
    expect(ok).toBe(false);
    expect(store.updateTask).not.toHaveBeenCalled();
    expect(store.deleteTask).not.toHaveBeenCalled();
  });

  it('returns false when a plugin cancels updateTask or deleteTask', async () => {
    const master = makeTask({
      id: 'm-plugin-2',
      title: 'Weekly',
      due: '2026-10-01T09:00:00',
      showWithoutTime: false,
      recurrenceRules: [createRecurrenceRule('weekly')],
    });
    const store: TaskStoreOperations = {
      tasks: [master],
      createTask: vi.fn().mockResolvedValue(null),
      updateTask: vi.fn().mockResolvedValue(false),
      deleteTask: vi.fn().mockResolvedValue(false),
    };

    expect(
      await executeTaskScopeAction(
        client,
        store,
        { type: 'edit_task', task: occurrenceOf(master, '2026-10-15T09:00:00'), updates: { title: 'Blocked' } },
        'this',
      ),
    ).toBe(false);
    expect(
      await executeTaskScopeAction(
        client,
        store,
        { type: 'delete_task', task: occurrenceOf(master, '2026-10-15T09:00:00') },
        'all',
      ),
    ).toBe(false);
  });

  function makeCountedMaster(): CalendarTask {
    return makeTask({ id: 'm', title: 'C', due: '2026-10-01T09:00:00', recurrenceRules: [createRecurrenceRule('weekly', { count: 4 })] });
  }
});

describe('a timed task series and the clock change', () => {
  // Moving a timed series is wall-clock arithmetic: 10:00 stays 10:00 when the
  // change lies on the other side of a DST switch than the series' start
  // Berlin leaves summer time on 2026-10-25.

  const client = {} as IJMAPClient;
  let originalTZ: string | undefined;
  beforeEach(() => { originalTZ = process.env.TZ; process.env.TZ = 'Europe/Berlin'; });
  afterEach(() => { process.env.TZ = originalTZ; });

  function series(overrides: Partial<CalendarTask> = {}): CalendarTask {
    return {
      id: 'm', '@type': 'Task', uid: 'm', title: 'Water plants', description: '',
      start: '2026-10-20T10:00:00', due: '2026-10-20T10:00:00', showWithoutTime: false, timeZone: 'Europe/Berlin',
      progress: 'needs-action', priority: 0, calendarIds: { c: true },
      recurrenceRules: [createRecurrenceRule('weekly')], ...overrides,
    } as unknown as CalendarTask;
  }

  function store(tasks: CalendarTask[]): TaskStoreOperations {
    return {
      tasks,
      updateTask: vi.fn().mockResolvedValue(undefined),
      createTask: vi.fn().mockImplementation(async (_c, t) => ({ id: 'n', ...t } as CalendarTask)),
      deleteTask: vi.fn().mockResolvedValue(undefined),
    };
  }

  const occurrence = (master: CalendarTask, at: string): CalendarTask =>
    ({ ...master, id: `m:${at}`, seriesId: 'm', recurrenceId: at, due: at });

  describe('moving a timed task series across a DST switch', () => {
    it('"all": a winter occurrence moved a week later moves the summer series a week, still at 10:00', async () => {
      const master = series();
      const s = store([master]);
      await executeTaskScopeAction(client, s, { type: 'edit_task', task: occurrence(master, '2026-11-03T10:00:00'), updates: { due: '2026-11-10T10:00:00' } }, 'all');
      expect(s.updateTask).toHaveBeenCalledWith(client, 'm', { due: '2026-10-27T10:00:00', start: '2026-10-27T10:00:00' });
    });

    it('"this and following": overrides from summer time keep their 10:00 in the new series', async () => {
      const master = series({ recurrenceOverrides: { '2026-11-10T10:00:00': { title: 'Big pot' } } as CalendarTask['recurrenceOverrides'] });
      const s = store([master]);
      await executeTaskScopeAction(client, s, { type: 'edit_task', task: occurrence(master, '2026-10-20T10:00:00'), updates: { due: '2026-11-04T10:00:00' } }, 'this_and_future');
      const created = vi.mocked(s.createTask).mock.calls[0][1];
      expect(created.due).toBe('2026-11-04T10:00:00');
      expect(created.start).toBe('2026-11-04T10:00:00');
      expect(Object.keys(created.recurrenceOverrides ?? {})).toEqual(['2026-11-25T10:00:00']);
    });
  });
});

describe('an all-day task series against a store that applies patches', () => {
  /** Store double that applies JMAP patches the way the server would (RFC 8620 §5.3 patch paths). */
  function createPatchingStore(tasks: CalendarTask[]): TaskStoreOperations & { patches: Record<string, unknown>[] } {
    const store = {
      tasks,
      patches: [] as Record<string, unknown>[],
      async updateTask(_client: IJMAPClient, id: string, updates: Partial<CalendarTask>) {
        store.patches.push(updates as Record<string, unknown>);
        store.tasks = store.tasks.map((t) => {
          if (t.id !== id) return t;
          const next: Record<string, unknown> = { ...t };
          for (const [k, v] of Object.entries(updates)) {
            if (k.startsWith('recurrenceOverrides/')) {
              next.recurrenceOverrides = { ...(next.recurrenceOverrides as object), [k.slice(20)]: v };
            } else {
              next[k] = v;
            }
          }
          return next as unknown as CalendarTask;
        });
      },
      createTask: async () => { throw new Error('unexpected'); },
      deleteTask: async () => { throw new Error('unexpected'); },
    };
    return store;
  }

  const range = { start: new Date('2026-09-28T00:00:00'), end: new Date('2026-10-04T23:59:59') };

  describe('editing a single occurrence of an all-day recurring task', () => {
    it('writes a recurrence override on the series', async () => {
      const master = {
        id: 'm1', '@type': 'Task', uid: 'm1', title: 'Müll rausbringen', description: '',
        due: '2026-09-28', showWithoutTime: true, progress: 'needs-action', priority: 0,
        recurrenceRules: [createRecurrenceRule('daily')], calendarIds: { 'cal-1': true },
      } as unknown as CalendarTask;
      const store = createPatchingStore([master]);

      const occurrence = groupTasksByDueDay(store.tasks, range).get('2026-09-30')![0];
      await executeTaskScopeAction({} as IJMAPClient, store, {
        type: 'edit_task',
        task: occurrence,
        updates: { title: 'Sperrmüll', due: '2026-10-01', showWithoutTime: true },
      }, 'this');

      expect(store.patches).toEqual([{
        recurrenceOverrides: {
          '2026-09-30T00:00:00': { title: 'Sperrmüll', due: '2026-10-01T00:00:00' },
        },
      }]);
      const after = groupTasksByDueDay(store.tasks, range);
      expect(after.get('2026-09-30')).toBeUndefined();
      expect(after.get('2026-10-01')!.map((t) => t.title)).toContain('Sperrmüll');
    });
  });
});
