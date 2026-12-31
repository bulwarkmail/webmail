import { act, render, screen } from '@testing-library/react';
import { useSettingsStore } from '@/stores/settings-store';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';

// Due dates were formatted with date-fns' English month names, so a German
// list read "Oct 30" next to "Überfällig". They follow the app's language.
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
  useLocale: () => 'de',
  useFormatter: () => ({
    dateTime: (d: Date, options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('de-DE', options).format(d),
  }),
}));

import { TaskListView } from '../task-list-view';
import { filterTasksForList } from '@/lib/calendar-tasks';

const calendars = [{ id: 'cal', name: 'Privat', color: '#123456' }] as unknown as Calendar[];

describe('TaskListView pending filter', () => {
  it('shows a synced reminder with no progress in the Pending view', () => {
    const tasks = [
      { id: 'synced', title: 'Synced reminder', calendarIds: { cal: true } },
      { id: 'done', title: 'Completed reminder', calendarIds: { cal: true }, progress: 'completed' },
    ] as unknown as CalendarTask[];

    const props = { tasks, calendars, onSelectTask: vi.fn(), onToggleComplete: vi.fn() };
    const { rerender } = render(<TaskListView {...props} filter="all" />);
    expect(screen.getByText('Synced reminder')).toBeInTheDocument();
    expect(screen.getByText('Completed reminder')).toBeInTheDocument();

    rerender(<TaskListView {...props} filter="pending" />);
    expect(screen.getByText('Synced reminder')).toBeInTheDocument();
    expect(screen.queryByText('Completed reminder')).not.toBeInTheDocument();
  });

  it('includes tasks without explicit progress and excludes completed tasks', () => {
    const tasks = [
      { id: 'imported', calendarIds: { cal: true } },
      { id: 'started', calendarIds: { cal: true }, progress: 'in-process' },
      { id: 'done', calendarIds: { cal: true }, progress: 'completed' },
    ] as unknown as CalendarTask[];

    const pending = filterTasksForList(tasks, [], 'pending');

    expect(pending.map(task => task.id)).toEqual(['imported', 'started']);
  });
});

describe('TaskListView due dates', () => {
  it('writes the due date in the app language', () => {
    const task = { id: 't', title: 'Steuer', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: '2031-10-30', showWithoutTime: true } as unknown as CalendarTask;
    render(<TaskListView tasks={[task]} calendars={calendars} filter="all" onSelectTask={() => {}} onToggleComplete={() => {}} />);
    expect(screen.getByText('30. Okt.')).toBeInTheDocument();
    expect(screen.queryByText('Oct 30')).toBeNull();
  });

  it('sorts date-only due dates in local time alongside timed tasks', () => {
    const prevLate = { id: 'prev', title: 'Prev late', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: '2031-10-29T22:00:00', showWithoutTime: false } as unknown as CalendarTask;
    const allDay = { id: 'allday', title: 'All day', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: '2031-10-30', showWithoutTime: true } as unknown as CalendarTask;
    const earlyTimed = { id: 'early', title: 'Early', calendarIds: { cal: true }, progress: 'needs-action', priority: 0, due: '2031-10-30T00:30:00', showWithoutTime: false } as unknown as CalendarTask;
    const sorted = filterTasksForList([earlyTimed, allDay, prevLate], [], 'all');
    expect(sorted.map((t) => t.id)).toEqual(['prev', 'allday', 'early']);
  });
});

describe('TaskListView due time zones', () => {
  const previousTimeZone = useSettingsStore.getState().timeZone;
  const previousTimeFormat = useSettingsStore.getState().timeFormat;

  beforeEach(() => {
    act(() => {
      useSettingsStore.setState({
        timeZone: 'Europe/Berlin',
        timeFormat: '24h',
      });
    });
  });

  afterEach(() => {
    act(() => {
      useSettingsStore.setState({
        timeZone: previousTimeZone,
        timeFormat: previousTimeFormat,
      });
    });
  });

  it.each([
    ['2027-01-15T14:00:00', 'Etc/UTC'],
    ['2027-07-15T13:00:00', 'Etc/UTC'],
    ['2027-07-15T15:00:00', 'Europe/Berlin'],
    ['2027-07-15T15:00:00', null],
  ])('displays %s in %s at 15:00', (due, timeZone) => {
    const task = {
      id: 't',
      title: 'Time zone test',
      calendarIds: { cal: true },
      progress: 'completed',
      priority: 0,
      due,
      timeZone,
      showWithoutTime: false,
    } as unknown as CalendarTask;

    render(<TaskListView tasks={[task]} calendars={calendars}
      filter="all" onSelectTask={() => {}}
      onToggleComplete={() => {}} />);

    expect(screen.getByText(/15:00/)).toBeInTheDocument();
  });

  it.each([
    '2027-01-15T14:00:00',
    '2027-07-15T13:00:00',
  ])('updates %s when the display time zone changes', (due) => {
    const task = {
      id: 't',
      title: 'Time zone switch',
      calendarIds: { cal: true },
      progress: 'completed',
      priority: 0,
      due,
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    } as unknown as CalendarTask;

    render(<TaskListView tasks={[task]} calendars={calendars}
      filter="all" onSelectTask={() => {}}
      onToggleComplete={() => {}} />);

    expect(screen.getByText(/15:00/)).toBeInTheDocument();

    act(() => {
      useSettingsStore.setState({ timeZone: 'America/New_York' });
    });

    expect(screen.getByText(/\b0?9:00\b/)).toBeInTheDocument();
    expect(screen.queryByText(/15:00/)).toBeNull();

    act(() => {
      useSettingsStore.setState({ timeZone: 'Europe/Berlin' });
    });

    expect(screen.getByText(/15:00/)).toBeInTheDocument();
  });

  it('reorders zoned and floating tasks when the display zone changes', () => {
    const tasks = [
      {
        id: 'zoned',
        title: 'Zoned task',
        calendarIds: { cal: true },
        progress: 'completed',
        priority: 0,
        due: '2027-07-15T13:00:00',
        timeZone: 'Etc/UTC',
        showWithoutTime: false,
      },
      {
        id: 'floating',
        title: 'Floating task',
        calendarIds: { cal: true },
        progress: 'completed',
        priority: 0,
        due: '2027-07-15T12:00:00',
        timeZone: null,
        showWithoutTime: false,
      },
    ] as unknown as CalendarTask[];

    render(<TaskListView tasks={tasks} calendars={calendars}
      filter="all" onSelectTask={() => {}}
      onToggleComplete={() => {}} />);

    const order = () => screen.getAllByText(/^(Zoned|Floating) task$/)
      .map(node => node.textContent);

    expect(order()).toEqual(['Floating task', 'Zoned task']);

    act(() => {
      useSettingsStore.setState({ timeZone: 'America/New_York' });
    });

    expect(order()).toEqual(['Zoned task', 'Floating task']);
    expect(screen.getByText(/\b0?9:00\b/)).toBeInTheDocument();
    expect(screen.getByText(/12:00/)).toBeInTheDocument();
  });
});
