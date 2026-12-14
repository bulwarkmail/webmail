import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { format } from 'date-fns';
import { getEventEndDate, getEventDisplayEndDate } from '../calendar-utils';
import { computeFireTime } from '../calendar-alerts';
import type { CalendarEvent } from '../jmap/types';
import { useSettingsStore } from '@/stores/settings-store';

const originalZone = useSettingsStore.getState().timeZone;
const local = (date: Date) => format(date, 'yyyy-MM-dd HH:mm:ss');

describe('calendar duration arithmetic', () => {
  beforeEach(() => { useSettingsStore.setState({ timeZone: 'Europe/Berlin' }); });
  afterEach(() => { useSettingsStore.setState({ timeZone: originalZone }); });

  it.each([
    ['PT0S', '2026-03-28 23:59:45'],
    ['PT45S', '2026-03-29 00:00:30'],
    ['P1M', '2026-03-28 23:59:45'],
    ['-PT15M', '2026-03-28 23:59:45'],
    ['PT5Mbad', '2026-03-28 23:59:45'],
    ['P1W2DT1H2M3S', '2026-04-07 01:01:48'],
  ])('keeps floating times local and rejects unsupported event lengths (%s)', (duration, expected) => {
    const event = { start: '2026-03-28T23:59:45', duration } as CalendarEvent;
    expect(local(getEventEndDate(event))).toBe(expected);
  });

  it.each([
    ['2026-03-29T01:30:00', 'PT1H', '2026-03-29 03:30:00'],
    ['2026-03-28T12:00:00', 'P1D', '2026-03-29 12:00:00'],
    ['2026-10-25T01:30:00', 'PT2H', '2026-10-25 02:30:00'],
  ])('adds nominal days and elapsed hours in the event zone (%s)', (start, duration, expected) => {
    expect(local(getEventEndDate({ start, duration, timeZone: 'Europe/Berlin' } as CalendarEvent))).toBe(expected);
  });

  it('keeps an all-day event on the day the clocks advance', () => {
    const event = { start: '2026-03-08T00:00:00', duration: 'P1D', showWithoutTime: true } as CalendarEvent;
    expect(local(getEventDisplayEndDate(event))).toBe('2026-03-08 23:59:59');
  });

  it('anchors end reminders to the actual instant and preserves seconds', () => {
    const event = { start: '2026-03-29T01:30:00', utcStart: '2026-03-29T00:30:00Z', duration: 'PT1H30S' } as CalendarEvent;
    expect(computeFireTime(event, { '@type': 'OffsetTrigger', relativeTo: 'end', offset: '-PT15S' }))
      .toBe(Date.parse('2026-03-29T01:30:15Z'));
  });
});
