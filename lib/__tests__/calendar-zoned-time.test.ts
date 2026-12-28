import { afterEach, describe, expect, it, vi } from 'vitest';
import { endInstant, zonedWallTimeToUtc } from '../calendar-zoned-time';
import { fromWallClock } from '../timezone-core';

afterEach(() => { vi.restoreAllMocks(); });

describe('time zone formatters for calendar arithmetic', () => {
  // The store, the reminders and every rendered end date call these per
  // event: building an Intl formatter each time made them slow.
  it('builds one formatter per zone across calls', () => {
    const construct = vi.spyOn(Intl, 'DateTimeFormat');
    const start = new Date('2026-03-28T11:00:00Z');
    expect(endInstant(start, 'P1D', 'Asia/Kathmandu').toISOString()).toBe('2026-03-29T11:00:00.000Z');
    expect(endInstant(start, 'P2D', 'Asia/Kathmandu').toISOString()).toBe('2026-03-30T11:00:00.000Z');
    expect(zonedWallTimeToUtc(new Date(2026, 2, 29, 12), 'Asia/Kathmandu')?.toISOString()).toBe('2026-03-29T06:15:00.000Z');
    expect(construct).toHaveBeenCalledOnce();
  });

  it('tries a zone the runtime rejects only once', () => {
    const construct = vi.spyOn(Intl, 'DateTimeFormat');
    const start = new Date('2026-03-28T11:00:00Z');
    expect(endInstant(start, 'P1D', 'Not/A_Zone').toISOString()).toBe('2026-03-29T11:00:00.000Z');
    expect(zonedWallTimeToUtc(new Date(2026, 2, 29, 12), 'Not/A_Zone')).toBeNull();
    expect(construct).toHaveBeenCalledOnce();
  });

  // Zone names come from event data, invitations included.
  it('forgets the oldest zone once it holds 500, however many names arrive', () => {
    const noon = new Date(2026, 2, 29, 12);
    zonedWallTimeToUtc(noon, 'Bogus/First');
    for (let i = 0; i < 500; i++) zonedWallTimeToUtc(noon, `Bogus/Zone_${i}`);
    const construct = vi.spyOn(Intl, 'DateTimeFormat');
    zonedWallTimeToUtc(noon, 'Bogus/Zone_499');
    expect(construct).not.toHaveBeenCalled();
    zonedWallTimeToUtc(noon, 'Bogus/First');
    expect(construct).toHaveBeenCalledOnce();
  });
});

describe('a time the clocks skip', () => {
  // RFC 5545 3.3.5: read with the offset from before the change.
  it.each([
    ['America/New_York', 8, '2026-03-08T07:30:00.000Z'],
    ['Europe/Berlin', 29, '2026-03-29T01:30:00.000Z'],
  ])('moves past the gap in %s', (zone, day, instant) => {
    expect(zonedWallTimeToUtc(new Date(2026, 2, day, 2, 30), zone)?.toISOString()).toBe(instant);
    expect(fromWallClock({ year: 2026, month: 3, day, hour: 2, minute: 30, second: 0 }, zone).toISOString()).toBe(instant);
  });
});
