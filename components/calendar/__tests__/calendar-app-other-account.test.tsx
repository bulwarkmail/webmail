import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { it, expect, vi, beforeEach } from 'vitest';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { useAccountStore } from '@/stores/account-store';
import { useToastStore } from '@/stores/toast-store';

// Saving a series into a calendar of another account: a series can take several writes, so it is
// refused before the first one. Harness of calendar-app-scope-reload.test.tsx.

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

vi.mock('@/components/calendar/event-modal', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/components/calendar/event-modal')>(),
  EventModal: ({ onSave }: { onSave: (data: Partial<CalendarEvent>) => void }) => (
    <button onClick={() => onSave({ title: 'Moved', calendarIds: { cal: true } })}>save into my own calendar</button>
  ),
}));

import { CalendarApp } from '../calendar-app';

vi.setConfig({ testTimeout: 30000 });

const RIGHTS = {
  mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
  mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
};
const calendars = [{
  id: 'cal', name: 'Personal', color: '#123456', isDefault: true, sortOrder: 0, description: null,
  isSubscribed: true, isVisible: true, includeInAvailability: 'all', defaultAlertsWithTime: null,
  defaultAlertsWithoutTime: null, timeZone: null, shareWith: null, myRights: RIGHTS,
}, {
  id: 'boss:bcal', originalId: 'bcal', accountId: 'boss', isShared: true, name: 'Boss', color: '#654321', isDefault: false,
  sortOrder: 1, description: null, isSubscribed: true, isVisible: true, includeInAvailability: 'all',
  defaultAlertsWithTime: null, defaultAlertsWithoutTime: null, timeZone: null, shareWith: null, myRights: RIGHTS,
}] as unknown as Calendar[];
const WEEKLY = [{ '@type': 'RecurrenceRule', frequency: 'weekly' }];
// One occurrence the server expanded from the weekly series e1 in a calendar shared with the user.
const occurrence = {
  id: 'boss:e1-20261012', originalId: 'e1-20261012', baseEventId: 'e1', accountId: 'boss', isShared: true,
  uid: 'u1', '@type': 'Event', title: 'Team sync', recurrenceId: '2026-10-12T10:00:00',
  description: '', start: '2026-10-12T10:00:00', duration: 'PT1H', timeZone: null, showWithoutTime: false,
  calendarIds: { 'boss:bcal': true }, participants: null,
  alerts: null, recurrenceRules: null, isOrigin: true, status: 'confirmed',
} as unknown as CalendarEvent;
const client = {
  getAccountId: () => 'acc',
  getCalendarsAccountId: () => 'acc',
  getMaxParticipantsPerEvent: () => null,
  supportsCalendars: () => true,
  queryCalendarEvents: vi.fn().mockResolvedValue([]),
  getCalendarEvent: vi.fn().mockResolvedValue({ id: 'e1', uid: 'u1', title: 'Team sync', start: '2026-10-05T10:00:00', recurrenceRules: WEEKLY, calendarIds: { bcal: true } }),
  getCalendarTasks: vi.fn().mockResolvedValue([]),
};
const RANGE = { start: '2026-10-11T00:00:00', end: '2026-10-17T23:59:59' };
const updateEvent = vi.fn();
const createEvent = vi.fn();

beforeEach(() => {
  updateEvent.mockReset().mockResolvedValue(true);
  createEvent.mockReset().mockResolvedValue({ id: 'new' });
  useToastStore.setState({ toasts: [] });
  useAuthStore.setState({
    isAuthenticated: true, client: client as never, isLoading: false, activeAccountId: 'acc', username: 'me@example.com',
    getClientForAccount: (() => undefined) as never,
  } as never);
  useAccountStore.setState({
    accounts: [{ id: 'acc', email: 'me@example.com', username: 'me@example.com' }],
    activeAccountId: 'acc',
  } as never);
  useCalendarStore.setState({
    calendars, events: [occurrence], supportsCalendar: true, selectedCalendarIds: ['cal', 'boss:bcal'], viewMode: 'week',
    selectedDate: new Date(2026, 9, 12), dateRange: RANGE, isLoading: false, isLoadingEvents: false, error: null,
    fetchCalendars: vi.fn(), fetchEvents: vi.fn(), refreshAllSubscriptions: vi.fn(),
    createEvent, updateEvent, deleteEvent: vi.fn(), rsvpEvent: vi.fn(),
  } as never);
  useSettingsStore.setState({ calendarHoverPreview: 'instant', enableCalendarTasks: false, proInterface: false } as never);
  useTaskStore.setState({ tasks: [] } as never);
});

async function saveSeries(scope: string) {
  render(<CalendarApp />);
  fireEvent.contextMenu((await screen.findAllByText('Team sync'))[0]);
  fireEvent.click(await screen.findByText('events.edit'));
  fireEvent.click(await screen.findByText('save into my own calendar'));
  fireEvent.click(await screen.findByText(scope));
  fireEvent.click(screen.getByRole('button', { name: 'save' }));
  await waitFor(() => expect(useToastStore.getState().toasts).toHaveLength(1));
}

it.each(['this_event', 'all_events'])('writes nothing and says why: %s', async (scope) => {
  await saveSeries(scope);
  expect(useToastStore.getState().toasts[0]).toMatchObject({ type: 'error', title: 'event_move_other_account' });
  expect(updateEvent).not.toHaveBeenCalled();
  expect(createEvent).not.toHaveBeenCalled();
});

it('from one occurrence on, the rest becomes a series of its own there', async () => {
  await saveSeries('this_and_future');
  expect(createEvent).toHaveBeenCalledTimes(1);
  expect(createEvent.mock.calls[0][1]).toMatchObject({ calendarIds: { cal: true } });
});
