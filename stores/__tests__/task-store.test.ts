import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTaskStore } from '../task-store';
import { useSettingsStore } from '../settings-store';
import type { CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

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
        name: 'does not assign a time zone when completing a task',
        task: {},
        updates: { progress: 'completed' },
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
        name: 'does not assign a time zone when moving between lists',
        task: {},
        updates: { calendarIds: { 'cal-2': true } },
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

    it('updates a task and preserves unchanged fields', async () => {
      const task = makeTask({ id: 't3', title: 'Original Title' });
      useTaskStore.setState({ tasks: [task] });

      await useTaskStore.getState().updateTask(mockClient as IJMAPClient, 't3', { title: 'Updated Title' });

      expect(mockClient.updateCalendarTask).toHaveBeenCalledWith('t3', { title: 'Updated Title' });
      const updated = useTaskStore.getState().tasks.find((t) => t.id === 't3');
      expect(updated?.title).toBe('Updated Title');
      expect(updated?.progress).toBe('needs-action');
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
