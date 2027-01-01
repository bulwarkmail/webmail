import { act, fireEvent, render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { LIVE_REGION_IDS, resetAnnouncerForTests } from '@/lib/announce';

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
});
