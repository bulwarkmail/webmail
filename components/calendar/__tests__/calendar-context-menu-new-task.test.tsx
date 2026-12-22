import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar } from '@/lib/jmap/types';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { useAccountStore } from '@/stores/account-store';

vi.mock('@/hooks/use-media-query', () => ({
  useIsMobile: () => false,
  useIsDesktop: () => true,
  useIsFullDesktop: () => true,
  useIsTablet: () => false,
  useMediaQuery: () => false,
}));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => null }));
vi.mock('@/components/layout/mv-top-bar', () => ({ MvTopBar: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/hooks/use-refresh-gesture', () => ({ useRefreshGesture: () => ({ indicator: null }) }));
vi.mock('@/hooks/use-calendar-push-refresh', () => ({ useCalendarPushRefresh: () => {} }));
vi.mock('@/hooks/use-account-principal-emails', () => ({ useAccountPrincipalEmails: () => [] }));
vi.mock('../participant-availability', () => ({ ParticipantAvailability: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ demoMode: false }) }));

import { CalendarApp } from '../calendar-app';

vi.setConfig({ testTimeout: 30000 });

const RIGHTS = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};

const calendars = [{
  id: 'tasks-cal', name: 'Tasks', color: '#123456', isDefault: true, isTasksOnly: true, sortOrder: 0,
  description: null, isSubscribed: true, isVisible: true, includeInAvailability: 'all',
  defaultAlertsWithTime: null, defaultAlertsWithoutTime: null, timeZone: null, shareWith: null, myRights: RIGHTS,
}] as unknown as Calendar[];

let createTask: ReturnType<typeof vi.fn>;
let client: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 14, 15, 0));
  createTask = vi.fn().mockResolvedValue({ id: 'created-1' });
  client = {
    getAccountId: () => 'acc',
    getCalendarsAccountId: () => 'acc',
    getMaxParticipantsPerEvent: () => null,
    supportsCalendars: () => true,
    queryCalendarEvents: vi.fn().mockResolvedValue([]),
    getCalendarTasks: vi.fn().mockResolvedValue([]),
  };
  useAuthStore.setState({
    isAuthenticated: true, client: client as never, isLoading: false, activeAccountId: 'acc', username: 'me@example.com',
    getClientForAccount: (() => undefined) as never,
  } as never);
  useAccountStore.setState({
    accounts: [{ id: 'acc', email: 'me@example.com', username: 'me@example.com' }],
    activeAccountId: 'acc',
  } as never);
  useCalendarStore.setState({
    calendars, events: [], supportsCalendar: true, selectedCalendarIds: ['tasks-cal'], viewMode: 'month',
    selectedDate: new Date(2026, 10, 14), dateRange: { start: '2026-11-01T00:00:00', end: '2026-11-30T23:59:59' },
    isLoading: false, isLoadingEvents: false, error: null,
    fetchCalendars: vi.fn(), fetchEvents: vi.fn(), refreshAllSubscriptions: vi.fn(),
    createEvent: vi.fn(), updateEvent: vi.fn(), deleteEvent: vi.fn(), rsvpEvent: vi.fn(),
  } as never);
  useSettingsStore.setState({ calendarHoverPreview: 'instant', enableCalendarTasks: true, proInterface: false } as never);
  useTaskStore.setState({
    tasks: [],
    isLoading: false,
    fetchTasks: vi.fn(),
    createTask,
    updateTask: vi.fn().mockResolvedValue(true),
    deleteTask: vi.fn().mockResolvedValue(true),
    toggleTaskComplete: vi.fn().mockResolvedValue(true),
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
});

function rightClickDay(isoDate: string) {
  const btn = document.querySelector(`[data-day-button="${isoDate}"]`)!;
  fireEvent.contextMenu(btn.closest('[role="gridcell"]') ?? btn.parentElement!.parentElement!);
}

describe('Calendar empty-space context menu "New task"', () => {
  it('prefills the due date with the right-clicked day and updates when another day is right-clicked', async () => {
    render(<CalendarApp />);
    await waitFor(() => expect(document.querySelector('[data-day-button="2026-11-20"]')).toBeTruthy());

    rightClickDay('2026-11-20');
    fireEvent.click(await screen.findByText('events.new_task'));

    expect(await screen.findByDisplayValue('11/20/2026')).toBeTruthy();

    // Right-clicking another day while the clean form is open updates the default due date.
    rightClickDay('2026-11-25');
    fireEvent.click(await screen.findByText('events.new_task'));
    expect(await screen.findByDisplayValue('11/25/2026')).toBeTruthy();

    // Saving creates the task with the prefilled all-day due date.
    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Call dentist' } });
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        title: 'Call dentist',
        due: '2026-11-25',
        showWithoutTime: true,
      }),
    );
  });

  it('leaves the due date empty when opening New task without a clicked day', async () => {
    useCalendarStore.setState({ viewMode: 'tasks' } as never);
    render(<CalendarApp surface="tasks" />);
    const newTaskBtn = (await screen.findAllByRole('button', { name: 'events.new_task' }))[0];
    fireEvent.click(newTaskBtn);

    const dueInput = (await screen.findByLabelText('tasks.due_date')) as HTMLInputElement;
    expect(dueInput.value).toBe('');
  });

  it('defaults the time to 09:00 (not 00:00) when enabling Include time on a context-menu new task', async () => {
    render(<CalendarApp />);
    await waitFor(() => expect(document.querySelector('[data-day-button="2026-11-20"]')).toBeTruthy());

    rightClickDay('2026-11-20');
    fireEvent.click(await screen.findByText('events.new_task'));
    expect(await screen.findByDisplayValue('11/20/2026')).toBeTruthy();

    fireEvent.click(screen.getByLabelText('tasks.include_time'));
    fireEvent.change(screen.getByPlaceholderText('tasks.title_placeholder'), { target: { value: 'Morning standup' } });
    fireEvent.click(screen.getByRole('button', { name: 'tasks.save' }));

    await waitFor(() => expect(createTask).toHaveBeenCalledTimes(1));
    expect(createTask).toHaveBeenCalledWith(
      client,
      expect.objectContaining({
        due: '2026-11-20T09:00:00',
        showWithoutTime: false,
      }),
    );
  });
});
