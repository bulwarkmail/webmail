import { describe, expect, it } from 'vitest';
import { formEnd, formStart, timedFormDuration } from '@/lib/calendar-event-form-values';
import { endInstant } from '@/lib/calendar-zoned-time';
import { expandRecurringEvents } from '@/lib/recurrence-expansion';
import { wallFields } from '@/lib/event-time-zone';
import { fromWallClock } from '@/lib/timezone';
import type { CalendarEvent, CalendarRecurrenceRule } from '@/lib/jmap/types';

describe('the editors\' date and time fields as LocalDateTime', () => {
  it('reads a timed start and end from the fields', () => {
    expect(formStart('2026-03-29', '09:30', false)).toBe('2026-03-29T09:30:00');
    expect(formEnd('2026-03-29', '10:15', false)).toBe('2026-03-29T10:15:00');
  });

  it('covers the whole day of an all-day event, whatever the time field holds', () => {
    expect(formStart('2026-03-29', '09:30', true)).toBe('2026-03-29T00:00:00');
    expect(formEnd('2026-03-30', '', true)).toBe('2026-03-30T23:59:59');
  });
});

const duration = (from: string, to: string, zone: string | null, original?: string) =>
  timedFormDuration(wallFields(from.slice(0, 10), from.slice(11)), wallFields(to.slice(0, 10), to.slice(11)), zone, original);

describe('the length the editor saves for a whole series (#2520)', () => {
  const series = (from: string, to: string, original?: string) =>
    timedFormDuration(wallFields(from.slice(0, 10), from.slice(11)), wallFields(to.slice(0, 10), to.slice(11)), 'Europe/Berlin', original, true);

  it.each([
    ['forward', '2026-03-29T01:00', '2026-03-29T04:00', 'PT3H', 'PT2H'],
    ['back', '2026-10-25T01:00', '2026-10-25T04:00', 'PT3H', 'PT4H'],
    ['forward, over a day', '2026-03-28T10:00', '2026-03-29T12:30', 'P1DT2H30M', 'P1DT2H30M'],
  ])('is the time on the clock, on the night the clocks go %s', (_night, from, to, all, once) => {
    expect(series(from, to)).toBe(all);
    expect(duration(from, to, 'Europe/Berlin')).toBe(once);
  });

  it('stays as it was when that night still ends where it did', () => {
    expect(series('2026-03-29T01:00', '2026-03-29T05:00', 'PT3H')).toBe('PT3H');
  });
});

describe('the length the editor saves for a timed event', () => {
  // Weekly Friday 10:00 to Monday 10:00, made in a week without a clock
  // change; the weekend the clocks change still ends on Monday 10:00.
  it.each([
    ['Europe/Berlin', '2026-03-13T10:00', '2026-03-16T10:00', '2026-03-26T00:00:00', '2026-03-28T00:00:00', '2026-03-30T08:00:00.000Z'],
    ['Europe/Berlin', '2026-10-16T10:00', '2026-10-19T10:00', '2026-10-22T00:00:00', '2026-10-24T00:00:00', '2026-10-26T09:00:00.000Z'],
    ['America/New_York', '2026-02-20T10:00', '2026-02-23T10:00', '2026-03-05T00:00:00', '2026-03-07T00:00:00', '2026-03-09T14:00:00.000Z'],
    ['America/New_York', '2026-10-23T10:00', '2026-10-26T10:00', '2026-10-29T00:00:00', '2026-10-31T00:00:00', '2026-11-02T15:00:00.000Z'],
  ])('keeps a weekly series in %s on its wall clock (%s)', (zone, from, to, rangeStart, rangeEnd, expectedEnd) => {
    const master = {
      id: 'weekly', uid: 'weekly', calendarIds: { cal: true }, title: 'Weekend',
      start: `${from}:00`, timeZone: zone, duration: duration(from, to, zone),
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' } as CalendarRecurrenceRule],
    } as unknown as CalendarEvent;
    const [occurrence] = expandRecurringEvents([master], rangeStart, rangeEnd);
    expect(occurrence.utcEnd).toBe(expectedEnd);
  });

  it.each([
    ['Europe/Berlin', '2026-03-27T10:00', '2026-03-30T10:00'],
    ['Europe/Berlin', '2026-10-23T10:00', '2026-10-26T10:00'],
    ['America/New_York', '2026-03-06T10:00', '2026-03-09T10:00'],
    ['America/New_York', '2026-10-30T10:00', '2026-11-02T10:00'],
  ])('ends a single event in %s across the clock change where it was put (%s)', (zone, from, to) => {
    const start = fromWallClock(wallFields(from.slice(0, 10), from.slice(11)), zone);
    const end = fromWallClock(wallFields(to.slice(0, 10), to.slice(11)), zone);
    expect(endInstant(start, duration(from, to, zone), zone).toISOString()).toBe(end.toISOString());
  });

  it('gives a floating event whole days', () => {
    expect(duration('2026-03-27T10:00', '2026-03-30T10:00', null)).toBe('P3D');
  });

  it('counts the night of the clock change by the time that passes', () => {
    expect(duration('2026-03-28T23:00', '2026-03-29T05:00', 'Europe/Berlin')).toBe('PT5H');
  });

  it('adds the exact remainder after the whole days', () => {
    expect(duration('2026-03-27T10:00', '2026-03-29T09:00', 'Europe/Berlin')).toBe('P1DT22H');
  });

  it('saves a day-long event with seconds the fields can\'t show as a day again', () => {
    expect(duration('2026-03-13T10:00', '2026-03-14T10:00', 'Europe/Berlin', 'P1DT30S')).toBe('P1D');
  });

  it('keeps a nominal length that still reaches the chosen end', () => {
    expect(duration('2026-03-27T10:00', '2026-03-30T09:00', 'Europe/Berlin', 'P2DT23H')).toBe('P2DT23H');
  });
});
