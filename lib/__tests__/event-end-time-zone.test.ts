import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { eventFormEndTimeZone, eventZonedTimes, wallInZone, zonedTimesText } from '@/lib/event-time-zone';
import { shiftedEnd, timedFormDuration } from '@/lib/calendar-event-form-values';
import { eventToICS } from '@/lib/calendar-ics-export';
import { buildCopyToCalendarData } from '@/lib/calendar-targets';
import { getEventEndDate, getEventStartDate } from '@/lib/calendar-utils';
import { AUTO_TIME_ZONE, type WallClock } from '@/lib/timezone';
import { useSettingsStore } from '@/stores/settings-store';

// #2749: an event that ends in another zone than it starts in (JSCalendar
// endTimeZone). The duration is exact time; the end zone only says on which
// clock the end is shown and edited.

const NY = 'America/New_York';
const LONDON = 'Europe/London';
const wall = (s: string): WallClock => {
  const [date, time] = s.split('T');
  const [year, month, day] = date.split('-').map(Number);
  const [hour, minute] = time.split(':').map(Number);
  return { year, month, day, hour, minute, second: 0 };
};

/** The length a save writes for a start and an end typed on their own clocks. */
const flightDuration = (start: string, startZone: string, end: string, endZone: string) =>
  timedFormDuration(wall(start), wallInZone(wall(end), endZone, startZone), startZone, undefined);

beforeEach(() => useSettingsStore.setState({ timeZone: 'Europe/Berlin' }));
afterEach(() => useSettingsStore.setState({ timeZone: AUTO_TIME_ZONE }));

describe('eventFormEndTimeZone', () => {
  it('is the event end zone as Intl spells it', () => {
    expect(eventFormEndTimeZone({ endTimeZone: 'europe/london', showWithoutTime: false }, NY)).toBe(LONDON);
  });

  it('is none without one, for the start zone, all-day, floating and unknown zones', () => {
    expect(eventFormEndTimeZone({ showWithoutTime: false }, NY)).toBeNull();
    expect(eventFormEndTimeZone({ endTimeZone: null, showWithoutTime: false }, NY)).toBeNull();
    expect(eventFormEndTimeZone({ endTimeZone: NY, showWithoutTime: false }, NY)).toBeNull();
    expect(eventFormEndTimeZone({ endTimeZone: LONDON, showWithoutTime: true }, NY)).toBeNull();
    expect(eventFormEndTimeZone({ endTimeZone: LONDON, showWithoutTime: false }, null)).toBeNull();
    expect(eventFormEndTimeZone({ endTimeZone: 'Mars/Olympus_Mons', showWithoutTime: false }, NY)).toBeNull();
    expect(eventFormEndTimeZone(null, NY)).toBeNull();
  });
});

describe('wallInZone', () => {
  it('reads a London clock on the New York one', () => {
    expect(wallInZone(wall('2026-12-10T22:00'), LONDON, NY)).toEqual(wall('2026-12-10T17:00'));
  });

  it('is the clock as it is without two zones, or with a date still being typed', () => {
    expect(wallInZone(wall('2026-12-10T22:00'), LONDON, null)).toEqual(wall('2026-12-10T22:00'));
    expect(wallInZone(wall('2026-12-10T22:00'), LONDON, LONDON)).toEqual(wall('2026-12-10T22:00'));
    expect(wallInZone(wall('0002-12-10T22:00'), LONDON, NY)).toEqual(wall('0002-12-10T22:00'));
  });
});

describe('the length of a flight across zones', () => {
  it('New York 10:00 to London 22:00 is seven hours', () => {
    expect(flightDuration('2026-12-10T10:00', NY, '2026-12-10T22:00', LONDON)).toBe('PT7H');
  });

  it('Sydney 06:00 to Los Angeles 22:00 the day before is eleven hours', () => {
    // 2026-12-09T19:00Z to 2026-12-10T06:00Z.
    expect(flightDuration('2026-12-10T06:00', 'Australia/Sydney', '2026-12-09T22:00', 'America/Los_Angeles')).toBe('PT11H');
  });

  it('counts exact time when the clocks change on one side only', () => {
    // London goes to summer time on 29 March 2026, New York did on 8 March:
    // 18:00 in New York (22:00Z) to 07:00 in London (06:00Z) is eight hours.
    expect(flightDuration('2026-03-28T18:00', NY, '2026-03-29T07:00', LONDON)).toBe('PT8H');
  });

  it('keeps the length when the start moves, the end read on its own clock again', () => {
    const start = wall('2026-12-10T10:00');
    const end = wallInZone(wall('2026-12-10T22:00'), LONDON, NY);
    const next = shiftedEnd(start, end, wall('2026-12-11T09:30'), NY, 'PT7H');
    expect(wallInZone(next!, NY, LONDON)).toEqual(wall('2026-12-11T21:30'));
  });

  it('keeps the length across one side clock change', () => {
    // A week later London has changed its clocks, New York had not yet.
    const start = wall('2026-03-21T18:00');
    const end = wallInZone(wall('2026-03-22T06:00'), LONDON, NY);
    const next = shiftedEnd(start, end, wall('2026-03-28T18:00'), NY, 'PT8H');
    expect(wallInZone(next!, NY, LONDON)).toEqual(wall('2026-03-29T07:00'));
  });
});

// 10:00 New York to 22:00 London on 10 December: 15:00Z to 22:00Z.
const flight = {
  id: 'e1', uid: 'flight@example.com', '@type': 'Event', title: 'Flight', description: '',
  start: '2026-12-10T10:00:00', duration: 'PT7H', timeZone: NY, endTimeZone: LONDON,
  utcStart: '2026-12-10T15:00:00Z', utcEnd: '2026-12-10T22:00:00Z',
  showWithoutTime: false, calendarIds: { cal: true },
} as unknown as CalendarEvent;

describe('eventZonedTimes with an end zone', () => {
  it('shows each end on its own clock, with both cities', () => {
    const start = getEventStartDate(flight);
    const end = getEventEndDate(flight);
    const zoned = eventZonedTimes(flight, start, end)!;
    expect(zoned).toMatchObject({ zone: 'New York', endZone: 'London' });
    expect(zoned.end.getHours()).toBe(22);
    expect(zonedTimesText(zoned, start, end, 'HH:mm', 'en'))
      .toEqual({ times: '10:00 New York – 22:00', zone: 'London', local: '16:00–23:00' });
  });

  it('is shown for a user in the start zone, the end being on another clock', () => {
    useSettingsStore.setState({ timeZone: NY });
    const zoned = eventZonedTimes(flight, getEventStartDate(flight), getEventEndDate(flight));
    expect(zoned?.endZone).toBe('London');
  });

  it('names the days when the end is on another one', () => {
    const night = { ...flight, start: '2026-12-10T22:00:00', utcStart: '2026-12-11T03:00:00Z', utcEnd: '2026-12-11T10:00:00Z' } as CalendarEvent;
    const start = getEventStartDate(night);
    const end = getEventEndDate(night);
    const text = zonedTimesText(eventZonedTimes(night, start, end)!, start, end, 'HH:mm', 'en');
    expect(text.times).toBe('Thu 22:00 New York – Fri 10:00');
    expect(text.zone).toBe('London');
  });

  it('is as before without one', () => {
    const { endTimeZone: _none, ...plain } = flight;
    const start = getEventStartDate(plain as CalendarEvent);
    const end = getEventEndDate(plain as CalendarEvent);
    const zoned = eventZonedTimes(plain, start, end)!;
    expect(zoned.endZone).toBeUndefined();
    expect(zonedTimesText(zoned, start, end, 'HH:mm', 'en')).toEqual({ times: '10:00–17:00', zone: 'New York', local: '16:00–23:00' });
    useSettingsStore.setState({ timeZone: NY });
    expect(eventZonedTimes(plain, getEventStartDate(plain as CalendarEvent), getEventEndDate(plain as CalendarEvent))).toBeNull();
  });
});

describe('ICS export with an end zone', () => {
  const unfold = (ics: string) => ics.replace(/\r\n /g, '').split('\r\n');

  it('writes DTEND on the end zone clock', () => {
    const lines = unfold(eventToICS(flight));
    expect(lines).toContain('DTSTART;TZID=America/New_York:20261210T100000');
    expect(lines).toContain('DTEND;TZID=Europe/London:20261210T220000');
    expect(lines.some((l) => l.startsWith('DURATION'))).toBe(false);
  });

  it('works the end out from the start without the server instants', () => {
    const lines = unfold(eventToICS({ ...flight, utcStart: null, utcEnd: null }));
    expect(lines).toContain('DTEND;TZID=Europe/London:20261210T220000');
  });

  it('writes DTEND as before without one', () => {
    const { endTimeZone: _none, ...plain } = flight;
    const lines = unfold(eventToICS(plain as CalendarEvent));
    expect(lines).toContain('DTEND:20261210T220000Z');
  });
});

describe('copy to another calendar', () => {
  it('keeps the end zone', () => {
    expect(buildCopyToCalendarData(flight, 'other')).toMatchObject({ timeZone: NY, endTimeZone: LONDON, duration: 'PT7H' });
  });

  it('adds none to an event without one', () => {
    const { endTimeZone: _none, ...plain } = flight;
    expect(buildCopyToCalendarData(plain as CalendarEvent, 'other')).not.toHaveProperty('endTimeZone');
  });
});
