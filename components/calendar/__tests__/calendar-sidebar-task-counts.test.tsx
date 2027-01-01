import { render, screen } from '@testing-library/react';
import { describe, it, expect } from 'vitest';
import { CalendarSidebarPanel } from '../calendar-sidebar-panel';
import { useCalendarStore } from '@/stores/calendar-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';

const client = { getAccountId: () => 'acct' } as unknown as IJMAPClient;
const work = { id: 'work', name: 'Work', myRights: {} } as unknown as Calendar;
const task = (id: string, list: string) => ({ id, calendarIds: { [list]: true }, due: '2020-01-01T09:00:00' }) as CalendarTask;

describe('the Tasks entry of the calendar sidebar', () => {
  it('counts what the Tasks view lists, without the unticked lists', () => {
    useSettingsStore.setState({ enableCalendarTasks: true });
    useTaskStore.setState({ tasks: [task('a', 'work'), task('b', 'home'), task('c', 'home')] });
    useCalendarStore.setState({ hiddenTaskListIds: ['home'] });
    render(<CalendarSidebarPanel calendars={[work]} selectedCalendarIds={[]} onToggleVisibility={() => {}} client={client} />);
    const entry = screen.getByRole('button', { name: /tasks\.label/ });
    expect(entry.textContent).toBe('tasks.label1 tasks.filter_overdue1');
  });
});
