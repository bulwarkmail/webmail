import { act, renderHook } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Calendar, CalendarEvent, Email } from '@/lib/jmap/types';
import type { EventBooking, StructuredCard } from '@/lib/structured-mail';
import { bookingEventSlots, bookingEventUid } from '@/lib/structured-mail/calendar';
import { useAuthStore } from '@/stores/auth-store';
import { useCalendarStore } from '@/stores/calendar-store';
import { usePolicyStore } from '@/stores/policy-store';
import { MailCardsContext } from '../mail-cards-context';
import { useBookingCalendar } from '../use-booking-calendar';

const NOW = new Date('2026-11-01T12:00:00Z');
const DOMAIN = 'tickets.example.com';
const EMAIL = { from: [{ email: `orders@${DOMAIN}` }], subject: 'Your tickets ORD-7731' } as unknown as Email;

const bookingToEvents = (...args: Parameters<typeof bookingEventSlots>) =>
  bookingEventSlots(...args).filter((slot) => !slot.cancelled && slot.event).map((slot) => slot.event as Partial<CalendarEvent>);

function festivalDay(date: string, status: EventBooking['status'] = 'confirmed'): EventBooking {
  return {
    key: '', kind: 'event', reference: 'ORD-7731', status, passengers: [], links: {}, source: 'json-ld',
    name: 'Summer Festival',
    start: { date, time: '18:00:00', offsetMinutes: 120, utc: `${date}T16:00:00Z`, zone: 'Europe/Berlin' },
    tickets: [],
  };
}

/** CalendarEvent/get's shape for an event made from `wanted`. */
function stored(wanted: Partial<CalendarEvent>, id: string): CalendarEvent {
  return {
    ...wanted, id, calendarIds: { 'cal-default': true }, utcStart: null, utcEnd: null, participants: null,
    description: 'whatever the server keeps',
  } as unknown as CalendarEvent;
}

const rights = (write: boolean) => ({ mayReadFreeBusy: true, mayReadItems: true, mayWriteAll: write, mayWriteOwn: write, mayUpdatePrivate: true, mayRSVP: true, mayShare: false, mayDelete: write });
const cal = (id: string, extra: Partial<Calendar> = {}): Calendar => ({
  id, name: id, color: '#3366ff', isDefault: false, isSubscribed: true, isVisible: true, sortOrder: 0, description: null,
  includeInAvailability: 'all', defaultAlertsWithTime: null, defaultAlertsWithoutTime: null, timeZone: null, shareWith: null,
  myRights: rights(true), ...extra,
} as Calendar);

const client = { queryCalendarEvents: vi.fn() };
const createEvent = vi.fn();
const updateEvent = vi.fn();
const deleteEvent = vi.fn();

const initialCalendar = useCalendarStore.getState();
const initialAuth = useAuthStore.getState();
const initialPolicy = usePolicyStore.getState();

/** The calendar holds these events, found by uid. */
function calendarHolds(events: CalendarEvent[]) {
  client.queryCalendarEvents.mockImplementation(async (filter: { uid: string }) => events.filter((e) => e.uid === filter.uid));
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(NOW);
  client.queryCalendarEvents.mockReset();
  calendarHolds([]);
  createEvent.mockReset().mockResolvedValue(null);
  updateEvent.mockReset().mockResolvedValue(true);
  deleteEvent.mockReset().mockResolvedValue(true);
  usePolicyStore.setState((s) => ({ policy: { ...s.policy, features: { ...s.policy.features, calendarEnabled: true } } }));
  useAuthStore.setState({ client: client as never, activeAccountId: null });
  useCalendarStore.setState({
    supportsCalendar: true,
    calendars: [cal('cal-default', { isDefault: true })],
    events: [],
    icalSubscriptions: [],
    createEvent, updateEvent, deleteEvent,
    setSelectedDate: vi.fn(),
  });
});

afterEach(() => {
  vi.useRealTimers();
  useCalendarStore.setState(initialCalendar, true);
  useAuthStore.setState(initialAuth, true);
  usePolicyStore.setState(initialPolicy, true);
});

/** One macrotask: the mocked calendar lookup resolves in microtasks, so it has settled after it. */
const afterLookup = () => act(() => new Promise<void>((resolve) => { setTimeout(resolve, 0); }));

async function settledFor(card: StructuredCard, mailCards: StructuredCard[]) {
  const wrapper = ({ children }: { children: ReactNode }) => createElement(MailCardsContext.Provider, { value: mailCards }, children);
  const hook = renderHook(() => useBookingCalendar(card, EMAIL), { wrapper });
  await afterLookup();
  return hook.result.current;
}

describe('useBookingCalendar: two same-named event days in one mail', () => {
  const day1 = festivalDay('2026-12-10');
  const day2 = festivalDay('2026-12-11');
  const mail: StructuredCard[] = [day1, day2];

  it('offers neither day once day 1 is in the calendar, so day 2 cannot move day 1', async () => {
    const [wanted] = bookingToEvents(day1, { senderDomain: DOMAIN });
    calendarHolds([stored(wanted, 'ev-day-1')]);

    expect((await settledFor(day2, mail)).status).toBe('hidden');
    expect((await settledFor(day1, mail)).status).toBe('hidden');
    // The lookup ran, so the card was active and not hidden for an unrelated reason.
    expect(client.queryCalendarEvents).toHaveBeenCalledWith({ uid: bookingEventUid(day1, DOMAIN) });
    expect(updateEvent).not.toHaveBeenCalled();
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('offers neither day while the calendar is empty, so one add cannot cover only one day', async () => {
    expect((await settledFor(day1, mail)).status).toBe('hidden');
    expect((await settledFor(day2, mail)).status).toBe('hidden');
    expect(createEvent).not.toHaveBeenCalled();
  });

  it('still offers Add for a day that is alone in its mail', async () => {
    expect((await settledFor(day2, [day2])).status).toBe('add');
  });

  it('hides both Remove actions when two cancelled dates match one saved event', async () => {
    const cancellations = [festivalDay('2026-12-10', 'cancelled'), festivalDay('2026-12-11', 'cancelled')];
    const [saved] = bookingToEvents(day1, { senderDomain: DOMAIN });
    calendarHolds([stored(saved, 'ev-day-1')]);

    for (const card of cancellations) expect((await settledFor(card, cancellations)).status).toBe('hidden');
  });

  it('offers Update for the new date and hides the cancelled old date in a reschedule mail', async () => {
    const oldCancelled = festivalDay('2026-12-10', 'cancelled');
    const newConfirmed = festivalDay('2026-12-15', 'confirmed');
    const rescheduleMail: StructuredCard[] = [oldCancelled, newConfirmed];
    const [storedOld] = bookingToEvents(day1, { senderDomain: DOMAIN });
    calendarHolds([stored(storedOld, 'ev-day-1')]);

    expect((await settledFor(oldCancelled, rescheduleMail)).status).toBe('hidden');
    expect((await settledFor(newConfirmed, rescheduleMail)).status).toBe('update');
  });
});
