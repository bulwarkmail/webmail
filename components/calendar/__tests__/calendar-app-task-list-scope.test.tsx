import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar, CalendarTask } from '@/lib/jmap/types';
import { createRecurrenceRule } from '@/lib/recurrence-rule';
import { requestOpenTask } from '@/lib/plugin-sandbox/open-task';
import type { InstalledPlugin } from '@/lib/plugin-types';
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

// Weekly series with start != due and prior occurrences excluded/completed:
// next open occurrence is recurrenceId 2026-11-14T00:00:00 (due 2026-11-15).
const recurringTask = {
  id: 'r2n',
  uid: 'uid-r2n',
  '@type': 'Task',
  calendarIds: { 'tasks-cal': true },
  title: 'Long run',
  description: '',
  start: '2026-10-31T00:00:00',
  due: '2026-11-01T00:00:00',
  showWithoutTime: true,
  progress: 'needs-action',
  priority: 0,
  recurrenceRules: [createRecurrenceRule('weekly')],
  recurrenceOverrides: {
    '2026-10-31T00:00:00': { excluded: true },
    '2026-11-07T00:00:00': { progress: 'completed' },
  },
} as unknown as CalendarTask;

const plugin = {
  id: 'task-list-plugin',
  managed: true,
  permissions: ['ui:tasks'],
} as unknown as InstalledPlugin;

let updateTask: ReturnType<typeof vi.fn>;
let deleteTask: ReturnType<typeof vi.fn>;
let client: Record<string, unknown>;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 10, 14, 15, 0));
  updateTask = vi.fn().mockResolvedValue(true);
  deleteTask = vi.fn().mockResolvedValue(true);
  client = {
    getAccountId: () => 'acc',
    getCalendarsAccountId: () => 'acc',
    getMaxParticipantsPerEvent: () => null,
    supportsCalendars: () => true,
    queryCalendarEvents: vi.fn().mockResolvedValue([]),
    getCalendarTasks: vi.fn().mockResolvedValue([recurringTask]),
    getCalendarTask: vi.fn().mockResolvedValue(recurringTask),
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
    calendars, events: [], supportsCalendar: true, selectedCalendarIds: ['tasks-cal'], viewMode: 'tasks',
    selectedDate: new Date(2026, 10, 14), dateRange: { start: '2026-11-01T00:00:00', end: '2026-11-30T23:59:59' },
    isLoading: false, isLoadingEvents: false, error: null,
    fetchCalendars: vi.fn(), fetchEvents: vi.fn(), refreshAllSubscriptions: vi.fn(),
    createEvent: vi.fn(), updateEvent: vi.fn(), deleteEvent: vi.fn(), rsvpEvent: vi.fn(),
  } as never);
  useSettingsStore.setState({ calendarHoverPreview: 'instant', enableCalendarTasks: true, proInterface: false } as never);
  useTaskStore.setState({
    tasks: [recurringTask],
    isLoading: false,
    fetchTasks: vi.fn(),
    createTask: vi.fn().mockResolvedValue(null),
    updateTask,
    deleteTask,
    toggleTaskComplete: vi.fn().mockResolvedValue(true),
  } as never);
});

afterEach(() => {
  vi.useRealTimers();
});

async function confirmDeleteThisTask() {
  fireEvent.click(await screen.findByText('this_task'));
  const confirm = (await screen.findAllByText('delete')).find((el) => el.closest('button'));
  await act(async () => { fireEvent.click(confirm!.closest('button')!); });
}

async function confirmEditScope(scopeLabel: 'this_task' | 'this_and_future_tasks' | 'all_tasks') {
  fireEvent.click(await screen.findByText(scopeLabel));
  const confirm = (await screen.findAllByText('save')).find((el) => el.closest('button'));
  await act(async () => { fireEvent.click(confirm!.closest('button')!); });
}

async function pickContextMenuDue(label: string) {
  const row = (await screen.findByText('Long run')).closest('[data-task-id="r2n"]')!;
  fireEvent.contextMenu(row);
  fireEvent.click(screen.getByTestId('task-menu-due'));
  fireEvent.click(screen.getByText(label));
}

describe('CalendarApp task list recurring scope handling', () => {
  it('opens the next open occurrence in the editor and excludes that occurrence on "This task only" delete', async () => {
    render(<CalendarApp surface="tasks" />);
    const titleBtn = (await screen.findByText('Long run')).closest('button')!;
    fireEvent.click(titleBtn);

    const dueInput = await screen.findByDisplayValue('11/15/2026');
    expect(dueInput).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'tasks.delete' }));
    await confirmDeleteThisTask();

    await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(1));
    expect(updateTask).toHaveBeenCalledWith(client, 'r2n', {
      'recurrenceOverrides/2026-11-14T00:00:00': { excluded: true },
    });
    expect(deleteTask).not.toHaveBeenCalled();
  });

  it('asks for the recurrence scope on Delete key instead of deleting the whole series', async () => {
    render(<CalendarApp surface="tasks" />);
    const titleBtn = (await screen.findByText('Long run')).closest('button')!;
    titleBtn.focus();
    fireEvent.keyDown(titleBtn, { key: 'Delete' });

    expect(deleteTask).not.toHaveBeenCalled();
    await confirmDeleteThisTask();

    await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(1));
    expect(updateTask).toHaveBeenCalledWith(client, 'r2n', {
      'recurrenceOverrides/2026-11-14T00:00:00': { excluded: true },
    });
    expect(deleteTask).not.toHaveBeenCalled();
  });

  it('opens the next open occurrence when a plugin calls api.ui.openTask', async () => {
    render(<CalendarApp surface="tasks" />);
    await screen.findByText('Long run');

    act(() => {
      expect(requestOpenTask(plugin, 'r2n')).toBe(true);
    });

    expect(await screen.findByDisplayValue('11/15/2026')).toBeTruthy();
  });

  it('asks for the recurrence scope on context-menu Due date and updates only the open occurrence on "This task only"', async () => {
    render(<CalendarApp surface="tasks" />);
    await pickContextMenuDue('tasks.due_today');

    expect(updateTask).not.toHaveBeenCalled();
    await confirmEditScope('this_task');

    await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(1));
    expect(updateTask).toHaveBeenCalledWith(client, 'r2n', {
      'recurrenceOverrides/2026-11-14T00:00:00': { due: '2026-11-14T00:00:00' },
    });
  });

  it('shifts both due and start together when choosing "All tasks" from context-menu Due date', async () => {
    render(<CalendarApp surface="tasks" />);
    await pickContextMenuDue('tasks.due_today');

    expect(updateTask).not.toHaveBeenCalled();
    await confirmEditScope('all_tasks');

    await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(1));
    expect(updateTask).toHaveBeenCalledWith(client, 'r2n', {
      due: '2026-10-31T00:00:00',
      start: '2026-10-30T00:00:00',
    });
  });

  it('advances the open detail panel to the next open occurrence when a recurring task is completed in the list, without stealing focus', async () => {
    render(<CalendarApp surface="tasks" />);
    const titleBtn = (await screen.findByText('Long run')).closest('button')!;
    fireEvent.click(titleBtn);
    expect(await screen.findByDisplayValue('11/15/2026')).toBeTruthy();

    const row = screen.getByText('Long run').closest('[data-task-id="r2n"]')!;
    const checkbox = row.querySelector('button')!;
    checkbox.focus();
    expect(document.activeElement).toBe(checkbox);

    act(() => {
      useTaskStore.setState({
        tasks: [{
          ...recurringTask,
          recurrenceOverrides: {
            ...recurringTask.recurrenceOverrides,
            '2026-11-14T00:00:00': { progress: 'completed' },
          },
        }],
      });
    });

    expect(await screen.findByDisplayValue('11/22/2026')).toBeTruthy();
    expect(document.activeElement).toBe(checkbox);
  });

  it('updates the status in the open detail panel when a non-recurring task is completed in the list', async () => {
    const singleTask = {
      ...recurringTask,
      id: 'single-1',
      uid: 'uid-single-1',
      title: 'Buy milk',
      start: null,
      due: '2026-11-15',
      recurrenceRules: null,
      recurrenceOverrides: null,
    } as unknown as CalendarTask;
    useTaskStore.setState({ tasks: [singleTask] });

    render(<CalendarApp surface="tasks" />);
    fireEvent.click((await screen.findByText('Buy milk')).closest('button')!);
    expect(await screen.findByDisplayValue('11/15/2026')).toBeTruthy();

    act(() => {
      useTaskStore.setState({
        tasks: [{ ...singleTask, progress: 'completed' }],
      });
    });

    await waitFor(() => {
      const select = screen.getByLabelText('tasks.progress') as HTMLSelectElement;
      expect(select.value).toBe('completed');
    });
  });

  it('does not overwrite unsaved edits in the open detail panel when the task updates in the store', async () => {
    render(<CalendarApp surface="tasks" />);
    fireEvent.click((await screen.findByText('Long run')).closest('button')!);
    const titleInput = await screen.findByDisplayValue('Long run');
    fireEvent.change(titleInput, { target: { value: 'Long run (draft)' } });

    act(() => {
      useTaskStore.setState({
        tasks: [{
          ...recurringTask,
          recurrenceOverrides: {
            ...recurringTask.recurrenceOverrides,
            '2026-11-14T00:00:00': { progress: 'completed' },
          },
        }],
      });
    });

    expect(screen.getByDisplayValue('Long run (draft)')).toBeTruthy();
    expect(screen.getByDisplayValue('11/15/2026')).toBeTruthy();
  });

  it('closes the open detail panel when the task is deleted from the store', async () => {
    render(<CalendarApp surface="tasks" />);
    fireEvent.click((await screen.findByText('Long run')).closest('button')!);
    expect(await screen.findByDisplayValue('11/15/2026')).toBeTruthy();

    act(() => {
      useTaskStore.setState({ tasks: [] });
    });

    await waitFor(() => {
      expect(screen.queryByDisplayValue('11/15/2026')).toBeNull();
    });
  });
});
