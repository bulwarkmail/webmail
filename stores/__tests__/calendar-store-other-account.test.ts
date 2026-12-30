import { describe, it, expect, vi, beforeEach } from 'vitest';
import { useCalendarStore } from '../calendar-store';
import { clearAllHooks } from '@/lib/plugin-hooks';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent } from '@/lib/jmap/types';
import { OtherAccountCalendarError, isInOtherAccount } from '@/lib/calendar-other-account';
import { setClientLookup } from '../client-registry';

// Every Stalwart account's default calendar has the raw id "b", so the shared one's raw id is also
// the store id of the user's own default calendar.

/** A calendar of the signed-in user's own, with every right on it. */
const makeCalendar = (over: Partial<Calendar> = {}): Calendar => ({
  id: 'c', name: 'Cal', color: null, sortOrder: 0, isSubscribed: true, isVisible: true,
  isDefault: false, includeInAvailability: 'all', timeZone: null, shareWith: null,
  myRights: {
    mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: true, mayWriteOwn: true,
    mayUpdatePrivate: true, mayRSVP: true, mayShare: true, mayDelete: true,
  },
  ...over,
} as Calendar);

const cal = (over: Partial<Calendar>) => makeCalendar({ isDefault: true, ...over });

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

describe('updateEvent into a calendar of another account', () => {
  const mine = { ...shared, id: 'e2', originalId: 'e2', calendarIds: { b: true }, accountId: 'me', isShared: false } as CalendarEvent;
  const otherLogin = { ...shared, id: 'login-b::e3', originalId: 'e3', calendarIds: { 'login-b::b': true }, accountId: 'me', localAccountId: 'login-b' } as CalendarEvent;

  // "b" exists in each of them, so the server would answer that it is done.
  it.each([
    ['from mine to a shared one', 'e2', 'ei:b'],
    ['from a shared one to mine', 'ei:e1', 'b'],
    ['between two logins', 'login-b::e3', 'login-a::b'],
  ])('is refused before anything is written: %s', async (_name, id, calendarId) => {
    const calendars = useCalendarStore.getState().calendars;
    useCalendarStore.setState({
      calendars: [...calendars, cal({ id: 'login-a::b', originalId: 'b', accountId: 'me', localAccountId: 'login-a' })],
      events: [shared, mine, otherLogin],
    });
    const updateCalendarEvent = vi.fn(async () => undefined);
    const client = { updateCalendarEvent, getCalendarsAccountId: () => 'me' } as unknown as IJMAPClient;

    await expect(useCalendarStore.getState().updateEvent(client, id, { title: 'Moved', calendarIds: { [calendarId]: true } }))
      .rejects.toBeInstanceOf(OtherAccountCalendarError);
    expect(updateCalendarEvent).not.toHaveBeenCalled();
    expect(useCalendarStore.getState().events).toEqual([shared, mine, otherLogin]);
  });

  it('lets an event that is no longer listed go into a calendar of its own shared account', async () => {
    useCalendarStore.setState({ events: [] });
    const updateCalendarEvent = vi.fn(async () => undefined);
    const client = { updateCalendarEvent, getCalendarsAccountId: () => 'me' } as unknown as IJMAPClient;
    await useCalendarStore.getState().updateEvent(client, 'ei:e1', { calendarIds: { 'ei:b': true } });
    expect(updateCalendarEvent).toHaveBeenCalledTimes(1);
  });

  it('still moves between two calendars of one account', async () => {
    useCalendarStore.setState({ calendars: [...useCalendarStore.getState().calendars, cal({ id: 'ei:c', originalId: 'c', accountId: 'ei', isShared: true })] });
    const updateCalendarEvent = vi.fn(async () => undefined);
    const client = { updateCalendarEvent, getCalendarsAccountId: () => 'me' } as unknown as IJMAPClient;
    await useCalendarStore.getState().updateEvent(client, 'ei:e1', { calendarIds: { 'ei:c': true } });
    expect(updateCalendarEvent).toHaveBeenCalledWith('e1', expect.objectContaining({ calendarIds: { c: true } }), undefined, 'ei');
  });

  it('refuses moving a shared event into a newly created own calendar before refetch', async () => {
    const updateCalendarEvent = vi.fn(async () => undefined);
    const client = {
      updateCalendarEvent,
      createCalendar: vi.fn(async (c: Partial<Calendar>) => makeCalendar({ ...c, id: 'c', accountId: undefined })),
      getCalendarsAccountId: () => 'me',
      getAccountId: () => 'me',
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => 'user@example.org',
    } as unknown as IJMAPClient;

    await useCalendarStore.getState().createCalendar(client, { name: 'Private' });

    await expect(useCalendarStore.getState().updateEvent(client, 'ei:e1', { calendarIds: { c: true } }))
      .rejects.toBeInstanceOf(OtherAccountCalendarError);
    expect(updateCalendarEvent).not.toHaveBeenCalled();
    // Also catches an own calendar without accountId (e.g. from single-account getCalendars).
    expect(isInOtherAccount(shared, { raw: true }, [cal({ id: 'raw', accountId: undefined, isShared: false })])).toBe(true);
  });

  it('refuses moving another login\'s event into a newly created active-login calendar', async () => {
    const updateCalendarEvent = vi.fn(async () => undefined);
    const otherUpdate = vi.fn(async () => undefined);
    const client = {
      updateCalendarEvent,
      createCalendar: vi.fn(async (c: Partial<Calendar>) => makeCalendar({ ...c, id: 'c', accountId: undefined })),
      getCalendarsAccountId: () => 'me',
      getAccountId: () => 'me',
      getServerUrl: () => 'https://mail.example.org',
      getUsername: () => 'user@example.org',
    } as unknown as IJMAPClient;
    const otherClient = { updateCalendarEvent: otherUpdate, getCalendarsAccountId: () => 'me' } as unknown as IJMAPClient;
    useCalendarStore.setState({
      accountClients: [{ localAccountId: 'login-a', client }, { localAccountId: 'login-b', client: otherClient }],
      accountClientsActiveId: 'login-a',
      events: [otherLogin],
    });
    setClientLookup((id) => (id === 'login-b' ? otherClient : id === 'login-a' ? client : undefined));

    try {
      await useCalendarStore.getState().createCalendar(client, { name: 'Active new' });

      await expect(useCalendarStore.getState().updateEvent(client, 'login-b::e3', { calendarIds: { c: true } }))
        .rejects.toBeInstanceOf(OtherAccountCalendarError);
      expect(updateCalendarEvent).not.toHaveBeenCalled();
      expect(otherUpdate).not.toHaveBeenCalled();
    } finally {
      setClientLookup(() => undefined);
    }
  });
});
