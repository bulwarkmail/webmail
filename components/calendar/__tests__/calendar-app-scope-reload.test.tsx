import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { useAccountStore } from '@/stores/account-store';

/**
 * After "Delete all events" (and the other scope actions) the range is
 * reloaded for the series' account only. A reload of every calendar shared
 * with the user took seconds after each change (#1857).
 *
 * Harness of calendar-app-master-login-gone.test.tsx, with one login.
 */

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
let deleteEvent: ReturnType<typeof vi.fn>;
let fetchEvents: ReturnType<typeof vi.fn>;

beforeEach(() => {
  deleteEvent = vi.fn().mockResolvedValue(true);
  fetchEvents = vi.fn();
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
    fetchCalendars: vi.fn(), fetchEvents, refreshAllSubscriptions: vi.fn(),
    createEvent: vi.fn(), updateEvent: vi.fn(), deleteEvent, rsvpEvent: vi.fn(),
  } as never);
  useSettingsStore.setState({ calendarHoverPreview: 'instant', enableCalendarTasks: false, proInterface: false } as never);
  useTaskStore.setState({ tasks: [] } as never);
});

describe('CalendarApp, "Delete all events" of a series in a shared calendar', () => {
  it("reloads the series' account only", async () => {
    render(<CalendarApp />);
    const chips = await screen.findAllByText('Team sync');
    fireEvent.contextMenu(chips[0]);
    fireEvent.click(await screen.findByText('events.delete'));
    fireEvent.click(await screen.findByText('all_events'));
    const confirm = (await screen.findAllByText('delete')).find((el) => el.closest('button'));
    fetchEvents.mockClear();
    await act(async () => { fireEvent.click(confirm!.closest('button')!); });
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    await waitFor(() => expect(screen.queryByText('all_events')).toBeNull());

    expect(deleteEvent.mock.calls.map((call) => call[1])).toEqual(['boss:e1']);
    await waitFor(() => expect(fetchEvents).toHaveBeenCalled());
    for (const call of fetchEvents.mock.calls) {
      expect(call).toEqual([client, RANGE.start, RANGE.end, { accountIds: ['boss'] }]);
    }
  });
});
