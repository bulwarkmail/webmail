import { describe, expect, it } from 'vitest';
import { gridDayOf, readTeams, teamDayStatus } from '../team-availability';
import type { BusyPeriod } from '../jmap/types';

const BERLIN = 'Europe/Berlin';
// Thursday 5 November 2026 in Berlin (UTC+1), with day hours from 9 to 17.
const THURSDAY = { year: 2026, month: 11, day: 5 };
const HOURS = { from: 9 * 60, to: 17 * 60 };
const busy = (utcStart: string, utcEnd: string, busyStatus: BusyPeriod['busyStatus'] = 'confirmed'): BusyPeriod => ({ utcStart, utcEnd, busyStatus });

describe('a day on the Team view', () => {
  it('is free when nothing falls into the day hours', () => {
    const evening = busy('2026-11-05T18:00:00Z', '2026-11-05T20:00:00Z'); // 19-21
    expect(teamDayStatus([evening], THURSDAY, BERLIN, HOURS)).toEqual({ kind: 'free', tentative: false });
  });

  it('is partly busy with a meeting, and only tentatively so when the meeting is tentative', () => {
    const meeting = busy('2026-11-05T09:00:00Z', '2026-11-05T10:00:00Z'); // 10-11
    expect(teamDayStatus([meeting], THURSDAY, BERLIN, HOURS)).toEqual({ kind: 'partly', tentative: false });
    expect(teamDayStatus([{ ...meeting, busyStatus: 'tentative' }], THURSDAY, BERLIN, HOURS)).toEqual({ kind: 'partly', tentative: true });
  });

  it('is away on every day of a holiday that covers the day hours', () => {
    // Wednesday 4 to Friday 6 November, whole days in Berlin.
    const holiday = busy('2026-11-03T23:00:00Z', '2026-11-06T23:00:00Z', 'unavailable');
    expect(teamDayStatus([holiday], THURSDAY, BERLIN, HOURS)).toEqual({ kind: 'away', tentative: false });
    expect(teamDayStatus([holiday], { year: 2026, month: 11, day: 7 }, BERLIN, HOURS)).toEqual({ kind: 'free', tentative: false });
  });

  it('is away when meetings back to back fill the day hours', () => {
    const periods = [
      busy('2026-11-05T07:00:00Z', '2026-11-05T12:00:00Z'), // 8-13
      busy('2026-11-05T12:00:00Z', '2026-11-05T17:00:00Z'), // 13-18
    ];
    expect(teamDayStatus(periods, THURSDAY, BERLIN, HOURS)).toEqual({ kind: 'away', tentative: false });
  });

  it('is only maybe away when tentative time is needed to fill the day hours', () => {
    const periods = [
      busy('2026-11-05T08:00:00Z', '2026-11-05T12:00:00Z'), // 9-13
      busy('2026-11-05T12:00:00Z', '2026-11-05T16:00:00Z', 'tentative'), // 13-17
    ];
    expect(teamDayStatus(periods, THURSDAY, BERLIN, HOURS)).toEqual({ kind: 'away', tentative: true });
  });

  it('reads a calendar grid date as the day on its wall clock', () => {
    expect(gridDayOf(new Date(2026, 10, 5, 23, 30))).toEqual(THURSDAY);
  });
});

describe('the people kept for the Team view', () => {
  it('reads each account’s people and drops what isn’t a person with an address', () => {
    const stored = {
      'account-a': [{ name: 'Bob', email: 'bob@example.org' }, { name: '', email: 'carol@example.org' }, { email: 'dan@example.org' }, { name: 'Eve', email: 'eve' }],
      'account-b': 'bob@example.org',
    };
    expect(readTeams(stored)).toEqual({
      'account-a': [{ name: 'Bob', email: 'bob@example.org' }, { name: '', email: 'carol@example.org' }],
    });
    expect(readTeams([{ name: 'Bob', email: 'bob@example.org' }])).toEqual({});
    expect(readTeams(undefined)).toEqual({});
  });
});
