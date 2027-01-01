import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { useToastStore } from '@/stores/toast-store';
import { useOfflineStore } from '@/lib/offline/state';
import { bumpStoreEpoch } from '@/lib/store-epoch';
import { LIVE_REGION_IDS, resetAnnouncerForTests } from '@/lib/announce';
import { markPartialTaskUpdateError } from '@/lib/jmap/calendars';
import { useCalendarTaskActions } from '../use-calendar-task-actions';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, params?: Record<string, unknown>) =>
    params ? `${key}:${JSON.stringify(params)}` : key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date) => d.toISOString().slice(0, 10),
  }),
}));

import { TaskListView } from '../task-list-view';
import { TaskSortButton } from '../task-toolbar';
import { getTaskSortOrder, taskSortOrderPatch } from '@/lib/task-order';

function makeCalendar(id: string, name: string, writable = true): Calendar {
  return {
    id,
    name,
    color: '#3b82f6',
    isDefault: id === 'cal1',
    isVisible: true,
    isSubscribed: true,
    sortOrder: 0,
    myRights: {
      mayReadFreeBusy: true,
      mayReadItems: true,
      mayWriteAll: writable,
      mayWriteOwn: writable,
      mayUpdatePrivate: writable,
      mayRSVP: writable,
      mayAdmin: false,
      mayShare: false,
      mayDelete: false,
    },
  } as unknown as Calendar;
}

function makeTask(id: string, title: string, calendarId = 'cal1', order?: number, extra: Partial<CalendarTask> = {}): CalendarTask {
  return {
    id,
    uid: `uid-${id}`,
    '@type': 'Task',
    calendarIds: { [calendarId]: true },
    title,
    description: '',
    due: null,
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
    created: '2026-12-20T00:00:00Z',
    updated: '2026-12-20T00:00:00Z',
    recurrenceRules: null,
    alerts: null,
    relatedTo: null,
    ...(order !== undefined ? { iCalendar: { name: 'vtodo', properties: [['x-apple-sort-order', {}, 'unknown', String(order)]] } } : {}),
    ...extra,
  };
}

describe('TaskListView custom order', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    resetAnnouncerForTests();
    useOfflineStore.setState({ browserOffline: false, startedOffline: false, downServers: [] });
    useTaskStore.setState({ accountClients: null });
    useSettingsStore.setState({ taskSortOrder: 'manual' });
  });

  afterEach(() => {
    vi.useRealTimers();
    useOfflineStore.setState({ browserOffline: false, startedOffline: false, downServers: [] });
    useTaskStore.setState({ accountClients: null });
    useSettingsStore.setState({ taskSortOrder: 'default' });
    useTaskStore.getState().clearTasks();
    useToastStore.getState().clearToasts();
  });

  it('shows drag handles on writable lists and hides them on read-only shared lists', () => {
    const rw = makeCalendar('rw', 'Personal', true);
    const ro = makeCalendar('ro', 'Shared RO', false);
    const tasks = [
      makeTask('t1', 'Own 1', 'rw', 100),
      makeTask('t2', 'Own 2', 'rw', 200),
      makeTask('r1', 'ReadOnly 1', 'ro', 100),
      makeTask('r2', 'ReadOnly 2', 'ro', 200),
    ];

    render(
      <TaskListView
        tasks={tasks}
        calendars={[rw, ro]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={vi.fn()}
      />,
    );

    const handles = screen.getAllByTestId('task-drag-handle');
    expect(handles.map((el) => el.getAttribute('data-task-handle'))).toEqual(['t1', 't2']);
  });

  it('reorders via Alt+ArrowUp with one update and announces the new position', () => {
    const cal = makeCalendar('cal1', 'Personal', true);
    const tasks = [
      makeTask('t1', 'First', 'cal1', 100),
      makeTask('t2', 'Second', 'cal1', 200),
      makeTask('t3', 'Third', 'cal1', 300),
    ];
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={tasks}
        calendars={[cal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    const thirdBtn = document.querySelector<HTMLButtonElement>('[data-task-focus="t3"]')!;
    fireEvent.keyDown(thirdBtn, { key: 'ArrowUp', altKey: true });

    expect(onReorderTasks).toHaveBeenCalledTimes(1);
    const updates = onReorderTasks.mock.calls[0][0];
    expect(updates).toHaveLength(1);
    expect(updates[0].task.id).toBe('t3');
    expect(updates[0].afterOrder).toBe(150);

    act(() => { vi.advanceTimersByTime(100); });
    const live = document.getElementById(LIVE_REGION_IDS.polite);
    expect(live?.textContent).toContain('tasks.moved_position');
    expect(live?.textContent).toContain('"position":2');
    expect(live?.textContent).toContain('"total":3');
  });

  it('shows Move up / Move down in the context menu for writable tasks and omits them for read-only tasks', () => {
    const rw = makeCalendar('rw', 'Personal', true);
    const ro = makeCalendar('ro', 'Shared RO', false);
    const tasks = [
      makeTask('t1', 'First', 'rw', 100),
      makeTask('t2', 'Second', 'rw', 200),
      makeTask('r1', 'RO 1', 'ro', 100),
      makeTask('r2', 'RO 2', 'ro', 200),
    ];
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={tasks}
        calendars={[rw, ro]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    // Right-click writable second task -> Move up enabled, Move down disabled.
    const row2 = document.querySelector('[data-task-id="t2"]')!;
    fireEvent.contextMenu(row2);
    const moveUp = screen.getByTestId('task-menu-move-up');
    const moveDown = screen.getByTestId('task-menu-move-down');
    expect(moveUp).not.toBeDisabled();
    expect(moveDown).toBeDisabled();
    fireEvent.click(moveUp);
    expect(onReorderTasks).toHaveBeenCalledTimes(1);

    // Right-click read-only task -> no Move up / Move down items.
    const roRow = document.querySelector('[data-task-id="r2"]')!;
    fireEvent.contextMenu(roRow);
    expect(screen.queryByTestId('task-menu-move-up')).not.toBeInTheDocument();
    expect(screen.queryByTestId('task-menu-move-down')).not.toBeInTheDocument();
  });

  it('switches sort mode through TaskSortButton', () => {
    useSettingsStore.setState({ taskSortOrder: 'default' });
    render(<TaskSortButton />);

    fireEvent.click(screen.getByTestId('task-sort-button'));
    fireEvent.click(screen.getByTestId('task-sort-manual'));
    expect(useSettingsStore.getState().taskSortOrder).toBe('manual');

    fireEvent.click(screen.getByTestId('task-sort-button'));
    fireEvent.click(screen.getByTestId('task-sort-default'));
    expect(useSettingsStore.getState().taskSortOrder).toBe('default');
  });

  it('optimistically updates task order and rolls back only iCalendar on server refusal', async () => {
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    useTaskStore.setState({ tasks: [t1, t2] });

    let rejectWrite!: (err: Error) => void;
    const batchSetTaskSortOrder = vi.fn(() => new Promise<void>((_, reject) => { rejectWrite = reject; }));
    const client = { batchSetTaskSortOrder } as unknown as IJMAPClient;

    const pending = useTaskStore.getState().reorderTasks(client, [{
      id: 't2',
      beforeOrder: 200,
      afterOrder: 50,
    }]);

    // Optimistic state is applied immediately before the server responds.
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't2')!)).toBe(50);

    // Concurrent edit to t1 title happens while t2's write is in flight.
    useTaskStore.setState((s) => ({
      tasks: s.tasks.map((t) => (t.id === 't1' ? { ...t, title: 'Edited concurrently' } : t)),
    }));

    rejectWrite(new Error('forbidden'));
    await expect(pending).rejects.toThrow('forbidden');

    // t2 reverted to 200, t1's concurrent title edit stayed intact.
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't2')!)).toBe(200);
    expect(useTaskStore.getState().tasks.find((t) => t.id === 't1')?.title).toBe('Edited concurrently');
  });

  it('groups multiple lists with section headers in manual mode and keeps subtasks under their parent when moving', () => {
    const cal1 = makeCalendar('cal1', 'Personal', true);
    const cal2 = makeCalendar('cal2', 'Work', true);
    const parent1 = makeTask('p1', 'Parent 1', 'cal1', 100);
    const sub1 = makeTask('s1', 'Sub 1', 'cal1', 100, {
      relatedTo: { [parent1.uid]: { '@type': 'Relation', relation: { parent: true } } },
    });
    const parent2 = makeTask('p2', 'Parent 2', 'cal1', 200);
    const work1 = makeTask('w1', 'Work 1', 'cal2', 100);
    const work2 = makeTask('w2', 'Work 2', 'cal2', 200);
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={[parent1, sub1, parent2, work1, work2]}
        calendars={[cal1, cal2]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    const sections = document.querySelectorAll('[data-task-list-section]');
    expect(Array.from(sections).map((s) => s.getAttribute('data-task-list-section'))).toEqual(['cal1', 'cal2']);

    // Moving Parent 2 up moves only Parent 2 (not Sub 1, not Work tasks).
    const p2Btn = document.querySelector<HTMLButtonElement>('[data-task-focus="p2"]')!;
    fireEvent.keyDown(p2Btn, { key: 'ArrowUp', altKey: true });
    expect(onReorderTasks).toHaveBeenCalledTimes(1);
    const updates = onReorderTasks.mock.calls[0][0];
    expect(updates).toHaveLength(1);
    expect(updates[0].task.id).toBe('p2');
    expect(updates[0].afterOrder).toBe(50);
  });

  it('keeps an existing manual order intact when moving one task in Due date view', () => {
    // Manual order: A(100000), B(200000), C(300000), D(400000).
    // Due date order contradicts it: D, B, A, C.
    useSettingsStore.setState({ taskSortOrder: 'default' });
    const cal = makeCalendar('cal1', 'Personal', true);
    const tasks = [
      makeTask('a', 'Alpha', 'cal1', 100_000, { due: '2026-12-20' }),
      makeTask('b', 'Bravo', 'cal1', 200_000, { due: '2026-12-10' }),
      makeTask('c', 'Charlie', 'cal1', 300_000, { due: '2026-12-30' }),
      makeTask('d', 'Delta', 'cal1', 400_000, { due: '2026-12-01' }),
    ];
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={tasks}
        calendars={[cal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    // Verify Due date order on screen is D, B, A, C.
    const rowIds = Array.from(document.querySelectorAll('[data-task-id]')).map((el) => el.getAttribute('data-task-id'));
    expect(rowIds).toEqual(['d', 'b', 'a', 'c']);

    // Move D down 1 step (behind B): only D is written (250000), leaving A/B/C untouched.
    const dBtn = document.querySelector<HTMLButtonElement>('[data-task-focus="d"]')!;
    fireEvent.keyDown(dBtn, { key: 'ArrowDown', altKey: true });

    expect(onReorderTasks).toHaveBeenCalledTimes(1);
    const updates = onReorderTasks.mock.calls[0][0];
    expect(updates).toHaveLength(1);
    expect(updates[0].task.id).toBe('d');
    expect(updates[0].afterOrder).toBe(250_000);
  });

  it('includes hidden tasks when renumbering under an overdue filter', () => {
    const cal = makeCalendar('cal1', 'Personal', true);
    // A(100) and C(102) are overdue; B(101) is far in the future (hidden by filter="overdue").
    const tasks = [
      makeTask('a', 'Overdue A', 'cal1', 100, { due: '2020-01-01' }),
      makeTask('b', 'Future B', 'cal1', 101, { due: '2099-01-01' }),
      makeTask('c', 'Overdue C', 'cal1', 102, { due: '2020-01-02' }),
    ];
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={tasks}
        calendars={[cal]}
        filter="overdue"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    const visibleIds = Array.from(document.querySelectorAll('[data-task-id]')).map((el) => el.getAttribute('data-task-id'));
    expect(visibleIds).toEqual(['a', 'c']);

    // Move A down (behind C): C(102) -> wait, move C up above A? No room between 100 and 101!
    // Moving A down places A behind C (order 102 + 65536 = 1 write). Instead test tight gap:
    // A(100), B(101, hidden), C(102), D(103, overdue): move D up (between A and C, behind A -> between 100 and 101)!
    const { rerender } = render(
      <TaskListView
        tasks={[
          makeTask('a', 'Overdue A', 'cal1', 100, { due: '2020-01-01' }),
          makeTask('b', 'Future B', 'cal1', 101, { due: '2099-01-01' }),
          makeTask('c', 'Overdue C', 'cal1', 102, { due: '2020-01-02' }),
          makeTask('d', 'Overdue D', 'cal1', 103, { due: '2020-01-03' }),
        ]}
        calendars={[cal]}
        filter="overdue"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );
    void rerender;
    // Move D up one step (behind A, before C -> lands between A(100) and hidden B(101) with 0 gap).
    const dBtn = document.querySelector<HTMLButtonElement>('[data-task-focus="d"]')!;
    fireEvent.keyDown(dBtn, { key: 'ArrowUp', altKey: true });

    expect(onReorderTasks).toHaveBeenCalledTimes(1);
    const updates = onReorderTasks.mock.calls[0][0];
    // C and D swapped; actually moving D up 1 step puts D behind A (visible: A, D, C) -> between A(100) and B(101)!
    expect(updates.map((u: { task: CalendarTask; afterOrder: number }) => [u.task.id, u.afterOrder])).toEqual([
      ['a', 65_536],
      ['d', 131_072],
      ['b', 196_608],
      ['c', 262_144],
    ]);
  });

  it('replaces the previous reorder toast on a second move and refreshes tasks on partial server failure', async () => {
    vi.useRealTimers();
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    const t3 = makeTask('t3', 'Third', 'cal1', 300);
    useTaskStore.setState({ tasks: [t1, t2, t3] });

    const batchSetTaskSortOrder = vi.fn().mockResolvedValue(undefined);
    const getCalendarTasks = vi.fn().mockResolvedValue([
      makeTask('t1', 'First', 'cal1', 65_536),
      makeTask('t2', 'Second', 'cal1', 200),
      makeTask('t3', 'Third', 'cal1', 300),
    ]);
    const client = { batchSetTaskSortOrder, getCalendarTasks } as unknown as IJMAPClient;

    const { result } = renderHook(() => useCalendarTaskActions(
      { t: (k: string) => k, describeError: (_e: unknown, fb: string) => fb, client } as never,
      { taskStore: useTaskStore.getState(), toggleTaskCompleteFn: vi.fn() } as never,
      { setPendingScopeAction: vi.fn(), setShowTaskModal: vi.fn(), editTask: null, setEditTask: vi.fn(), setDeleteAsk: vi.fn() } as never,
      { openEditTaskModal: vi.fn() } as never,
    ));

    // Two moves in a row -> only one toast shown, Undo reverts the second move.
    await act(async () => {
      result.current.handleReorderTasks([{
        task: t2, beforeOrder: 200, afterOrder: 50, beforeICalendar: t2.iCalendar,
        patch: taskSortOrderPatch(t2, 50),
      }]);
      await new Promise((r) => setTimeout(r, 10));
      result.current.handleReorderTasks([{
        task: t3, beforeOrder: 300, afterOrder: 150, beforeICalendar: t3.iCalendar,
        patch: taskSortOrderPatch(t3, 150),
      }]);
      await new Promise((r) => setTimeout(r, 10));
    });

    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].group).toBe('task-order');

    // Undo reverts only the last move (t3 back to 300; t2 stays 50).
    await act(async () => {
      toasts[0].action?.onClick();
      await new Promise((r) => setTimeout(r, 10));
    });
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't3')!)).toBe(300);
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't2')!)).toBe(50);

    // Partial failure: error toast appears, tasks are NOT rolled back to stale numbers,
    // and fetchTasks re-reads the server's actual state.
    batchSetTaskSortOrder.mockRejectedValueOnce(markPartialTaskUpdateError(new Error('partial')));
    await act(async () => {
      result.current.handleReorderTasks([{
        task: t1, beforeOrder: 100, afterOrder: 65_536, beforeICalendar: t1.iCalendar,
        patch: taskSortOrderPatch(t1, 65_536),
      }]);
      await new Promise((r) => setTimeout(r, 20));
    });

    expect(getCalendarTasks).toHaveBeenCalledTimes(1);
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0].type).toBe('error');
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't1')!)).toBe(65_536);
  });

  it('serializes rapid moves, coalesces waiting moves for the same task, and ignores superseded failures', async () => {
    vi.useRealTimers();
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    const t3 = makeTask('t3', 'Third', 'cal1', 300);
    useTaskStore.setState({ tasks: [t1, t2, t3] });

    const resolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const sentCalls: Array<Array<{ id: string; sortOrder: number | null }>> = [];
    const batchSetTaskSortOrder = vi.fn((entries: Array<{ id: string; sortOrder: number | null }>) => {
      sentCalls.push(entries);
      return new Promise<void>((resolve, reject) => { resolvers.push({ resolve, reject }); });
    });
    const client = { batchSetTaskSortOrder } as unknown as IJMAPClient;

    // Move 1 starts immediately on wire (t3 -> 150).
    const m1 = useTaskStore.getState().reorderTasks(client, [{ id: 't3', beforeOrder: 300, afterOrder: 150 }]);
    // Moves 2 and 3 arrive while Move 1 is in flight (t3 -> 50, then t3 -> 25 + t2 -> 120).
    const m2 = useTaskStore.getState().reorderTasks(client, [{ id: 't3', beforeOrder: 150, afterOrder: 50 }]);
    const m3 = useTaskStore.getState().reorderTasks(client, [
      { id: 't3', beforeOrder: 50, afterOrder: 25 },
      { id: 't2', beforeOrder: 200, afterOrder: 120 },
    ]);

    // Only Move 1 has gone out so far!
    expect(sentCalls).toEqual([[{ id: 't3', sortOrder: 150 }]]);

    // Move 1 fails on server -> MUST NOT roll back t3 (superseded by Move 3 at 25)!
    resolvers[0].reject(new Error('transient'));
    await expect(m1).rejects.toThrow('transient');
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't3')!)).toBe(25);

    // Waiting Moves 2 and 3 now go out together as ONE coalesced write (t3 -> 25, t2 -> 120, skipping 50!).
    await new Promise((r) => setTimeout(r, 10));
    expect(sentCalls).toHaveLength(2);
    expect(sentCalls[1]).toEqual([
      { id: 't3', sortOrder: 25 },
      { id: 't2', sortOrder: 120 },
    ]);

    resolvers[1].resolve();
    await Promise.all([m2, m3]);
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't3')!)).toBe(25);
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't2')!)).toBe(120);
  });

  it('does not let an older move response replace a newer notice or revert sort mode', async () => {
    vi.useRealTimers();
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    const t3 = makeTask('t3', 'Third', 'cal1', 300);
    useTaskStore.setState({ tasks: [t1, t2, t3] });
    useSettingsStore.setState({ taskSortOrder: 'default' });

    const resolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const batchSetTaskSortOrder = vi.fn(() => new Promise<void>((resolve, reject) => {
      resolvers.push({ resolve, reject });
    }));
    const client = { batchSetTaskSortOrder, getCalendarTasks: vi.fn().mockResolvedValue([]) } as unknown as IJMAPClient;

    const { result } = renderHook(() => useCalendarTaskActions(
      { t: (k: string) => k, describeError: (_e: unknown, fb: string) => fb, client } as never,
      { taskStore: useTaskStore.getState(), toggleTaskCompleteFn: vi.fn() } as never,
      { setPendingScopeAction: vi.fn(), setShowTaskModal: vi.fn(), editTask: null, setEditTask: vi.fn(), setDeleteAsk: vi.fn() } as never,
      { openEditTaskModal: vi.fn() } as never,
    ));

    // Move 1 switches default -> manual and is still in flight when Move 2 arrives.
    act(() => {
      result.current.handleReorderTasks([{
        task: t3, beforeOrder: 300, afterOrder: 150, beforeICalendar: t3.iCalendar,
        patch: taskSortOrderPatch(t3, 150),
      }]);
      result.current.handleReorderTasks([{
        task: t2, beforeOrder: 200, afterOrder: 50, beforeICalendar: t2.iCalendar,
        patch: taskSortOrderPatch(t2, 50),
      }]);
    });
    expect(useSettingsStore.getState().taskSortOrder).toBe('manual');

    // Move 1 fails while Move 2 is waiting -> Move 1's error toast STILL appears
    // (without flipping taskSortOrder back to default, since Move 2 is newer).
    await act(async () => {
      resolvers[0].reject(new Error('first failed'));
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0].type).toBe('error');
    expect(useSettingsStore.getState().taskSortOrder).toBe('manual');

    // Move 2 then succeeds -> replaces the notice with Move 2's success notice.
    await act(async () => {
      resolvers[1].resolve();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0].type).toBe('success');
  });

  it('drops waiting moves on sign-out and isolates batch epochs across switch-away-and-back', async () => {
    vi.useRealTimers();
    const t1 = makeTask('t1', 'Task 1', 'cal1', 100);
    useTaskStore.setState({ tasks: [t1] });

    const resolvers: Array<{ resolve: () => void; reject: (err: Error) => void }> = [];
    const batchSetTaskSortOrder = vi.fn(() => new Promise<void>((resolve, reject) => {
      resolvers.push({ resolve, reject });
    }));
    const client = { batchSetTaskSortOrder } as unknown as IJMAPClient;

    // Path A: Move 1 in flight, Move 2 waiting, then sign-out -> Move 2 MUST NEVER be sent.
    const m1 = useTaskStore.getState().reorderTasks(client, [{ id: 't1', beforeOrder: 100, afterOrder: 150 }]);
    const m2 = useTaskStore.getState().reorderTasks(client, [{ id: 't1', beforeOrder: 150, afterOrder: 200 }]);
    expect(batchSetTaskSortOrder).toHaveBeenCalledTimes(1);

    bumpStoreEpoch();
    useTaskStore.getState().clearTasks();
    resolvers[0].resolve();
    await Promise.all([m1, m2]);
    await new Promise((r) => setTimeout(r, 15));
    expect(batchSetTaskSortOrder).toHaveBeenCalledTimes(1);

    // Path B: Switch away and back to the SAME client while an old move is still in flight.
    batchSetTaskSortOrder.mockClear();
    resolvers.length = 0;
    useTaskStore.setState({ tasks: [makeTask('t1', 'Task 1', 'cal1', 100)] });
    const oldMove = useTaskStore.getState().reorderTasks(client, [{ id: 't1', beforeOrder: 100, afterOrder: 150 }]);

    // Switch to another account (epoch+1) and back to this account (epoch+2) with the same client.
    bumpStoreEpoch();
    useTaskStore.getState().clearTasks();
    bumpStoreEpoch();
    useTaskStore.setState({ tasks: [makeTask('t1', 'Task 1', 'cal1', 100)] });

    // Trigger Move 2 (100 -> 200) while oldMove is still in flight.
    const move2 = useTaskStore.getState().reorderTasks(client, [{ id: 't1', beforeOrder: 100, afterOrder: 200 }]);
    resolvers[0].resolve(); // oldMove settles
    await oldMove;
    await new Promise((r) => setTimeout(r, 15));
    expect(batchSetTaskSortOrder).toHaveBeenCalledTimes(2);

    resolvers[1].resolve(); // move2 commits 200 on server
    await move2;

    // Now Move 3 (200 -> 300) fails -> MUST roll back to 200 (not 100!).
    const move3 = useTaskStore.getState().reorderTasks(client, [{ id: 't1', beforeOrder: 200, afterOrder: 300 }]);
    await new Promise((r) => setTimeout(r, 15));
    resolvers[2].reject(new Error('fail move 3'));
    await expect(move3).rejects.toThrow('fail move 3');
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't1')!)).toBe(200);
  });

  it('does nothing on a no-op Undo (leaves sort mode and in-flight moves untouched)', async () => {
    vi.useRealTimers();
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    useTaskStore.setState({ tasks: [t1, t2] });
    useSettingsStore.setState({ taskSortOrder: 'default' });

    const resolvers: Array<() => void> = [];
    const batchSetTaskSortOrder = vi.fn(() => new Promise<void>((resolve) => { resolvers.push(resolve); }));
    const client = { batchSetTaskSortOrder, getCalendarTasks: vi.fn().mockResolvedValue([]) } as unknown as IJMAPClient;

    const { result } = renderHook(() => useCalendarTaskActions(
      { t: (k: string) => k, describeError: (_e: unknown, fb: string) => fb, client } as never,
      { taskStore: useTaskStore.getState(), toggleTaskCompleteFn: vi.fn() } as never,
      { setPendingScopeAction: vi.fn(), setShowTaskModal: vi.fn(), editTask: null, setEditTask: vi.fn(), setDeleteAsk: vi.fn() } as never,
      { openEditTaskModal: vi.fn() } as never,
    ));

    // Move 1 auto-switches default -> manual and succeeds.
    act(() => {
      result.current.handleReorderTasks([{
        task: t2, beforeOrder: 200, afterOrder: 50, beforeICalendar: t2.iCalendar,
        patch: taskSortOrderPatch(t2, 50),
      }]);
    });
    await act(async () => {
      resolvers[0]();
      await new Promise((r) => setTimeout(r, 15));
    });
    const undoClick = useToastStore.getState().toasts[0].action!.onClick;

    // Move 2 starts on t2 (50 -> 25), so Move 1's Undo is now a no-op.
    act(() => {
      result.current.handleReorderTasks([{
        task: useTaskStore.getState().tasks.find((t) => t.id === 't2')!,
        beforeOrder: 50, afterOrder: 25, beforeICalendar: undefined,
        patch: taskSortOrderPatch(t2, 25),
      }]);
    });

    // Clicking the stale Undo must NOT revert taskSortOrder to 'default' or suppress Move 2's toast.
    useToastStore.setState({ toasts: [] });
    act(() => { undoClick(); });
    expect(useSettingsStore.getState().taskSortOrder).toBe('manual');

    await act(async () => {
      resolvers[1]();
      await new Promise((r) => setTimeout(r, 15));
    });
    expect(useToastStore.getState().toasts).toHaveLength(1);
    expect(useToastStore.getState().toasts[0].type).toBe('success');
  });

  it('guards in-flight failures, partial reloads, and Undo against account switch / sign-out', async () => {
    vi.useRealTimers();
    const acc1Task = makeTask('a', 'Acc1 Task', 'cal1', 100);
    useTaskStore.setState({ tasks: [acc1Task] });

    let rejectWrite!: (err: Error) => void;
    const batchSetTaskSortOrder = vi.fn(() => new Promise<void>((_, reject) => { rejectWrite = reject; }));
    const getCalendarTasks = vi.fn().mockResolvedValue([acc1Task]);
    const acc1Client = { batchSetTaskSortOrder, getCalendarTasks } as unknown as IJMAPClient;

    const { result } = renderHook(() => useCalendarTaskActions(
      { t: (k: string) => k, describeError: (_e: unknown, fb: string) => fb, client: acc1Client } as never,
      { taskStore: useTaskStore.getState(), toggleTaskCompleteFn: vi.fn() } as never,
      { setPendingScopeAction: vi.fn(), setShowTaskModal: vi.fn(), editTask: null, setEditTask: vi.fn(), setDeleteAsk: vi.fn() } as never,
      { openEditTaskModal: vi.fn() } as never,
    ));

    // Start reorder in Account 1.
    act(() => {
      result.current.handleReorderTasks([{
        task: acc1Task, beforeOrder: 100, afterOrder: 50, beforeICalendar: acc1Task.iCalendar,
        patch: taskSortOrderPatch(acc1Task, 50),
      }]);
    });

    // Switch to Account 2 (which also has task id 'a' with its own order 999!).
    act(() => {
      bumpStoreEpoch();
      useTaskStore.getState().clearTasks();
      useTaskStore.setState({ tasks: [makeTask('a', 'Acc2 Task', 'cal2', 999)] });
    });

    // Account 1's write fails partially after the switch -> must NOT overwrite Acc2 or call Acc1 fetchTasks or show a toast!
    rejectWrite(markPartialTaskUpdateError(new Error('partial')));
    await new Promise((r) => setTimeout(r, 20));

    expect(getCalendarTasks).not.toHaveBeenCalled();
    expect(useToastStore.getState().toasts).toHaveLength(0);
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 'a')!)).toBe(999);
    expect(useTaskStore.getState().tasks.find((t) => t.id === 'a')?.title).toBe('Acc2 Task');
  });

  it('hides drag handles, shortcuts and move menu items while offline', () => {
    useOfflineStore.setState({ browserOffline: true });
    const cal = makeCalendar('cal1', 'Personal', true);
    const tasks = [
      makeTask('t1', 'First', 'cal1', 100),
      makeTask('t2', 'Second', 'cal1', 200),
    ];
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={tasks}
        calendars={[cal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    // Manual order still displays offline, but moving is not offered.
    const rowIds = Array.from(document.querySelectorAll('[data-task-id]')).map((el) => el.getAttribute('data-task-id'));
    expect(rowIds).toEqual(['t1', 't2']);
    expect(screen.queryByTestId('task-drag-handle')).not.toBeInTheDocument();

    const btn2 = document.querySelector<HTMLButtonElement>('[data-task-focus="t2"]')!;
    fireEvent.keyDown(btn2, { key: 'ArrowUp', altKey: true });
    expect(onReorderTasks).not.toHaveBeenCalled();

    fireEvent.contextMenu(document.querySelector('[data-task-id="t2"]')!);
    expect(screen.queryByTestId('task-menu-move-up')).not.toBeInTheDocument();
  });

  it('stops touchstart on drag handle, ignores a second finger, and cancels drag on lost pointer capture', () => {
    const cal = makeCalendar('cal1', 'Personal', true);
    const tasks = [
      makeTask('t1', 'First', 'cal1', 100),
      makeTask('t2', 'Second', 'cal1', 200),
    ];
    const onReorderTasks = vi.fn();

    render(
      <TaskListView
        tasks={tasks}
        calendars={[cal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={onReorderTasks}
      />,
    );

    const h1 = document.querySelector<HTMLButtonElement>('[data-task-handle="t1"]')!;
    const h2 = document.querySelector<HTMLButtonElement>('[data-task-handle="t2"]')!;

    // Long-pressing the drag handle for 600ms must not open the row's context menu.
    vi.useFakeTimers();
    fireEvent.touchStart(h1, { touches: [{ clientX: 100, clientY: 100 }] });
    act(() => { vi.advanceTimersByTime(600); });
    expect(screen.queryByTestId('task-menu-move-down')).not.toBeInTheDocument();
    fireEvent.touchEnd(h1);

    // Long-pressing the row itself still opens the context menu.
    fireEvent.touchStart(document.querySelector('[data-task-id="t1"]')!, { touches: [{ clientX: 50, clientY: 100 }] });
    act(() => { vi.advanceTimersByTime(600); });
    expect(screen.getByTestId('task-menu-move-down')).toBeInTheDocument();
    fireEvent.keyDown(document, { key: 'Escape' });
    vi.useRealTimers();

    // Start touch drag with pointer 1, then touch h2 with pointer 2 -> pointer 2 is ignored.
    fireEvent.pointerDown(h1, { pointerId: 1, pointerType: 'touch', clientY: 100 });
    expect(document.querySelector('[data-task-id="t1"]')!.className).toContain('opacity-50');
    fireEvent.pointerDown(h2, { pointerId: 2, pointerType: 'touch', clientY: 200 });
    expect(document.querySelector('[data-task-id="t1"]')!.className).toContain('opacity-50');
    expect(document.querySelector('[data-task-id="t2"]')!.className).not.toContain('opacity-50');

    // Lost pointer capture for pointer 1 cancels drag cleanly.
    fireEvent.lostPointerCapture(h1, { pointerId: 1 });
    expect(document.querySelector('[data-task-id="t1"]')!.className).not.toContain('opacity-50');
  });

  it('hides drag handles when startedOffline is true and per-login when a second login server is down', () => {
    const cal1 = makeCalendar('acc1::cal1', 'Login 1', true);
    const cal2 = makeCalendar('acc2::cal2', 'Login 2', true);
    const tasks = [
      { ...makeTask('acc1::t1', 'L1 A', 'acc1::cal1', 100), localAccountId: 'acc1' },
      { ...makeTask('acc1::t2', 'L1 B', 'acc1::cal1', 200), localAccountId: 'acc1' },
      { ...makeTask('acc2::t3', 'L2 A', 'acc2::cal2', 100), localAccountId: 'acc2' },
      { ...makeTask('acc2::t4', 'L2 B', 'acc2::cal2', 200), localAccountId: 'acc2' },
    ];
    useTaskStore.setState({
      accountClients: [
        { localAccountId: 'acc1', client: { getServerUrl: () => 'https://online.test' } as never },
        { localAccountId: 'acc2', client: { getServerUrl: () => 'https://down.test' } as never },
      ],
    });
    useOfflineStore.setState({ browserOffline: false, startedOffline: false, downServers: ['https://down.test'] });

    const { rerender } = render(
      <TaskListView
        tasks={tasks}
        calendars={[cal1, cal2]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={vi.fn()}
      />,
    );

    // Online login keeps handles; down login hides handles.
    expect(document.querySelector('[data-task-handle="acc1::t1"]')).toBeInTheDocument();
    expect(document.querySelector('[data-task-handle="acc2::t3"]')).not.toBeInTheDocument();

    // startedOffline hides all handles even when browserOffline is false and downServers is empty.
    useOfflineStore.setState({ browserOffline: false, startedOffline: true, downServers: [] });
    rerender(
      <TaskListView
        tasks={tasks}
        calendars={[cal1, cal2]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={vi.fn()}
      />,
    );
    expect(screen.queryByTestId('task-drag-handle')).not.toBeInTheDocument();
  });

  it('clears pre-4px mouse drag ref when the dragged row disappears so future drags still work', () => {
    const cal = makeCalendar('cal1', 'Personal', true);
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    const t3 = makeTask('t3', 'Third', 'cal1', 300);

    const { rerender } = render(
      <TaskListView
        tasks={[t1, t2, t3]}
        calendars={[cal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={vi.fn()}
      />,
    );

    // Mouse pointerdown on t1 (< 4px move -> dragState is still null, dragRef is set).
    const h1 = document.querySelector<HTMLButtonElement>('[data-task-handle="t1"]')!;
    fireEvent.pointerDown(h1, { pointerId: 1, pointerType: 'mouse', button: 0, clientY: 100 });

    // SSE push removes t1 while pointer is still down -> handle unmounts without pointerup.
    rerender(
      <TaskListView
        tasks={[t2, t3]}
        calendars={[cal]}
        filter="all"
        onSelectTask={vi.fn()}
        onToggleComplete={vi.fn()}
        onReorderTasks={vi.fn()}
      />,
    );

    // Subsequent drag on t2 must still activate cleanly!
    const h2 = document.querySelector<HTMLButtonElement>('[data-task-handle="t2"]')!;
    fireEvent.pointerDown(h2, { pointerId: 2, pointerType: 'touch', clientY: 100 });
    expect(document.querySelector('[data-task-id="t2"]')!.className).toContain('opacity-50');
  });
});
