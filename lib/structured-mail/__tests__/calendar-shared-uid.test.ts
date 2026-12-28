import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { bookingEventSlots, bookingEventUid, bookingUidCounts } from '../calendar';
import type { Booking, EventBooking } from '../types';

const DOMAIN = 'tickets.example.com';
const SENDER = { senderDomain: DOMAIN };

const bookingToEvents = (...args: Parameters<typeof bookingEventSlots>) =>
  bookingEventSlots(...args).filter((slot) => !slot.cancelled && slot.event).map((slot) => slot.event as Partial<CalendarEvent>);

function festivalDay(date: string, name = 'Summer Festival', status: EventBooking['status'] = 'confirmed'): EventBooking {
  return {
    key: '', kind: 'event', reference: 'ORD-7731', status, passengers: [], links: {}, source: 'json-ld',
    name,
    start: { date, time: '18:00:00', offsetMinutes: 120, utc: `${date}T16:00:00Z`, zone: 'Europe/Berlin' },
    tickets: [],
  };
}

describe('two same-named event days of one order in one mail', () => {
  const day1 = festivalDay('2026-07-10');
  const day2 = festivalDay('2026-07-11');

  it('keeps the uid free of the date, so a moved booking keeps its event', () => {
    expect(bookingEventUid(festivalDay('2026-07-12'), DOMAIN)).toBe(bookingEventUid(day1, DOMAIN));
    expect(bookingEventUid(day2, DOMAIN)).toBe(bookingEventUid(day1, DOMAIN));
  });

  it('counts the live cards sharing the uid', () => {
    expect(bookingUidCounts([day1, day2], DOMAIN).get(bookingEventUid(day1, DOMAIN))?.live).toBe(2);
  });

  it('offers neither day, adds nothing and removes nothing', () => {
    const uidCounts = bookingUidCounts([day1, day2], DOMAIN);
    for (const day of [day1, day2]) {
      expect(bookingEventSlots(day, { ...SENDER, uidCounts })).toEqual([
        { uid: bookingEventUid(day, DOMAIN), cancelled: false, event: null },
      ]);
      expect(bookingToEvents(day, { ...SENDER, uidCounts })).toEqual([]);
    }
  });

  it('still offers day 2 when a later mail lists only that day', () => {
    const uidCounts = bookingUidCounts([day2], DOMAIN);
    expect(uidCounts.get(bookingEventUid(day2, DOMAIN))?.live).toBe(1);
    expect(bookingToEvents(day2, { ...SENDER, uidCounts })).toHaveLength(1);
  });

  it('keeps the live card and blanks the cancelled one when a mail moves a booking to a new date', () => {
    const cancelledOld = festivalDay('2026-07-10', 'Summer Festival', 'cancelled');
    const confirmedNew = festivalDay('2026-07-12', 'Summer Festival', 'confirmed');
    const uidCounts = bookingUidCounts([cancelledOld, confirmedNew], DOMAIN);
    expect(uidCounts.get(bookingEventUid(confirmedNew, DOMAIN))?.live).toBe(1);
    expect(bookingEventSlots(cancelledOld, { ...SENDER, uidCounts })).toEqual([
      { uid: bookingEventUid(cancelledOld, DOMAIN), cancelled: false, event: null },
    ]);
    expect(bookingToEvents(confirmedNew, { ...SENDER, uidCounts })).toHaveLength(1);
  });

  it('does not mix up different events of one order', () => {
    const counts = bookingUidCounts([festivalDay('2026-07-10', 'Opening'), festivalDay('2026-07-10', 'Closing')], DOMAIN);
    expect([...counts.values()].map((count) => count.live)).toEqual([1, 1]);
  });

  it('treats tables the same way', () => {
    const table = (date: string) => ({ ...festivalDay(date), kind: 'restaurant', name: 'Chez Anna' }) as unknown as Booking;
    const uidCounts = bookingUidCounts([table('2026-07-10'), table('2026-07-11')], DOMAIN);
    expect(uidCounts.get(bookingEventUid(table('2026-07-10'), DOMAIN))?.live).toBe(2);
    expect(bookingToEvents(table('2026-07-11'), { ...SENDER, uidCounts })).toEqual([]);
  });
});
