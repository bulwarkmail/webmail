import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarSidebarPanel } from '../calendar-sidebar-panel';
import { CalendarManagementSettings } from '@/components/settings/calendar-management-settings';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar } from '@/lib/jmap/types';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { toast } from '@/stores/toast-store';

// "Count in my availability" (#1973): a calendar's includeInAvailability, from
// its menu in Calendar and in Settings > Calendar management.

const work = {
  id: 'work', name: 'Work', color: '#3b82f6', sortOrder: 0, isSubscribed: true, isVisible: true,
  isDefault: false, includeInAvailability: 'all', timeZone: null, shareWith: null,
  myRights: { mayReadItems: true, mayWriteAll: true, mayWriteOwn: true, mayShare: true, mayDelete: true },
} as unknown as Calendar;
// Shared with the user to read only.
const team = {
  ...work, id: 'x:team', name: 'Team', isShared: true, accountId: 'x', accountName: 'team@example.org',
  includeInAvailability: 'attending', myRights: { mayReadItems: true },
} as unknown as Calendar;
const client = { getAccountId: () => 'a' } as unknown as IJMAPClient;
let updateCalendar: ReturnType<typeof vi.fn>;

beforeEach(() => {
  updateCalendar = vi.fn().mockResolvedValue(undefined);
  useAuthStore.setState({ client, serverUrl: null, username: null } as never);
  useCalendarStore.setState({ calendars: [work, team], updateCalendar, viewMode: 'month', icalSubscriptions: [] } as never);
});

afterEach(() => {
  vi.restoreAllMocks();
});

function openSidebarMenu(calendar: Calendar) {
  render(<CalendarSidebarPanel calendars={[calendar]} selectedCalendarIds={[calendar.id]} onToggleVisibility={() => {}} client={client} />);
  fireEvent.contextMenu(screen.getByTestId('calendar-item'));
}

function openSettingsMenu(name: string) {
  render(<CalendarManagementSettings />);
  fireEvent.contextMenu(screen.getAllByTestId('calendar-settings-item').find((el) => el.dataset.calendarName === name)!);
}

const choose = async (choice: string) => {
  fireEvent.click(screen.getByTestId('calendar-availability'));
  fireEvent.click(await screen.findByRole('menuitemradio', { name: `availability.${choice}` }));
};

describe('Count in my availability', () => {
  it.each([
    ['the calendar sidebar', () => openSidebarMenu(work)],
    ['the calendar settings', () => openSettingsMenu('Work')],
  ])('ticks the current choice and saves another one from %s', async (_place, open) => {
    open();
    fireEvent.click(screen.getByTestId('calendar-availability'));
    const choices = await screen.findAllByRole('menuitemradio');
    expect(choices.map((el) => [el.textContent, el.getAttribute('aria-checked')])).toEqual([
      ['availability.all', 'true'], ['availability.attending', 'false'], ['availability.none', 'false'],
    ]);
    fireEvent.click(choices[2]);
    await waitFor(() => expect(updateCalendar).toHaveBeenCalledWith(client, 'work', { includeInAvailability: 'none' }));
    expect(screen.queryByRole('menuitemradio')).toBeNull();
  });

  it.each([
    ['the calendar sidebar', () => openSidebarMenu(team)],
    ['the calendar settings', () => openSettingsMenu('Team')],
  ])('saves it for a calendar shared read-only from %s', async (_place, open) => {
    open();
    await choose('none');
    await waitFor(() => expect(updateCalendar).toHaveBeenCalledWith(client, 'x:team', { includeInAvailability: 'none' }));
  });

  it('sends nothing when the current choice is picked again', async () => {
    openSidebarMenu(work);
    await choose('all');
    expect(updateCalendar).not.toHaveBeenCalled();
  });

  it('says so when the server refuses the change', async () => {
    const error = vi.spyOn(toast, 'error');
    updateCalendar.mockRejectedValue(new Error('forbidden'));
    openSidebarMenu(work);
    await choose('none');
    await waitFor(() => expect(error).toHaveBeenCalledWith('error_update'));
  });

  it.each([
    ['the birthday calendar', { ...work, id: BIRTHDAY_CALENDAR_ID }],
    ['a calendar whose server has no such property', { ...work, includeInAvailability: undefined } as unknown as Calendar],
  ])('is left out for %s', (_kind, calendar) => {
    openSidebarMenu(calendar);
    expect(screen.queryByTestId('calendar-availability')).toBeNull();
  });

  it('is left out for a task list', () => {
    useCalendarStore.setState({ calendars: [{ ...work, isTasksOnly: true }] } as never);
    openSettingsMenu('Work');
    expect(screen.queryByTestId('calendar-availability')).toBeNull();
  });
});
