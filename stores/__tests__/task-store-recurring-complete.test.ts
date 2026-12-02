import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useTaskStore } from '../task-store';
import type { CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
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
