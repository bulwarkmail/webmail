import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useEmailStore } from '../email-store';
import { useCalendarStore } from '../calendar-store';
import type { StateChange } from '@/lib/jmap/core/protocol';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// A saved event comes back as a CalendarEvent push for the own account. It
// reloaded the calendar list and the events of every calendar shared with the
// user, a few seconds and megabytes for each save (#1857).

const client = { getAccountId: () => 'own' } as unknown as IJMAPClient;
const push = (changed: StateChange['changed']): StateChange => ({ '@type': 'StateChange', changed });
const RANGE = { start: '2026-11-30T00:00:00', end: '2026-12-06T23:59:59' };

describe('calendar changes pushed to the email store', () => {
  const original = useCalendarStore.getState();
  const fetchCalendars = vi.fn(async () => {});
  const fetchEvents = vi.fn(async () => {});

  beforeEach(() => {
    fetchCalendars.mockClear();
    fetchEvents.mockClear();
    useCalendarStore.setState({
      supportsCalendar: true,
      dateRange: RANGE,
      selectedCalendarIds: ['cal'],
      viewMode: 'week',
      fetchCalendars,
      fetchEvents,
    } as never);
  });
  afterEach(() => useCalendarStore.setState({
    fetchCalendars: original.fetchCalendars,
    fetchEvents: original.fetchEvents,
    supportsCalendar: original.supportsCalendar,
    dateRange: original.dateRange,
    selectedCalendarIds: original.selectedCalendarIds,
  }));

  it("reloads only the own account's events after an event change", async () => {
    await useEmailStore.getState().handleStateChange(push({ own: { CalendarEvent: 'e2' } }), client);
    expect(fetchCalendars).not.toHaveBeenCalled();
    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(fetchEvents).toHaveBeenCalledWith(client, RANGE.start, RANGE.end, { accountIds: ['own'] });
  });

  it('reloads the calendars and the whole range when a calendar changed', async () => {
    await useEmailStore.getState().handleStateChange(push({ own: { Calendar: 'c2', CalendarEvent: 'e3' } }), client);
    expect(fetchCalendars).toHaveBeenCalledTimes(1);
    expect(fetchEvents).toHaveBeenCalledTimes(1);
    expect(fetchEvents).toHaveBeenCalledWith(client, RANGE.start, RANGE.end);
  });
});
