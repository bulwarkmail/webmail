import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { useCalendarStore } from '@/stores/calendar-store';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useTaskStore } from '@/stores/task-store';
import { useAccountStore } from '@/stores/account-store';

/**
 * Saving an event scrolls the week to the hour it starts at, a timed one
 * only: an all-day event starts at 00:00, and the grid jumped there from the
 * hours the user was looking at (#1970).
 *
 * Harness of calendar-app-scope-reload.test.tsx, on a phone, where a tap
 * opens the editor; the week view and the editor are stand-ins.
 */

vi.mock('@/hooks/use-media-query', () => ({
  useIsMobile: () => true,
  useIsDesktop: () => false,
  useIsFullDesktop: () => false,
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
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ demoMode: false }) }));

const reveals: Array<{ minutes: number } | null | undefined> = [];
vi.mock('../calendar-week-view', () => ({
  CalendarWeekView: (props: { events: CalendarEvent[]; revealAt?: { minutes: number } | null; onSelectEvent: (e: CalendarEvent, r: DOMRect) => void }) => {
    reveals.push(props.revealAt);
    return (
      <div>
        {props.events.map((e) => (
          <button key={e.id} onClick={() => props.onSelectEvent(e, new DOMRect())}>{e.title}</button>
        ))}
      </div>
    );
  },
}));
vi.mock('../event-modal', () => ({
  EventModal: (props: { event: CalendarEvent | null; onSave: (data: Partial<CalendarEvent>) => Promise<void> }) => (
    <button onClick={() => void props.onSave({
      title: `${props.event?.title} 2`, start: props.event?.start, showWithoutTime: props.event?.showWithoutTime,
      duration: props.event?.duration, calendarIds: props.event?.calendarIds,
    })}>stub-save</button>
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
}] as unknown as Calendar[];
const base = {
  '@type': 'Event', description: '', timeZone: null, calendarIds: { cal: true }, participants: null,
  alerts: null, recurrenceRules: null, isOrigin: true, status: 'confirmed',
};
const allDay = { ...base, id: 'a1', uid: 'u1', title: 'Offsite', start: '2026-10-13T00:00:00', duration: 'P2D', showWithoutTime: true } as unknown as CalendarEvent;
const timed = { ...base, id: 't1', uid: 'u2', title: 'Standup', start: '2026-10-14T10:00:00', duration: 'PT1H', showWithoutTime: false } as unknown as CalendarEvent;
const client = {
  getAccountId: () => 'acc',
  getCalendarsAccountId: () => 'acc',
  getMaxParticipantsPerEvent: () => null,
  supportsCalendars: () => true,
  queryCalendarEvents: vi.fn().mockResolvedValue([]),
  getCalendarTasks: vi.fn().mockResolvedValue([]),
};
const RANGE = { start: '2026-10-11T00:00:00', end: '2026-10-17T23:59:59' };

beforeEach(() => {
  reveals.length = 0;
  useAuthStore.setState({
    isAuthenticated: true, client: client as never, isLoading: false, activeAccountId: 'acc', username: 'me@example.com',
    getClientForAccount: (() => undefined) as never,
  } as never);
  useAccountStore.setState({
    accounts: [{ id: 'acc', email: 'me@example.com', username: 'me@example.com' }],
    activeAccountId: 'acc',
  } as never);
  useCalendarStore.setState({
    calendars, events: [allDay, timed], supportsCalendar: true, selectedCalendarIds: ['cal'], viewMode: 'week',
    selectedDate: new Date(2026, 9, 12), dateRange: RANGE, isLoading: false, isLoadingEvents: false, error: null,
    fetchCalendars: vi.fn(), fetchEvents: vi.fn(), refreshAllSubscriptions: vi.fn(),
    createEvent: vi.fn(), updateEvent: vi.fn().mockResolvedValue(true), deleteEvent: vi.fn(), rsvpEvent: vi.fn(),
  } as never);
  useSettingsStore.setState({ calendarHoverPreview: 'instant', enableCalendarTasks: false, proInterface: false } as never);
  useTaskStore.setState({ tasks: [] } as never);
});

async function saveFromEditor(title: string) {
  render(<CalendarApp />);
  fireEvent.click(await screen.findByText(title));
  const save = await screen.findByText('stub-save');
  await act(async () => { fireEvent.click(save); });
  await waitFor(() => expect(useCalendarStore.getState().updateEvent).toHaveBeenCalled());
  await waitFor(() => expect(screen.queryByText('stub-save')).toBeNull());
}

// The phone was left on the week (a phone opens on Agenda otherwise).
beforeEach(() => localStorage.setItem('calendar-phone-view', 'week'));
afterEach(() => localStorage.removeItem('calendar-phone-view'));

describe('CalendarApp, the hour shown after saving an event in the week', () => {
  it('scrolls to the start of a timed event', async () => {
    await saveFromEditor('Standup');
    expect(reveals.at(-1)?.minutes).toBe(600);
  });

  it('keeps the hour in view for an all-day event', async () => {
    await saveFromEditor('Offsite');
    expect(reveals.filter((r) => r?.minutes === 0)).toEqual([]);
  });
});
