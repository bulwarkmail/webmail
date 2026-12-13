import { afterEach, describe, expect, it, vi } from 'vitest';
import { endInstant, zonedWallTimeToUtc } from '../calendar-zoned-time';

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
});
