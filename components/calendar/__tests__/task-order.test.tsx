import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { useToastStore } from '@/stores/toast-store';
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
    useSettingsStore.setState({ taskSortOrder: 'manual' });
  });

  afterEach(() => {
    vi.useRealTimers();
    useSettingsStore.setState({ taskSortOrder: 'default' });
    useTaskStore.setState({ tasks: [] });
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
    const batchUpdateCalendarTasks = vi.fn(() => new Promise<void>((_, reject) => { rejectWrite = reject; }));
    const client = { batchUpdateCalendarTasks } as unknown as IJMAPClient;

    const patch = taskSortOrderPatch(t2, 50);
    const pending = useTaskStore.getState().reorderTasks(client, [{
      id: 't2',
      patch,
      beforeICalendar: t2.iCalendar,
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
    // A(0) and C(2) are overdue; B(1) is far in the future (hidden by filter="overdue").
    const tasks = [
      makeTask('a', 'Overdue A', 'cal1', 0, { due: '2020-01-01' }),
      makeTask('b', 'Future B', 'cal1', 1, { due: '2099-01-01' }),
      makeTask('c', 'Overdue C', 'cal1', 2, { due: '2020-01-02' }),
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

    // Move C up (before A): no room before 0, so C, A and hidden B all renumber together.
    const cBtn = document.querySelector<HTMLButtonElement>('[data-task-focus="c"]')!;
    fireEvent.keyDown(cBtn, { key: 'ArrowUp', altKey: true });

    expect(onReorderTasks).toHaveBeenCalledTimes(1);
    const updates = onReorderTasks.mock.calls[0][0];
    expect(updates.map((u: { task: CalendarTask; afterOrder: number }) => [u.task.id, u.afterOrder])).toEqual([
      ['c', 65_536],
      ['a', 131_072],
      ['b', 196_608],
    ]);
  });

  it('replaces the previous reorder toast on a second move and refreshes tasks on partial server failure', async () => {
    vi.useRealTimers();
    const t1 = makeTask('t1', 'First', 'cal1', 100);
    const t2 = makeTask('t2', 'Second', 'cal1', 200);
    const t3 = makeTask('t3', 'Third', 'cal1', 300);
    useTaskStore.setState({ tasks: [t1, t2, t3] });

    const batchUpdateCalendarTasks = vi.fn().mockResolvedValue(undefined);
    const getCalendarTasks = vi.fn().mockResolvedValue([
      makeTask('t1', 'First', 'cal1', 65_536),
      makeTask('t2', 'Second', 'cal1', 200),
      makeTask('t3', 'Third', 'cal1', 300),
    ]);
    const client = { batchUpdateCalendarTasks, getCalendarTasks } as unknown as IJMAPClient;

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
      await Promise.resolve();
      result.current.handleReorderTasks([{
        task: t3, beforeOrder: 300, afterOrder: 150, beforeICalendar: t3.iCalendar,
        patch: taskSortOrderPatch(t3, 150),
      }]);
      await Promise.resolve();
    });

    const toasts = useToastStore.getState().toasts;
    expect(toasts).toHaveLength(1);
    expect(toasts[0].group).toBe('task-order');

    // Undo reverts only the last move (t3 back to 300; t2 stays 50).
    await act(async () => {
      toasts[0].action?.onClick();
      await Promise.resolve();
    });
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't3')!)).toBe(300);
    expect(getTaskSortOrder(useTaskStore.getState().tasks.find((t) => t.id === 't2')!)).toBe(50);

    // Partial failure: error toast appears, tasks are NOT rolled back to stale numbers,
    // and fetchTasks re-reads the server's actual state.
    batchUpdateCalendarTasks.mockRejectedValueOnce(markPartialTaskUpdateError(new Error('partial')));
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
});
