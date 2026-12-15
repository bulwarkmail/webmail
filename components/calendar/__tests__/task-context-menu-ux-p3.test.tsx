import { fireEvent, render, screen, within } from '@testing-library/react';
import { useSettingsStore } from '@/stores/settings-store';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';

// pim-p3-10: a right-click on a task did nothing, and Del did nothing either.

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'en',
  useFormatter: () => ({
    dateTime: (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en-US', options).format(d),
  }),
}));

import { TaskListView } from '../task-list-view';
import { dueFor } from '../task-context-menu';
import { createRecurrenceRule } from '@/lib/recurrence-rule';

const calendars = [
  { id: 'home', name: 'Home', color: '#123456', isTasksOnly: true },
  { id: 'work', name: 'Work', color: '#654321', isTasksOnly: true },
] as unknown as Calendar[];

const task = {
  id: 't1', title: 'Pay the dentist invoice', calendarIds: { home: true }, progress: 'needs-action',
  priority: 0, due: null, showWithoutTime: true,
} as unknown as CalendarTask;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 4, 15, 0)); // Wednesday
});
afterEach(() => vi.useRealTimers());

function renderList(listTasks: CalendarTask[] = [task]) {
  const props = {
    onSelectTask: vi.fn(), onToggleComplete: vi.fn(), onDeleteTask: vi.fn(), onSetDue: vi.fn(), onMoveTask: vi.fn(),
  };
  render(<TaskListView tasks={listTasks} calendars={calendars} filter="all" moveLists={calendars} {...props} />);
  return props;
}

describe('the task menu (pim-p3-10)', () => {
  it('opens on right-click with Open, Mark as complete, Due date, Move to list and Delete', () => {
    const props = renderList();
    fireEvent.contextMenu(screen.getByText('Pay the dentist invoice'));
    const menu = screen.getByRole('menu');
    const labels = within(menu).getAllByRole('menuitem').map((i) => i.textContent ?? '');
    expect(labels[0]).toContain('task_open');
    expect(labels[1]).toBe('tasks.mark_complete');
    expect(labels).toEqual(expect.arrayContaining(['tasks.due_date', 'move_to_list']));
    expect(labels.at(-1)).toBe('tasks.deleteDel');

    fireEvent.click(within(menu).getByText('tasks.mark_complete'));
    expect(props.onToggleComplete).toHaveBeenCalledWith(task);
  });

  it('sets a due date and moves the task to another list from the submenus', () => {
    const props = renderList();
    fireEvent.contextMenu(screen.getByText('Pay the dentist invoice'));
    fireEvent.click(screen.getByTestId('task-menu-due'));
    fireEvent.click(screen.getByText('tasks.due_tomorrow'));
    expect(props.onSetDue).toHaveBeenCalledWith(task, 'tomorrow');

    fireEvent.contextMenu(screen.getByText('Pay the dentist invoice'));
    fireEvent.click(screen.getByTestId('task-menu-move'));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Work' }));
    expect(props.onMoveTask).toHaveBeenCalledWith(task, 'work');
  });

  it('deletes the focused task with Del', () => {
    const props = renderList();
    const open = screen.getByText('Pay the dentist invoice').closest('button')!;
    open.focus();
    fireEvent.keyDown(open, { key: 'Delete' });
    expect(props.onDeleteTask).toHaveBeenCalledWith(task);
  });

  it('works out the new day, keeping a task\'s time', () => {
    expect(dueFor(task, 'today')).toEqual({ due: '2026-11-04', showWithoutTime: true });
    expect(dueFor(task, 'next-week')).toEqual({ due: '2026-11-09', showWithoutTime: true });
    expect(dueFor({ due: '2026-10-01T09:30:00', showWithoutTime: false }, 'tomorrow')).toEqual({ due: '2026-11-05T09:30:00', showWithoutTime: false });
    expect(dueFor({ due: '2026-10-01', showWithoutTime: true }, 'none')).toEqual({ due: null, showWithoutTime: true });
  });

  it('offers "No due date" for a plain dated task, but hides it for a recurring task', () => {
    const dated = { ...task, id: 't2', title: 'Single dated', due: '2026-11-10' } as unknown as CalendarTask;
    const recurring = {
      ...task,
      id: 't3',
      title: 'Weekly standup',
      due: '2026-11-10T00:00:00',
      recurrenceRules: [createRecurrenceRule('weekly')],
    } as unknown as CalendarTask;
    renderList([dated, recurring]);

    fireEvent.contextMenu(screen.getByText('Single dated'));
    fireEvent.click(screen.getByTestId('task-menu-due'));
    expect(screen.getByText('due_none')).toBeTruthy();

    fireEvent.contextMenu(screen.getByText('Weekly standup'));
    fireEvent.click(screen.getByTestId('task-menu-due'));
    expect(screen.queryByText('due_none')).toBeNull();
    expect(screen.getByText('tasks.due_tomorrow')).toBeTruthy();
  });
});

describe('dueFor time zones', () => {
  const previousTimeZone = useSettingsStore.getState().timeZone;

  beforeEach(() => {
    useSettingsStore.setState({ timeZone: 'Europe/Berlin' });
  });

  afterEach(() => {
    useSettingsStore.setState({ timeZone: previousTimeZone });
  });

  it.each([
    ['2027-01-15T14:00:00', new Date(2027, 6, 15), '2027-07-15T13:00:00'],
    ['2027-07-15T13:00:00', new Date(2027, 0, 15), '2027-01-15T14:00:00'],
  ])('preserves local due time when rescheduling %s', (due, now, expected) => {
    const task = {
      due,
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    };

    expect(dueFor(task, 'today', now)).toEqual({
      due: expected,
      showWithoutTime: false,
    });
  });

  it('preserves the displayed time across midnight', () => {
    const task = {
      due: '2027-07-15T23:30:00',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    };

    expect(dueFor(task, 'today', new Date(2027, 6, 20))).toEqual({
      due: '2027-07-19T23:30:00',
      showWithoutTime: false,
    });
  });
});
