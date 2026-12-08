import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCalendarStore } from '../calendar-store';
import { clearAllHooks } from '@/lib/plugin-hooks';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';

// Saving an event of a calendar shared with the user (#1970). Every Stalwart
// account's default calendar has the raw id "b", so the shared one's raw id
// is also the store id of the user's own default calendar.

function cal(overrides: Partial<Calendar>): Calendar {
  return {
    id: 'b', name: 'Cal', color: null, sortOrder: 0, isSubscribed: true, isVisible: true,
    isDefault: true, includeInAvailability: 'all', timeZone: null, shareWith: null, myRights: null,
    ...overrides,
  } as unknown as Calendar;
}

const shared: CalendarEvent = {
  id: 'ei:e1', originalId: 'e1', uid: 'uid-e1', title: 'Board', start: '2026-11-25T00:00:00', duration: 'P2D',
  timeZone: null, showWithoutTime: true, calendarIds: { 'ei:b': true }, accountId: 'ei', isShared: true,
} as unknown as CalendarEvent;

beforeEach(() => {
  clearAllHooks();
  useCalendarStore.getState().clearState();
  useCalendarStore.setState({
    calendars: [
      cal({ id: 'b', name: 'Mine', accountId: 'me' }),
      cal({ id: 'ei:b', originalId: 'b', name: 'Team', accountId: 'ei', isShared: true }),
    ],
    events: [shared],
    error: null,
  });
});

describe('updateEvent in a shared calendar', () => {
  it('writes the raw calendar id and keeps the shared calendar in the store', async () => {
    const updateCalendarEvent = vi.fn(async () => undefined);
    const client = { updateCalendarEvent, getCalendarsAccountId: () => 'me' } as unknown as IJMAPClient;

    await useCalendarStore.getState().updateEvent(client, 'ei:e1', { title: 'Board meeting', calendarIds: { 'ei:b': true } });

    expect(updateCalendarEvent).toHaveBeenCalledWith('e1', expect.objectContaining({ calendarIds: { b: true } }), undefined, 'ei');
    const stored = useCalendarStore.getState().events.find((e) => e.id === 'ei:e1');
    expect(stored?.title).toBe('Board meeting');
    expect(stored?.calendarIds).toEqual({ 'ei:b': true });
  });
});
