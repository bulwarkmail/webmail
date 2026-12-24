import { describe, expect, it } from 'vitest';
import { bookingEventSlots, bookingEventUid, bookingToEvents, sharedCardUids } from '../calendar';
import type { Booking, EventBooking } from '../types';

const DOMAIN = 'tickets.example.com';
const SENDER = { senderDomain: DOMAIN };

function festivalDay(date: string, name = 'Summer Festival'): EventBooking {
  return {
    key: '', kind: 'event', reference: 'ORD-7731', status: 'confirmed', passengers: [], links: {}, source: 'json-ld',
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

  it('finds the uid the two cards share', () => {
    expect([...sharedCardUids([day1, day2], DOMAIN)]).toEqual([bookingEventUid(day1, DOMAIN)]);
  });

  it('offers neither day, adds nothing and removes nothing', () => {
    const sharedUids = sharedCardUids([day1, day2], DOMAIN);
    for (const day of [day1, day2]) {
      expect(bookingEventSlots(day, { ...SENDER, sharedUids })).toEqual([
        { uid: bookingEventUid(day, DOMAIN), cancelled: false, event: null },
      ]);
      expect(bookingToEvents(day, { ...SENDER, sharedUids })).toEqual([]);
    }
  });

  it('still offers day 2 when a later mail lists only that day', () => {
    const sharedUids = sharedCardUids([day2], DOMAIN);
    expect(sharedUids.size).toBe(0);
    expect(bookingToEvents(day2, { ...SENDER, sharedUids })).toHaveLength(1);
  });

  it('does not mix up different events of one order', () => {
    expect(sharedCardUids([festivalDay('2026-07-10', 'Opening'), festivalDay('2026-07-10', 'Closing')], DOMAIN).size).toBe(0);
  });

  it('treats tables the same way', () => {
    const table = (date: string) => ({ ...festivalDay(date), kind: 'restaurant', name: 'Chez Anna' }) as unknown as Booking;
    const sharedUids = sharedCardUids([table('2026-07-10'), table('2026-07-11')], DOMAIN);
    expect(sharedUids.size).toBe(1);
    expect(bookingToEvents(table('2026-07-11'), { ...SENDER, sharedUids })).toEqual([]);
  });
});
