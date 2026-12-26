import { describe, it, expect } from 'vitest';
import { shiftedEnd } from '@/lib/calendar-event-form-values';
import { formatLocalDateTime } from '@/lib/calendar-event-time';
import { wallFields } from '@/lib/event-time-zone';

const w = (value: string) => wallFields(value.slice(0, 10), value.slice(11));
const shifted = (from: string, to: string, next: string, zone: string | null, original?: string) => {
  const end = shiftedEnd(w(from), w(to), w(next), zone, original);
  return end && formatLocalDateTime(end).slice(0, 16);
};

describe('shiftedEnd (event editor: end follows start, keeping duration)', () => {
  it('moves the end by as much as the start', () => {
    expect(shifted('2026-03-01T09:00', '2026-03-01T11:00', '2026-03-01T14:00', 'Europe/Berlin')).toBe('2026-03-01T16:00');
    expect(shifted('2026-03-01T00:00', '2026-03-03T00:00', '2026-03-28T00:00', null)).toBe('2026-03-30T00:00');
  });

  // New York's clocks go from 02:00 to 03:00 on 8 March 2026.
  it('keeps the length across a clock change in the zone of the fields', () => {
    expect(shifted('2026-03-08T01:00', '2026-03-08T04:00', '2026-03-09T01:00', 'America/New_York')).toBe('2026-03-09T03:00');
    expect(shifted('2026-03-07T01:00', '2026-03-07T03:00', '2026-03-08T01:00', 'America/New_York')).toBe('2026-03-08T04:00');
    expect(shifted('2026-03-07T01:00', '2026-03-07T03:00', '2026-03-08T01:00', null)).toBe('2026-03-08T03:00');
  });

  it('keeps whole days on the clock, and a length saved in hours in hours', () => {
    expect(shifted('2026-02-27T10:00', '2026-03-02T10:00', '2026-03-06T10:00', 'America/New_York')).toBe('2026-03-09T10:00');
    expect(shifted('2026-02-27T10:00', '2026-03-02T10:00', '2026-03-06T10:00', 'America/New_York', 'PT72H')).toBe('2026-03-09T11:00');
  });

  it('keeps the length while a year is being typed', () => {
    expect(shifted('2026-03-01T09:00', '2026-03-01T11:00', '0002-03-01T09:00', 'Europe/Berlin')).toBe('0002-03-01T11:00');
    expect(shifted('0002-03-01T09:00', '0002-03-01T11:00', '2027-03-01T09:00', 'Europe/Berlin')).toBe('2027-03-01T11:00');
  });

  it('leaves the end alone for an end before the start and for an empty field', () => {
    expect(shifted('2026-03-01T11:00', '2026-03-01T10:00', '2026-03-01T14:00', 'Europe/Berlin')).toBeNull();
    expect(shiftedEnd(wallFields('', ''), w('2026-03-01T11:00'), w('2026-03-01T09:00'), 'Europe/Berlin')).toBeNull();
  });
});
