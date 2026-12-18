import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTaskStore } from '../task-store';
import { useSettingsStore } from '../settings-store';
import type { CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { clearAllHooks, taskHooks } from '@/lib/plugin-hooks';
import { createRecurrenceRule } from '@/lib/recurrence-rule';
import { groupTasksByDueDay } from '@/lib/calendar-tasks';

function makeTask(overrides: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id: 'task-1',
    calendarIds: { 'cal-1': true },
    '@type': 'Task',
    uid: 'task-uid-1',
    title: 'Test task',
    description: '',
    due: '2026-09-08T10:00:00',
    start: null,
    duration: null,
    timeZone: null,
    showWithoutTime: false,
    progress: 'needs-action',
    priority: 0,
    privacy: 'public',
    keywords: null,
    categories: null,
    color: null,
    created: '2026-09-01T10:00:00Z',
    updated: '2026-09-01T10:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    ...overrides,
  };
}

describe('task-store', () => {
  let mockClient: Partial<IJMAPClient>;

  beforeEach(() => {
    useTaskStore.setState({
      tasks: [],
      selectedTaskId: null,
      filter: 'all',
      showCompleted: false,
      isLoading: false,
      error: null,
    });

    mockClient = {
      getCalendarTasks: vi.fn().mockResolvedValue([makeTask()]),
      createCalendarTask: vi.fn().mockImplementation(async (t) => makeTask({ id: 'task-created', ...t })),
      updateCalendarTask: vi.fn().mockResolvedValue(undefined),
      deleteCalendarTask: vi.fn().mockResolvedValue(undefined),
    };
  });

  describe('fetchTasks', () => {
    // A fetch answered after a later one started (or after the store was
    // cleared for another account) must not put its list back.
    function heldClient() {
      const answers: { resolve: (tasks: CalendarTask[]) => void; reject: (error: Error) => void }[] = [];
      const client = {
        ...mockClient,
        getCalendarTasks: vi.fn().mockImplementation(() => new Promise<CalendarTask[]>((resolve, reject) => {
          answers.push({ resolve, reject });
        })),
      } as IJMAPClient;
      return { client, answers };
    }

    it('drops the answer of a fetch that a later one overtook', async () => {
      const { client, answers } = heldClient();
      const first = useTaskStore.getState().fetchTasks(client);
      const second = useTaskStore.getState().fetchTasks(client);
      answers[1].resolve([makeTask({ id: 'new' })]);
      await second;
      answers[0].resolve([makeTask({ id: 'old' })]);
      await first;

      expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['new']);
      expect(useTaskStore.getState().isLoading).toBe(false);
    });

    it('drops the error of a fetch that a later one overtook', async () => {
      const { client, answers } = heldClient();
      const first = useTaskStore.getState().fetchTasks(client);
      const second = useTaskStore.getState().fetchTasks(client);
      answers[1].resolve([makeTask({ id: 'new' })]);
      await second;
      answers[0].reject(new Error('late'));
      await first;

      expect(useTaskStore.getState().error).toBeNull();
      expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['new']);
    });

    it('drops the answer of a fetch still under way when the store is cleared', async () => {
      const { client, answers } = heldClient();
      const pending = useTaskStore.getState().fetchTasks(client);
      useTaskStore.getState().clearTasks();
      answers[0].resolve([makeTask({ id: 'other-account' })]);
      await pending;

      expect(useTaskStore.getState().tasks).toEqual([]);
      expect(useTaskStore.getState().isLoading).toBe(false);
    });
  });

  describe('toggleTaskComplete', () => {
    it('toggles needs-action to completed without sending progressUpdated in payload (#958)', async () => {
      const task = makeTask({ id: 't1', progress: 'needs-action' });
      useTaskStore.setState({ tasks: [task] });

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, task);

      expect(mockClient.updateCalendarTask).toHaveBeenCalledTimes(1);
      const [calledId, calledUpdates] = (mockClient.updateCalendarTask as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(calledId).toBe('t1');
      expect(calledUpdates).toEqual({
        progress: 'completed',
      });
      // Stalwart rejects progressUpdated with invalidProperties error
      expect(calledUpdates).not.toHaveProperty('progressUpdated');

      const updatedTask = useTaskStore.getState().tasks.find((t) => t.id === 't1');
      expect(updatedTask?.progress).toBe('completed');
    });

    it('toggles completed back to needs-action without sending progressUpdated in payload', async () => {
      const task = makeTask({ id: 't2', progress: 'completed' });
      useTaskStore.setState({ tasks: [task] });

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, task);

      expect(mockClient.updateCalendarTask).toHaveBeenCalledTimes(1);
      const [calledId, calledUpdates] = (mockClient.updateCalendarTask as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(calledId).toBe('t2');
      expect(calledUpdates).toEqual({
        progress: 'needs-action',
      });
      expect(calledUpdates).not.toHaveProperty('progressUpdated');

      const updatedTask = useTaskStore.getState().tasks.find((t) => t.id === 't2');
      expect(updatedTask?.progress).toBe('needs-action');
    });
  });

  describe('task due time zones (#1974)', () => {
    const due = '2026-09-09T17:00:00';

    const cases: {
      name: string;
      task: Partial<CalendarTask>;
      updates: Partial<CalendarTask>;
      expected: Partial<CalendarTask>;
    }[] = [
      {
        name: 'assigns the user time zone when rescheduling a floating task',
        task: {},
        updates: { due, showWithoutTime: false },
        expected: { timeZone: 'Europe/Berlin' },
      },
      {
        name: 'preserves an existing time zone when rescheduling',
        task: { timeZone: 'Europe/Zurich' },
        updates: { due, showWithoutTime: false },
        expected: {},
      },
      {
        name: 'leaves an unchanged floating due untouched',
        task: {},
        updates: { due: '2026-09-08T10:00:00', showWithoutTime: false },
        expected: {},
      },
      {
        name: 'does not assign a time zone when changing the title',
        task: {},
        updates: { title: 'Renamed task' },
        expected: {},
      },
      {
        name: 'assigns a time zone when adding a time to an all-day task',
        task: { due: '2026-09-08T00:00:00', showWithoutTime: true },
        updates: { due, showWithoutTime: false },
        expected: { timeZone: 'Europe/Berlin' },
      },
      {
        name: 'does not reinterpret an existing floating start',
        task: { start: '2026-09-08T09:00:00' },
        updates: { due, showWithoutTime: false },
        expected: {},
      },
      {
        name: 'respects an explicitly floating due',
        task: {},
        updates: { due, showWithoutTime: false, timeZone: null },
        expected: {},
      },
      {
        name: 'does not assign a time zone to a date-only due',
        task: {},
        updates: { due: '2026-09-09', showWithoutTime: true },
        expected: {},
      },
    ];

    it.each(cases)('$name', async ({ task, updates, expected }) => {
      const previous = useSettingsStore.getState().timeZone;
      useSettingsStore.setState({ timeZone: 'Europe/Berlin' });

      try {
        const original = makeTask(task);
        useTaskStore.setState({ tasks: [original] });

        await useTaskStore.getState().updateTask(
          mockClient as IJMAPClient,
          original.id,
          updates,
        );

        const patch = { ...updates, ...expected };

        expect(mockClient.updateCalendarTask).toHaveBeenCalledTimes(1);
        expect(mockClient.updateCalendarTask).toHaveBeenCalledWith(
          original.id,
          patch,
        );

        expect(useTaskStore.getState().tasks[0]).toMatchObject({
          ...original,
          ...patch,
          updated: expect.any(String),
        });
      } finally {
        useSettingsStore.setState({ timeZone: previous });
      }
    });
  });

  describe('CRUD operations', () => {
    it('fetches tasks and updates store state', async () => {
      await useTaskStore.getState().fetchTasks(mockClient as IJMAPClient, ['cal-1']);

      expect(mockClient.getCalendarTasks).toHaveBeenCalledWith(['cal-1']);
      expect(useTaskStore.getState().tasks).toHaveLength(1);
      expect(useTaskStore.getState().isLoading).toBe(false);
      expect(useTaskStore.getState().error).toBeNull();
    });

    it('creates a task and appends to store', async () => {
      const created = await useTaskStore.getState().createTask(mockClient as IJMAPClient, { title: 'New Task' });

      expect(mockClient.createCalendarTask).toHaveBeenCalledWith({ title: 'New Task' });
      expect(created?.id).toBe('task-created');
      expect(useTaskStore.getState().tasks).toContainEqual(created);
    });

    it('reloads the list when a move to a shared calendar gives the task a new id (#1204)', async () => {
      useTaskStore.setState({ tasks: [makeTask({ id: 't5' })], selectedTaskId: 't5' });
      (mockClient.updateCalendarTask as ReturnType<typeof vi.fn>).mockResolvedValue('acct-2:new');
      (mockClient.getCalendarTasks as ReturnType<typeof vi.fn>).mockResolvedValue([makeTask({ id: 'acct-2:new' })]);

      await useTaskStore.getState().updateTask(mockClient as IJMAPClient, 't5', { calendarIds: { 'acct-2:cal-s': true } });

      expect(useTaskStore.getState().tasks.map((t) => t.id)).toEqual(['acct-2:new']);
      expect(useTaskStore.getState().selectedTaskId).toBe('acct-2:new');
    });

    it('deletes a task and resets selectedTaskId if selected', async () => {
      const task = makeTask({ id: 't4' });
      useTaskStore.setState({ tasks: [task], selectedTaskId: 't4' });

      await useTaskStore.getState().deleteTask(mockClient as IJMAPClient, 't4');

      expect(mockClient.deleteCalendarTask).toHaveBeenCalledWith('t4');
      expect(useTaskStore.getState().tasks).toHaveLength(0);
      expect(useTaskStore.getState().selectedTaskId).toBeNull();
    });
  });
});

describe('plugin hooks', () => {
  // Plugins hear about loaded, created, changed, deleted and checked-off tasks
  // and filter changes; the before-hooks run ahead of the server call and can
  // stop the change.

  function makeTask(overrides: Partial<CalendarTask> = {}): CalendarTask {
    return {
      id: 't1',
      calendarIds: { 'cal-1': true },
      '@type': 'Task',
      uid: 'task-uid-1',
      title: 'Write report',
      description: '',
      due: '2026-09-08T10:00:00',
      progress: 'needs-action',
      priority: 0,
      keywords: null,
      ...overrides,
    } as CalendarTask;
  }

  let client: IJMAPClient;

  beforeEach(() => {
    clearAllHooks();
    useTaskStore.setState({ tasks: [], selectedTaskId: null, filter: 'all', showCompleted: false, isLoading: false, error: null });
    client = {
      getCalendarTasks: vi.fn().mockResolvedValue([makeTask()]),
      createCalendarTask: vi.fn(async (t: Partial<CalendarTask>) => makeTask({ ...t, id: 'created' })),
      updateCalendarTask: vi.fn().mockResolvedValue(undefined),
      deleteCalendarTask: vi.fn().mockResolvedValue(undefined),
    } as never;
  });

  describe('onTasksLoaded', () => {
    it('reports the fetched tasks as views', async () => {
      const handler = vi.fn();
      taskHooks.onTasksLoaded.register('t', handler);
      await useTaskStore.getState().fetchTasks(client);
      expect(handler).toHaveBeenCalledTimes(1);
      expect(handler.mock.calls[0][0]).toEqual([
        expect.objectContaining({ id: 't1', title: 'Write report', isComplete: false, calendarId: 'cal-1' }),
      ]);
    });

    it('stays quiet when loading failed', async () => {
      vi.mocked(client.getCalendarTasks).mockRejectedValue(new Error('boom'));
      const handler = vi.fn();
      taskHooks.onTasksLoaded.register('t', handler);
      await useTaskStore.getState().fetchTasks(client);
      expect(handler).not.toHaveBeenCalled();
    });
  });

  describe('create, update and delete', () => {
    it('asks before creating and reports the created task', async () => {
      const before = vi.fn((view) => {
        expect(client.createCalendarTask).not.toHaveBeenCalled();
        expect(view).toMatchObject({ title: 'New task' });
        return true;
      });
      taskHooks.onBeforeTaskCreate.register('t', before);
      const after = vi.fn();
      taskHooks.onTaskCreate.register('t', after);

      await useTaskStore.getState().createTask(client, { title: 'New task', calendarIds: { 'cal-1': true } });

      expect(before).toHaveBeenCalledTimes(1);
      expect(after).toHaveBeenCalledTimes(1);
      expect(after.mock.calls[0][0]).toMatchObject({ id: 'created', title: 'New task' });
    });

    it('creates nothing when a plugin says no', async () => {
      taskHooks.onBeforeTaskCreate.register('t', () => false);
      const after = vi.fn();
      taskHooks.onTaskCreate.register('t', after);

      const created = await useTaskStore.getState().createTask(client, { title: 'New task' });

      expect(created).toBeNull();
      expect(client.createCalendarTask).not.toHaveBeenCalled();
      expect(useTaskStore.getState().tasks).toEqual([]);
      expect(after).not.toHaveBeenCalled();
    });

    it('asks before changing and reports the changed task', async () => {
      useTaskStore.setState({ tasks: [makeTask()] });
      const before = vi.fn(() => {
        expect(client.updateCalendarTask).not.toHaveBeenCalled();
        return true;
      });
      taskHooks.onBeforeTaskUpdate.register('t', before);
      const after = vi.fn();
      taskHooks.onTaskUpdate.register('t', after);

      expect(await useTaskStore.getState().updateTask(client, 't1', { title: 'Renamed' })).toBe(true);

      expect(before).toHaveBeenCalledWith({ taskId: 't1', patch: { title: 'Renamed' } });
      expect(after).toHaveBeenCalledTimes(1);
      expect(after.mock.calls[0][0]).toMatchObject({ id: 't1', title: 'Renamed' });
    });

    it('leaves the task alone when a plugin says no', async () => {
      useTaskStore.setState({ tasks: [makeTask()] });
      taskHooks.onBeforeTaskUpdate.register('t', () => false);
      const after = vi.fn();
      taskHooks.onTaskUpdate.register('t', after);

      expect(await useTaskStore.getState().updateTask(client, 't1', { title: 'Renamed' })).toBe(false);

      expect(client.updateCalendarTask).not.toHaveBeenCalled();
      expect(useTaskStore.getState().tasks[0].title).toBe('Write report');
      expect(after).not.toHaveBeenCalled();
    });

    it('does not report a change the server refused', async () => {
      useTaskStore.setState({ tasks: [makeTask()] });
      vi.mocked(client.updateCalendarTask).mockRejectedValue(new Error('boom'));
      const after = vi.fn();
      taskHooks.onTaskUpdate.register('t', after);
      await expect(useTaskStore.getState().updateTask(client, 't1', { title: 'X' })).rejects.toThrow('boom');
      expect(after).not.toHaveBeenCalled();
    });

    it('asks before deleting and reports the deleted task with its title', async () => {
      useTaskStore.setState({ tasks: [makeTask()] });
      const before = vi.fn(() => {
        expect(client.deleteCalendarTask).not.toHaveBeenCalled();
        return true;
      });
      taskHooks.onBeforeTaskDelete.register('t', before);
      const after = vi.fn();
      taskHooks.onTaskDelete.register('t', after);

      expect(await useTaskStore.getState().deleteTask(client, 't1')).toBe(true);

      expect(before).toHaveBeenCalledWith({ taskId: 't1', title: 'Write report' });
      expect(after).toHaveBeenCalledWith({ taskId: 't1', title: 'Write report' });
    });

    it('keeps the task when a plugin says no, and reports no failed delete', async () => {
      useTaskStore.setState({ tasks: [makeTask()] });
      taskHooks.onBeforeTaskDelete.register('t', () => false);
      const after = vi.fn();
      taskHooks.onTaskDelete.register('t', after);

      expect(await useTaskStore.getState().deleteTask(client, 't1')).toBe(false);
      expect(client.deleteCalendarTask).not.toHaveBeenCalled();
      expect(useTaskStore.getState().tasks).toHaveLength(1);

      clearAllHooks();
      taskHooks.onTaskDelete.register('t', after);
      vi.mocked(client.deleteCalendarTask).mockRejectedValue(new Error('boom'));
      await expect(useTaskStore.getState().deleteTask(client, 't1')).rejects.toThrow('boom');
      expect(after).not.toHaveBeenCalled();
    });
  });

  describe('onTaskToggleComplete', () => {
    it('reports the new state after the server took it, and not as an update', async () => {
      const task = makeTask();
      useTaskStore.setState({ tasks: [task] });
      const toggled = vi.fn((_payload: unknown) => {
        expect(client.updateCalendarTask).toHaveBeenCalled();
      });
      taskHooks.onTaskToggleComplete.register('t', toggled);
      const updated = vi.fn();
      taskHooks.onTaskUpdate.register('t', updated);

      await useTaskStore.getState().toggleTaskComplete(client, task);
      await useTaskStore.getState().toggleTaskComplete(client, { ...task, progress: 'completed' });

      expect(toggled.mock.calls.map((c) => c[0])).toEqual([
        { taskId: 't1', complete: true },
        { taskId: 't1', complete: false },
      ]);
      expect(updated).not.toHaveBeenCalled();
    });

    it('stays quiet when the server refused', async () => {
      const task = makeTask();
      vi.mocked(client.updateCalendarTask).mockRejectedValue(new Error('boom'));
      const toggled = vi.fn();
      taskHooks.onTaskToggleComplete.register('t', toggled);
      await expect(useTaskStore.getState().toggleTaskComplete(client, task)).rejects.toThrow('boom');
      expect(toggled).not.toHaveBeenCalled();
    });
  });

  describe('onTaskFilterChange', () => {
    it('reports filter and show-completed changes, but not unchanged values', () => {
      const handler = vi.fn();
      taskHooks.onTaskFilterChange.register('t', handler);
      useTaskStore.getState().setFilter('all');
      useTaskStore.getState().setShowCompleted(false);
      expect(handler).not.toHaveBeenCalled();

      useTaskStore.getState().setFilter('overdue');
      useTaskStore.getState().setShowCompleted(true);
      expect(handler.mock.calls.map((c) => c[0])).toEqual([
        { filter: 'overdue', showCompleted: false },
        { filter: 'overdue', showCompleted: true },
      ]);
    });
  });
});

describe('recurring and shared tasks', () => {
  function makeTask(overrides: Partial<CalendarTask> = {}): CalendarTask {
    return {
      id: 'task-1',
      calendarIds: { 'cal-1': true },
      '@type': 'Task',
      uid: 'task-uid-1',
      title: 'Test task',
      description: '',
      due: '2026-09-20',
      start: null,
      duration: null,
      timeZone: null,
      showWithoutTime: true,
      progress: 'needs-action',
      priority: 0,
      privacy: 'public',
      keywords: null,
      categories: null,
      color: null,
      created: '2026-09-01T10:00:00Z',
      updated: '2026-09-01T10:00:00Z',
      recurrenceRules: null,
      alerts: null,
      relatedTo: null,
      ...overrides,
    };
  }

  describe('task-store recurring toggleTaskComplete', () => {
    let mockClient: Partial<IJMAPClient>;

    beforeEach(() => {
      useTaskStore.setState({
        tasks: [],
        selectedTaskId: null,
        filter: 'all',
        showCompleted: false,
        isLoading: false,
        error: null,
      });

      mockClient = {
        updateCalendarTask: vi.fn().mockResolvedValue(undefined),
      };
    });

    const calls = () => (mockClient.updateCalendarTask as ReturnType<typeof vi.fn>).mock.calls;
    const tickSeries = async (id: string) => {
      const series = useTaskStore.getState().tasks.find((t) => t.id === id)!;
      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, series);
    };

    // Ticking off a series completes one occurrence, the first still open,
    // and leaves the series where it is: the done date stays done in the
    // calendar, and the rule keeps its start.
    it('completes the first open occurrence of a series, not the series, and leaves its dates alone', async () => {
      useTaskStore.setState({ tasks: [makeTask({ id: 't-walk', due: '2026-09-20', recurrenceRules: [createRecurrenceRule('daily')] })] });

      await tickSeries('t-walk');

      expect(calls()).toEqual([['t-walk', { recurrenceOverrides: { '2026-09-20T00:00:00': { progress: 'completed' } } }]]);
      expect(useTaskStore.getState().tasks[0]).toMatchObject({ due: '2026-09-20', progress: 'needs-action' });
    });

    it('completes the next occurrence on the next tick', async () => {
      useTaskStore.setState({ tasks: [makeTask({ id: 't-timed', due: '2026-09-21T09:30:00', showWithoutTime: false, recurrenceRules: [createRecurrenceRule('weekly')] })] });

      await tickSeries('t-timed');
      await tickSeries('t-timed');

      expect(calls()[1]).toEqual(['t-timed', { 'recurrenceOverrides/2026-09-28T09:30:00': { progress: 'completed' } }]);
    });

    it('completes an occurrence of a series that has a start but no due date', async () => {
      useTaskStore.setState({ tasks: [makeTask({ id: 't-start', due: null, start: '2026-09-20T08:00:00', showWithoutTime: false, recurrenceRules: [createRecurrenceRule('weekly')] })] });

      await tickSeries('t-start');

      expect(calls()).toEqual([['t-start', { recurrenceOverrides: { '2026-09-20T08:00:00': { progress: 'completed' } } }]]);
    });

    it('completes the occurrence keyed by start when a series has both start and due', async () => {
      useTaskStore.setState({ tasks: [makeTask({
        id: 't-span',
        start: '2026-09-16T00:00:00',
        due: '2026-09-18T00:00:00',
        recurrenceRules: [{ ...createRecurrenceRule('weekly'), byDay: [{ day: 'we' }] }],
      })] });

      await tickSeries('t-span');

      expect(calls()).toEqual([['t-span', { recurrenceOverrides: { '2026-09-16T00:00:00': { progress: 'completed' } } }]]);
      expect(useTaskStore.getState().tasks[0]).toMatchObject({ start: '2026-09-16T00:00:00', due: '2026-09-18T00:00:00', progress: 'needs-action' });
    });

    it('completes a series that has neither a due date nor a start', async () => {
      useTaskStore.setState({ tasks: [makeTask({ id: 't-undated', due: null, start: null, recurrenceRules: [createRecurrenceRule('daily')] })] });

      await tickSeries('t-undated');

      expect(calls()).toEqual([['t-undated', { progress: 'completed' }]]);
    });

    it('completes the series with its last occurrence, keeping the count', async () => {
      useTaskStore.setState({ tasks: [makeTask({ id: 't-count', due: '2026-09-20T00:00:00', recurrenceRules: [createRecurrenceRule('daily', { count: 3 })] })] });

      for (let i = 0; i < 3; i++) await tickSeries('t-count');

      expect(calls().map((c) => c[1])).toEqual([
        { recurrenceOverrides: { '2026-09-20T00:00:00': { progress: 'completed' } } },
        { 'recurrenceOverrides/2026-09-21T00:00:00': { progress: 'completed' } },
        { 'recurrenceOverrides/2026-09-22T00:00:00': { progress: 'completed' }, progress: 'completed' },
      ]);
      expect(useTaskStore.getState().tasks[0]).toMatchObject({ due: '2026-09-20T00:00:00', progress: 'completed', recurrenceRules: [expect.objectContaining({ count: 3 })] });
    });

    it('reopens a completed series when one of its occurrences is reopened', async () => {
      const done = { progress: 'completed' as const };
      useTaskStore.setState({ tasks: [makeTask({
        id: 't-done', due: '2026-09-20T00:00:00', progress: 'completed',
        recurrenceRules: [createRecurrenceRule('daily', { count: 1 })],
        recurrenceOverrides: { '2026-09-20T00:00:00': done },
      })] });
      const [occurrence] = groupTasksByDueDay(useTaskStore.getState().tasks, { start: new Date(2026, 8, 20), end: new Date(2026, 8, 20) }).get('2026-09-20')!;

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, occurrence);

      expect(calls()).toEqual([['t-done', { 'recurrenceOverrides/2026-09-20T00:00:00': { progress: 'needs-action' }, progress: 'needs-action' }]]);
      expect(useTaskStore.getState().tasks[0].progress).toBe('needs-action');
    });

    it('completes an individual occurrence with recurrenceOverrides without mutating master series interval', async () => {
      const master = makeTask({
        id: 't-walk',
        title: 'Lauf 🚶',
        due: '2026-09-20T07:00:00',
        showWithoutTime: false,
        progress: 'needs-action',
        recurrenceRules: [createRecurrenceRule('weekly')],
      });
      useTaskStore.setState({ tasks: [master] });

      const occurrence: CalendarTask = {
        ...master,
        id: 't-walk:2026-09-27T07:00:00',
        seriesId: 't-walk',
        recurrenceId: '2026-09-27T07:00:00',
        due: '2026-09-27T07:00:00',
      };

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, occurrence);

      expect(mockClient.updateCalendarTask).toHaveBeenCalledTimes(1);
      const [calledId, calledUpdates] = (mockClient.updateCalendarTask as ReturnType<typeof vi.fn>).mock.calls[0];
      // Master task must be targeted, NEVER the synthetic occurrence ID!
      expect(calledId).toBe('t-walk');
      expect(calledUpdates).toMatchObject({
        recurrenceOverrides: {
          '2026-09-27T07:00:00': {
            progress: 'completed',
          },
        },
      });

      const updatedMaster = useTaskStore.getState().tasks.find((t) => t.id === 't-walk');
      expect(updatedMaster?.recurrenceOverrides?.['2026-09-27T07:00:00']).toMatchObject({
        progress: 'completed',
      });
    });

    it('uncompletes an occurrence if it was already completed', async () => {
      const master = makeTask({
        id: 't-walk',
        title: 'Lauf 🚶',
        due: '2026-09-20T07:00:00',
        showWithoutTime: false,
        progress: 'needs-action',
        recurrenceRules: [createRecurrenceRule('weekly')],
        recurrenceOverrides: {
          '2026-09-27T07:00:00': { progress: 'completed' },
        },
      });
      useTaskStore.setState({ tasks: [master] });

      const occurrence: CalendarTask = {
        ...master,
        id: 't-walk:2026-09-27T07:00:00',
        seriesId: 't-walk',
        recurrenceId: '2026-09-27T07:00:00',
        due: '2026-09-27T07:00:00',
        progress: 'completed',
      };

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, occurrence);

      expect(mockClient.updateCalendarTask).toHaveBeenCalledTimes(1);
      const [calledId, calledUpdates] = (mockClient.updateCalendarTask as ReturnType<typeof vi.fn>).mock.calls[0];
      expect(calledId).toBe('t-walk');
      expect(calledUpdates).toMatchObject({
        'recurrenceOverrides/2026-09-27T07:00:00': {
          progress: 'needs-action',
        },
      });
    });

    it('completes an occurrence of an all-day series with a recurrence override', async () => {
      const master = makeTask({
        id: 't-bin',
        due: '2026-09-20',
        showWithoutTime: true,
        recurrenceRules: [createRecurrenceRule('weekly')],
      });
      useTaskStore.setState({ tasks: [master] });
      const occurrence: CalendarTask = {
        ...master,
        id: 't-bin:2026-09-27T00:00:00',
        seriesId: 't-bin',
        recurrenceId: '2026-09-27T00:00:00',
        due: '2026-09-27',
      };

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, occurrence);

      expect(mockClient.updateCalendarTask).toHaveBeenCalledWith('t-bin', {
        recurrenceOverrides: {
          '2026-09-27T00:00:00': expect.objectContaining({ progress: 'completed' }),
        },
      });
      expect(useTaskStore.getState().tasks[0].recurrenceOverrides?.['2026-09-27T00:00:00']).toMatchObject({
        progress: 'completed',
      });
    });

    it('completes the first occurrence of an all-day series with an override when passed as occurrence', async () => {
      const master = makeTask({
        id: 't-bin',
        due: '2026-09-20',
        showWithoutTime: true,
        recurrenceRules: [createRecurrenceRule('weekly')],
      });
      useTaskStore.setState({ tasks: [master] });
      const current: CalendarTask = {
        ...master,
        id: 't-bin:2026-09-20T00:00:00',
        seriesId: 't-bin',
        recurrenceId: '2026-09-20T00:00:00',
      };

      await useTaskStore.getState().toggleTaskComplete(mockClient as IJMAPClient, current);

      expect(mockClient.updateCalendarTask).toHaveBeenCalledWith('t-bin', {
        recurrenceOverrides: {
          '2026-09-20T00:00:00': expect.objectContaining({ progress: 'completed' }),
        },
      });
      expect(useTaskStore.getState().tasks[0].recurrenceOverrides?.['2026-09-20T00:00:00']).toMatchObject({
        progress: 'completed',
      });
    });
  });

  // A shared account's task has the id `<accountId>:<id>` and its own id there
  // in originalId (#1204).
  describe('task-store toggleTaskComplete for tasks in a shared calendar', () => {
    const sharedFields = { calendarIds: { 'acct-2:cal-s': true }, originalId: 't-shared', accountId: 'acct-2', isShared: true };

    it('completes a shared task under its namespaced id', async () => {
      const shared = makeTask({ id: 'acct-2:t-shared', ...sharedFields });
      useTaskStore.setState({ tasks: [shared] });
      const client = { updateCalendarTask: vi.fn().mockResolvedValue(undefined) } as Partial<IJMAPClient>;

      await useTaskStore.getState().toggleTaskComplete(client as IJMAPClient, shared);

      expect(client.updateCalendarTask).toHaveBeenCalledWith('acct-2:t-shared', { progress: 'completed' });
      expect(useTaskStore.getState().tasks[0].progress).toBe('completed');
    });

    it('completes an occurrence of a shared series on the series', async () => {
      const series = makeTask({
        id: 'acct-2:t-shared', ...sharedFields,
        due: '2026-09-20', recurrenceRules: [createRecurrenceRule('daily')],
      });
      useTaskStore.setState({ tasks: [series] });
      const client = { updateCalendarTask: vi.fn().mockResolvedValue(undefined) } as Partial<IJMAPClient>;
      const [occurrence] = groupTasksByDueDay([series], { start: new Date(2026, 8, 22), end: new Date(2026, 8, 22) }).get('2026-09-22')!;

      await useTaskStore.getState().toggleTaskComplete(client as IJMAPClient, occurrence);

      expect(client.updateCalendarTask).toHaveBeenCalledWith('acct-2:t-shared', {
        recurrenceOverrides: { '2026-09-22T00:00:00': { progress: 'completed' } },
      });
      expect(useTaskStore.getState().tasks[0].recurrenceOverrides?.['2026-09-22T00:00:00']).toEqual({ progress: 'completed' });
    });
  });

  describe('task-store updateTask with override patch paths', () => {
    it('removes an override patched to null, so the reloaded view does not break', async () => {
      const master = makeTask({
        id: 't-split',
        due: '2026-10-07T09:00:00',
        showWithoutTime: false,
        recurrenceRules: [createRecurrenceRule('weekly')],
        recurrenceOverrides: { '2026-10-21T09:00:00': { progress: 'completed' }, '2026-10-07T09:00:00': { title: 'early' } },
      });
      useTaskStore.setState({ tasks: [master] });
      const client = { updateCalendarTask: vi.fn().mockResolvedValue(undefined) } as Partial<IJMAPClient>;

      await useTaskStore.getState().updateTask(client as IJMAPClient, 't-split', { 'recurrenceOverrides/2026-10-21T09:00:00': null } as never);

      const task = useTaskStore.getState().tasks[0];
      expect(task.recurrenceOverrides).toEqual({ '2026-10-07T09:00:00': { title: 'early' } });
      expect(() => groupTasksByDueDay([task], { start: new Date('2026-10-01'), end: new Date('2026-10-31') })).not.toThrow();
    });

    it('refreshes the master before toggling an occurrence so a concurrent server override is preserved', async () => {
      const localMaster = makeTask({
        id: 't-concurrent',
        due: '2026-10-07T09:00:00',
        showWithoutTime: false,
        recurrenceRules: [createRecurrenceRule('weekly')],
      });
      const serverMaster = makeTask({
        ...localMaster,
        recurrenceOverrides: { '2026-10-14T09:00:00': { progress: 'completed' } },
      });
      const occurrence = { ...localMaster, id: 't-concurrent:2026-10-07T09:00:00', seriesId: 't-concurrent', recurrenceId: '2026-10-07T09:00:00' };
      useTaskStore.setState({ tasks: [localMaster] });

      const client = {
        getCalendarTask: vi.fn().mockResolvedValue(serverMaster),
        updateCalendarTask: vi.fn().mockResolvedValue('t-concurrent'),
      } as Partial<IJMAPClient>;

      await useTaskStore.getState().toggleTaskComplete(client as IJMAPClient, occurrence);

      expect(client.getCalendarTask).toHaveBeenCalledWith('t-concurrent');
      expect(client.updateCalendarTask).toHaveBeenCalledWith('t-concurrent', {
        'recurrenceOverrides/2026-10-07T09:00:00': { progress: 'completed' },
      });
      expect(useTaskStore.getState().tasks[0].recurrenceOverrides).toEqual({
        '2026-10-14T09:00:00': { progress: 'completed' },
        '2026-10-07T09:00:00': { progress: 'completed' },
      });
    });

    it('falls back to the local master when getCalendarTask returns null', async () => {
      const localMaster = makeTask({
        id: 't-fallback',
        due: '2026-10-07T09:00:00',
        showWithoutTime: false,
        recurrenceRules: [createRecurrenceRule('weekly')],
      });
      const occurrence = { ...localMaster, id: 't-fallback:2026-10-07T09:00:00', seriesId: 't-fallback', recurrenceId: '2026-10-07T09:00:00' };
      useTaskStore.setState({ tasks: [localMaster] });

      const client = {
        getCalendarTask: vi.fn().mockResolvedValue(null),
        updateCalendarTask: vi.fn().mockResolvedValue('t-fallback'),
      } as Partial<IJMAPClient>;

      await useTaskStore.getState().toggleTaskComplete(client as IJMAPClient, occurrence);

      expect(client.getCalendarTask).toHaveBeenCalledWith('t-fallback');
      expect(client.updateCalendarTask).toHaveBeenCalledWith('t-fallback', {
        recurrenceOverrides: { '2026-10-07T09:00:00': { progress: 'completed' } },
      });
    });

    it('ticking a series completes the first occurrence still open on the server', async () => {
      const localMaster = makeTask({
        id: 't-series-fresh',
        due: '2026-10-07T09:00:00',
        showWithoutTime: false,
        recurrenceRules: [createRecurrenceRule('weekly')],
      });
      // Another device already ticked off 10-07.
      const serverMaster = makeTask({
        ...localMaster,
        recurrenceOverrides: { '2026-10-07T09:00:00': { progress: 'completed' } },
      });
      useTaskStore.setState({ tasks: [localMaster] });

      const client = {
        getCalendarTask: vi.fn().mockResolvedValue(serverMaster),
        updateCalendarTask: vi.fn().mockResolvedValue('t-series-fresh'),
      } as Partial<IJMAPClient>;

      await useTaskStore.getState().toggleTaskComplete(client as IJMAPClient, localMaster);

      expect(client.updateCalendarTask).toHaveBeenCalledWith('t-series-fresh', {
        'recurrenceOverrides/2026-10-14T09:00:00': { progress: 'completed' },
      });
    });

    it('does not read a task without recurrence back before toggling it', async () => {
      const task = makeTask({ id: 't-single' });
      useTaskStore.setState({ tasks: [task] });

      const client = {
        getCalendarTask: vi.fn().mockResolvedValue(task),
        updateCalendarTask: vi.fn().mockResolvedValue('t-single'),
      } as Partial<IJMAPClient>;

      await useTaskStore.getState().toggleTaskComplete(client as IJMAPClient, task);

      expect(client.getCalendarTask).not.toHaveBeenCalled();
      expect(client.updateCalendarTask).toHaveBeenCalledWith('t-single', { progress: 'completed' });
    });
  });
});
