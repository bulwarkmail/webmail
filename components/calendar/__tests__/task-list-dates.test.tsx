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

import { TaskListView, filterTasksForList } from '../task-list-view';

const calendars = [{ id: 'cal', name: 'Privat', color: '#123456' }] as unknown as Calendar[];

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
