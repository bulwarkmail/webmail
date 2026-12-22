import { describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { reconcileIcsUtcTimes } from '@/lib/ics-utc-times';

// A file that gives a single event in UTC (DTSTART:...Z) names a fixed
// instant. Imported into the user's zone, the editor shows the time the
// event was announced at instead of its UTC clock.

function ics(...vevent: string[]): string {
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'METHOD:PUBLISH', 'BEGIN:VEVENT', ...vevent, 'END:VEVENT', 'END:VCALENDAR', ''].join('\n');
}

const TICKET = ics('UID:4135@cinema.example', 'DTSTART:20261222T181500Z', 'DTEND:20261222T201600Z', 'SUMMARY:Film');

describe('reconcileIcsUtcTimes with the user\'s zone', () => {
  it('moves a single UTC event to the user\'s zone at the same instant', () => {
    const parsed: Partial<CalendarEvent>[] = [{ uid: '4135@cinema.example', start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC', duration: 'PT2H1M' }];
    const [event] = reconcileIcsUtcTimes(parsed, TICKET, 'Europe/Berlin');
    expect(event).toMatchObject({ start: '2026-12-22T19:15:00', timeZone: 'Europe/Berlin', duration: 'PT2H1M' });
  });

  it('takes the duration from the file and crosses the date line when the zone does', () => {
    const late = ics('UID:late@example.org', 'DTSTART:20261231T230000Z', 'DTEND:20270101T003000Z', 'SUMMARY:Party');
    const [event] = reconcileIcsUtcTimes([{ uid: 'late@example.org', start: '2026-12-31T23:00:00', timeZone: null }], late, 'Europe/Berlin');
    expect(event).toMatchObject({ start: '2027-01-01T00:00:00', timeZone: 'Europe/Berlin', duration: 'PT1H30M' });
  });

  it('uses summer time where the instant falls in it', () => {
    const summer = ics('UID:summer@example.org', 'DTSTART:20260701T170000Z', 'DTEND:20260701T180000Z');
    const [event] = reconcileIcsUtcTimes([{ uid: 'summer@example.org', start: '2026-07-01T17:00:00', timeZone: 'Etc/UTC' }], summer, 'Europe/Berlin');
    expect(event).toMatchObject({ start: '2026-07-01T19:00:00', timeZone: 'Europe/Berlin' });
  });

  it('keeps a recurring UTC event in UTC, whose clock time would otherwise move at the DST change', () => {
    const series = ics('UID:series@example.org', 'DTSTART:20261222T181500Z', 'DTEND:20261222T191500Z', 'RRULE:FREQ=WEEKLY;COUNT=20');
    const parsed: Partial<CalendarEvent>[] = [{
      uid: 'series@example.org', start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC', duration: 'PT1H',
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly', count: 20 }] as CalendarEvent['recurrenceRules'],
    }];
    const [event] = reconcileIcsUtcTimes(parsed, series, 'Europe/Berlin');
    expect(event).toMatchObject({ start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC' });
  });

  it('keeps an event with extra dates (RDATE) in UTC, whose override keys are UTC clock times', () => {
    const extra = ics('UID:rdate@example.org', 'DTSTART:20261222T181500Z', 'DTEND:20261222T201600Z', 'RDATE:20261229T181500Z');
    const parsed: Partial<CalendarEvent>[] = [{
      uid: 'rdate@example.org', start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC', duration: 'PT2H1M',
      recurrenceOverrides: { '2026-12-29T18:15:00': {} } as CalendarEvent['recurrenceOverrides'],
    }];
    const [event] = reconcileIcsUtcTimes(parsed, extra, 'Europe/Berlin');
    expect(event).toMatchObject({ start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC' });
  });

  it('keeps UTC without a zone, as subscriptions and company calendars call it', () => {
    const [event] = reconcileIcsUtcTimes([{ uid: '4135@cinema.example', start: '2026-12-22T18:15:00', timeZone: null }], TICKET);
    expect(event).toMatchObject({ start: '2026-12-22T18:15:00', timeZone: 'Etc/UTC' });
  });

  it('leaves an event with its own zone alone', () => {
    const named = ics('UID:ny@example.org', 'DTSTART;TZID=America/New_York:20261222T090000', 'DTEND;TZID=America/New_York:20261222T100000');
    const parsed: Partial<CalendarEvent>[] = [{ uid: 'ny@example.org', start: '2026-12-22T09:00:00', timeZone: 'America/New_York', duration: 'PT1H' }];
    const [event] = reconcileIcsUtcTimes(parsed, named, 'Europe/Berlin');
    expect(event).toBe(parsed[0]);
  });
});
