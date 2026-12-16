import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi } from 'vitest';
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

import { filterTasksForList, TaskListView } from '../task-list-view';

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
});
