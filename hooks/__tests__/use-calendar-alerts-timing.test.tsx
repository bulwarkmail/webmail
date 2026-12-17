import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { useCalendarAlerts } from '../use-calendar-alerts';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { useCalendarNotificationStore } from '@/stores/calendar-notification-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useToastStore } from '@/stores/toast-store';
import { emitPushStateChange } from '@/lib/push-events';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent } from '@/lib/jmap/types';

// Reminders were only checked once a minute, and an event created elsewhere
// reached them only through a 24-hour prefetch throttled to five minutes
// (#1349): a reminder came up to a minute late, or several minutes late for
// an event made shortly before it.

function eventWithAlertAt(id: string, fireAt: number): CalendarEvent {
  const start = new Date(fireAt + 10 * 60_000);
  return {
    id,
    uid: `uid-${id}`,
    title: `Meeting ${id}`,
    start: start.toISOString().slice(0, 19),
    utcStart: start.toISOString(),
    duration: 'PT1H',
    calendarIds: { c1: true },
    useDefaultAlerts: false,
    alerts: {
      a1: { '@type': 'Alert', action: 'display', trigger: { '@type': 'AbsoluteTrigger', when: new Date(fireAt).toISOString() } },
    },
  } as unknown as CalendarEvent;
}

const toastTitles = () => useToastStore.getState().toasts.map((t) => t.title);

beforeEach(() => {
  useToastStore.setState({ toasts: [] });
  useCalendarNotificationStore.getState().clearAll();
  useAuthStore.setState({ isAuthenticated: true, client: null });
  useSettingsStore.setState({ calendarNotificationsEnabled: true, calendarNotificationSound: false, enableCalendarTasks: false });
  useCalendarStore.setState({ events: [], calendars: [], supportsCalendar: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('reminder timing', () => {
  it('shows a reminder at its fire time, not on the next periodic check', () => {
    vi.useFakeTimers();
    const now = Date.now();
    useCalendarStore.setState({ events: [eventWithAlertAt('e1', now + 20_000)] });

    renderHook(() => useCalendarAlerts());
    act(() => { vi.advanceTimersByTime(1_000); });
    expect(toastTitles()).toEqual([]);

    act(() => { vi.advanceTimersByTime(20_000); });
    expect(toastTitles()).toEqual(['Meeting e1']);
  });

  it('re-reads upcoming events when push reports an event change', async () => {
    const due = eventWithAlertAt('e2', Date.now() - 30_000);
    const queryCalendarEvents = vi.fn<IJMAPClient['queryCalendarEvents']>()
      .mockResolvedValueOnce([])
      .mockResolvedValue([due]);
    const client = { queryCalendarEvents, getAccountId: () => 'own' } as unknown as IJMAPClient;
    useAuthStore.setState({ client });

    renderHook(() => useCalendarAlerts());
    await waitFor(() => expect(queryCalendarEvents).toHaveBeenCalledTimes(1));
    expect(toastTitles()).toEqual([]);

    // Another session created an event whose reminder is due now.
    act(() => {
      emitPushStateChange({ '@type': 'StateChange', changed: { own: { CalendarEvent: 's2' } } }, client, 'active');
    });
    await waitFor(() => expect(toastTitles()).toEqual(['Meeting e2']));
    expect(queryCalendarEvents).toHaveBeenCalledTimes(2);
  });
});

describe('a login switch', () => {
  // The reminder would ring two seconds in: fake time gets there at once.
  const later = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
  });

  it('rings no reminder for an event the login before read ahead', async () => {
    const due = eventWithAlertAt('old', Date.now() + 2_000);
    const own = { queryCalendarEvents: vi.fn<IJMAPClient['queryCalendarEvents']>().mockResolvedValue([due]), getAccountId: () => 'a' } as unknown as IJMAPClient;
    const other = { queryCalendarEvents: vi.fn<IJMAPClient['queryCalendarEvents']>().mockResolvedValue([]), getAccountId: () => 'b' } as unknown as IJMAPClient;
    useAuthStore.setState({ client: own, activeAccountId: 'login-a' });
    renderHook(() => useCalendarAlerts());
    await vi.waitFor(() => expect(own.queryCalendarEvents).toHaveBeenCalledTimes(1));
    act(() => { useAuthStore.setState({ client: other, activeAccountId: 'login-b' }); });
    await later(20);
    await later(2_600);
    expect(toastTitles()).toEqual([]);
    // The login switched to has its next hours read at once.
    expect(other.queryCalendarEvents).toHaveBeenCalled();
  });

  it('drops the read-ahead of the login before when it answers after the switch', async () => {
    const due = eventWithAlertAt('late', Date.now() + 2_000);
    let answer: (events: CalendarEvent[]) => void = () => {};
    const own = { queryCalendarEvents: vi.fn(() => new Promise<CalendarEvent[]>((resolve) => { answer = resolve; })), getAccountId: () => 'a' } as unknown as IJMAPClient;
    const other = { queryCalendarEvents: vi.fn<IJMAPClient['queryCalendarEvents']>().mockResolvedValue([]), getAccountId: () => 'b' } as unknown as IJMAPClient;
    useAuthStore.setState({ client: own, activeAccountId: 'login-a' });
    renderHook(() => useCalendarAlerts());
    await vi.waitFor(() => expect(own.queryCalendarEvents).toHaveBeenCalledTimes(1));
    act(() => { useAuthStore.setState({ client: other, activeAccountId: 'login-b' }); });
    await later(20);
    answer([due]);
    await later(2_600);
    expect(toastTitles()).toEqual([]);
  });
});

describe('a switch to a login without saved calendars', () => {
  it('reads its next hours as soon as its calendar is known, not a minute later', async () => {
    const own = { queryCalendarEvents: vi.fn<IJMAPClient['queryCalendarEvents']>().mockResolvedValue([]), getAccountId: () => 'a' } as unknown as IJMAPClient;
    const other = { queryCalendarEvents: vi.fn<IJMAPClient['queryCalendarEvents']>().mockResolvedValue([]), getAccountId: () => 'b' } as unknown as IJMAPClient;
    useAuthStore.setState({ client: own, activeAccountId: 'login-a' });
    renderHook(() => useCalendarAlerts());
    await waitFor(() => expect(own.queryCalendarEvents).toHaveBeenCalledTimes(1));
    // The real order: signed over, the calendar store cleared, the new
    // client, and the new login's calendar support only after that.
    act(() => {
      useAuthStore.setState({ client: null });
      useCalendarStore.setState({ events: [], calendars: [], supportsCalendar: false });
    });
    act(() => { useAuthStore.setState({ client: other, activeAccountId: 'login-b' }); });
    act(() => { useCalendarStore.setState({ supportsCalendar: true }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 50)); });
    expect(other.queryCalendarEvents).toHaveBeenCalledTimes(1);
  });
});

describe('two reads ahead in quick succession', () => {
  it('sends one request while the first is still on its way', async () => {
    let answer: (events: CalendarEvent[]) => void = () => {};
    const query = vi.fn(() => new Promise<CalendarEvent[]>((resolve) => { answer = resolve; }));
    const client = { queryCalendarEvents: query, getAccountId: () => 'a' } as unknown as IJMAPClient;
    useAuthStore.setState({ client, activeAccountId: 'login-a' });
    renderHook(() => useCalendarAlerts());
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    // Turning reminders off and on asks for the next hours again.
    act(() => { useSettingsStore.setState({ calendarNotificationsEnabled: false }); });
    act(() => { useSettingsStore.setState({ calendarNotificationsEnabled: true }); });
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(query).toHaveBeenCalledTimes(1);
    await act(async () => { answer([]); });
  });
});

describe('a read ahead that fails', () => {
  it('gives the throttle back, so the next check reads again', async () => {
    const query = vi.fn<IJMAPClient['queryCalendarEvents']>()
      .mockRejectedValueOnce(new Error('Server broke'))
      .mockResolvedValue([]);
    const client = { queryCalendarEvents: query, getAccountId: () => 'a' } as unknown as IJMAPClient;
    useAuthStore.setState({ client, activeAccountId: 'login-a' });
    renderHook(() => useCalendarAlerts());
    await waitFor(() => expect(query).toHaveBeenCalledTimes(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 10)); });
    // The next check: here turning reminders off and on, which reads ahead again.
    act(() => { useSettingsStore.setState({ calendarNotificationsEnabled: false }); });
    act(() => { useSettingsStore.setState({ calendarNotificationsEnabled: true }); });
    await waitFor(() => expect(query).toHaveBeenCalledTimes(2));
  });
});
