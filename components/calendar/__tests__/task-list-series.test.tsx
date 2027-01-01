import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import { createRecurrenceRule } from '@/lib/recurrence-rule';

import { TaskListView } from '@/components/calendar/task-list-view';
import { filterTasksForList } from '@/lib/calendar-tasks';

// The task list shows a series as its first open occurrence under the series'
// id, so opening or deleting it targets that occurrence in the scope dialog
// rather than falling back to the master's first date.
const series = (overrides: Partial<CalendarTask> = {}) => ({
  id: 's1',
  '@type': 'Task',
  calendarIds: { c1: true },
  title: 'Bins',
  due: '2026-09-20T00:00:00',
  showWithoutTime: true,
  progress: 'needs-action',
  recurrenceRules: [createRecurrenceRule('weekly')],
  ...overrides,
}) as CalendarTask;

const calendars = [
  { id: 'c1', name: 'Tasks', color: '#123456', isTasksOnly: true },
  { id: 'c2', name: 'Work', color: '#654321', isTasksOnly: true },
] as unknown as Calendar[];

describe('filterTasksForList with a series', () => {
  it('shows a series at its first open occurrence, under the series id', () => {
    const [listed] = filterTasksForList([series({
      recurrenceOverrides: { '2026-09-20T00:00:00': { progress: 'completed' } } as CalendarTask['recurrenceOverrides'],
    })], [], 'all');
    expect(listed).toMatchObject({ id: 's1', seriesId: 's1', recurrenceId: '2026-09-27T00:00:00', due: '2026-09-27', progress: 'needs-action' });
  });

  it('shows a series with nothing left open as it is', () => {
    const done = series({ progress: 'completed' });
    expect(filterTasksForList([done], [], 'all')).toEqual([done]);
  });
});

describe('TaskListView actions on a listed series', () => {
  it('passes the displayed open occurrence on row click, button click, Delete, and context menu Open/Due/Delete', () => {
    const raw = series({
      start: '2026-09-18T00:00:00',
      due: '2026-09-20T00:00:00',
      recurrenceOverrides: { '2026-09-18T00:00:00': { progress: 'completed' } } as CalendarTask['recurrenceOverrides'],
    });
    const expectedOpen = expect.objectContaining({
      id: 's1',
      seriesId: 's1',
      recurrenceId: '2026-09-25T00:00:00',
      due: '2026-09-27',
    });
    const onSelectTask = vi.fn();
    const onToggleComplete = vi.fn();
    const onDeleteTask = vi.fn();
    const onSetDue = vi.fn();
    const onMoveTask = vi.fn();
    render(
      <TaskListView
        tasks={[raw]}
        calendars={calendars}
        moveLists={calendars}
        filter="all"
        onSelectTask={onSelectTask}
        onToggleComplete={onToggleComplete}
        onDeleteTask={onDeleteTask}
        onSetDue={onSetDue}
        onMoveTask={onMoveTask}
      />,
    );

    const titleBtn = screen.getByText('Bins').closest('button')!;
    const row = titleBtn.closest('[data-task-id="s1"]')!;

    fireEvent.click(row);
    fireEvent.click(titleBtn);
    expect(onSelectTask).toHaveBeenNthCalledWith(1, expectedOpen);
    expect(onSelectTask).toHaveBeenNthCalledWith(2, expectedOpen);

    titleBtn.focus();
    fireEvent.keyDown(titleBtn, { key: 'Delete' });
    expect(onDeleteTask).toHaveBeenNthCalledWith(1, expectedOpen);

    fireEvent.contextMenu(row);
    const menu = screen.getByRole('menu');
    fireEvent.click(within(menu).getByText('task_open'));
    expect(onSelectTask).toHaveBeenNthCalledWith(3, expectedOpen);

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByTestId('task-menu-due'));
    fireEvent.click(screen.getByText('tasks.due_tomorrow'));
    expect(onSetDue).toHaveBeenCalledWith(expectedOpen, 'tomorrow');

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByTestId('task-menu-delete'));
    expect(onDeleteTask).toHaveBeenNthCalledWith(2, expectedOpen);

    fireEvent.contextMenu(row);
    fireEvent.click(screen.getByTestId('task-menu-move'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Work' }));
    expect(onMoveTask).toHaveBeenCalledWith(raw, 'c2');
  });
});

describe('a question asked in a task\'s row', () => {
  it('is withdrawn when the task leaves the list', () => {
    const onGone = vi.fn();
    const list = (filter: 'all' | 'completed') => (
      <TaskListView tasks={[series()]} calendars={calendars} filter={filter} onSelectTask={vi.fn()} onToggleComplete={vi.fn()}
        asking={{ taskId: 's1', question: <p>Delete?</p>, onGone }} />
    );
    const { rerender } = render(list('all'));
    expect(screen.getByText('Delete?')).toBeInTheDocument();
    expect(onGone).not.toHaveBeenCalled();
    rerender(list('completed'));
    expect(onGone).toHaveBeenCalled();
  });
});
