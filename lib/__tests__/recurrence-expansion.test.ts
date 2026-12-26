import { afterEach, beforeEach, describe, it, expect } from 'vitest';
import { parseISO } from 'date-fns';
import { expandRecurringEvents, occurrencesBefore, seriesOccursAt } from '../recurrence-expansion';
import { computeFireTime } from '../calendar-alerts';
import type { CalendarEvent, CalendarRecurrenceRule } from '@/lib/jmap/types';

/**
 * Helper: builds a recurrence-rule fixture from only the fields a test cares
 * about. Cast-only (no defaults injected) so the expansion logic sees exactly
 * the same partial rule the tests previously passed via `as any`.
 */
function rule(partial: Partial<CalendarRecurrenceRule>): CalendarRecurrenceRule {
  return partial as CalendarRecurrenceRule;
}

/** Helper: create a minimal CalendarEvent for testing recurrence */
function makeEvent(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'evt1',
    uid: 'uid1',
    calendarIds: { cal1: true },
    start: '2025-01-06T09:00:00', // Monday
    duration: 'PT1H',
    title: 'Test Event',
    showWithoutTime: false,
    recurrenceRules: null,
    recurrenceOverrides: null,
    excludedRecurrenceRules: null,
    ...overrides,
  } as CalendarEvent;
}

function expand(event: CalendarEvent, rangeStart: string, rangeEnd: string) {
  return expandRecurringEvents([event], rangeStart, rangeEnd);
}

function starts(events: CalendarEvent[]) {
  return events.map(e => e.start);
}

describe('expandRecurringEvents', () => {
  it('passes through non-recurring events unchanged', () => {
    const event = makeEvent();
    const result = expand(event, '2025-01-01T00:00:00', '2025-02-01T00:00:00');
    expect(result).toHaveLength(1);
    expect(result[0].id).toBe('evt1');
  });

  // -----------------------------------------------------------------------
  // Daily
  // -----------------------------------------------------------------------
  describe('daily frequency', () => {
    it('expands daily events within range', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-06T09:00:00',
        '2025-01-07T09:00:00',
        '2025-01-08T09:00:00',
      ]);
    });

    it('respects interval', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily', interval: 2 })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-12T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-06T09:00:00',
        '2025-01-08T09:00:00',
        '2025-01-10T09:00:00',
      ]);
    });

    it('respects count', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily', count: 3 })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-12-31T00:00:00');
      expect(result).toHaveLength(3);
    });

    it('respects until', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily', until: '2025-01-08T09:00:00' })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-12-31T00:00:00');
      expect(result).toHaveLength(3);
    });
  });

  // -----------------------------------------------------------------------
  // Weekly
  // -----------------------------------------------------------------------
  describe('weekly frequency', () => {
    it('expands weekly with implicit byDay (same weekday as start)', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      });
      // Jan 6 is Monday, so every Monday
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-28T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-06T09:00:00',
        '2025-01-13T09:00:00',
        '2025-01-20T09:00:00',
        '2025-01-27T09:00:00',
      ]);
    });

    it('expands weekly with explicit byDay (MWF)', () => {
      const event = makeEvent({
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'weekly',
          byDay: [{ day: 'mo' }, { day: 'we' }, { day: 'fr' }],
        })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-13T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-06T09:00:00',
        '2025-01-08T09:00:00',
        '2025-01-10T09:00:00',
      ]);
    });

    it('expands weekly with interval=2', () => {
      const event = makeEvent({
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'weekly',
          interval: 2,
          byDay: [{ day: 'mo' }],
        })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-02-03T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-06T09:00:00',
        '2025-01-20T09:00:00',
      ]);
    });

    // Weeks begin on firstDayOfWeek (default Monday), not on the start's weekday.
    const everyOtherMoWe = rule({
      '@type': 'RecurrenceRule',
      frequency: 'weekly',
      interval: 2,
      byDay: [{ day: 'mo' }, { day: 'we' }],
    });

    it('puts a byDay before the start weekday in the same week (interval=2)', () => {
      // Jan 8 is Wednesday; Jan 6 (its Monday) precedes the start; week of Jan 13 is skipped
      const event = makeEvent({ start: '2025-01-08T09:00:00', recurrenceRules: [everyOtherMoWe] });
      const result = expand(event, '2025-01-01T00:00:00', '2025-02-01T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-08T09:00:00',
        '2025-01-20T09:00:00',
        '2025-01-22T09:00:00',
      ]);
    });

    it.each([
      ['mo', ['1997-08-05T09:00:00', '1997-08-10T09:00:00', '1997-08-19T09:00:00', '1997-08-24T09:00:00']],
      ['su', ['1997-08-05T09:00:00', '1997-08-17T09:00:00', '1997-08-19T09:00:00', '1997-08-31T09:00:00']],
    ])('honours firstDayOfWeek=%s (RFC 5545 WKST example)', (firstDayOfWeek, expected) => {
      const event = makeEvent({
        start: '1997-08-05T09:00:00',
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'weekly',
          interval: 2,
          count: 4,
          byDay: [{ day: 'tu' }, { day: 'su' }],
          firstDayOfWeek: firstDayOfWeek as CalendarRecurrenceRule['firstDayOfWeek'],
        })],
      });
      const result = expand(event, '1997-08-01T00:00:00', '1997-10-01T00:00:00');
      expect(starts(result)).toEqual(expected);
    });

    it('finds a byDay earlier in the week when the range ends before the start weekday', () => {
      // Range is Monday Jan 20 only; the period's Wednesday lies past rangeEnd
      const event = makeEvent({ start: '2025-01-08T09:00:00', recurrenceRules: [everyOtherMoWe] });
      const result = expand(event, '2025-01-20T00:00:00', '2025-01-21T00:00:00');
      expect(starts(result)).toEqual(['2025-01-20T09:00:00']);
      expect(seriesOccursAt('2025-01-08T09:00:00', [everyOtherMoWe], '2025-01-20T09:00:00')).toBe(true);
      expect(seriesOccursAt('2025-01-08T09:00:00', [everyOtherMoWe], '2025-01-13T09:00:00')).toBe(false);
    });

    it('keeps a byDay earlier in the week than the start up to until', () => {
      // Next anchor (Wed Jan 15 09:00) is past until, but its Monday Jan 13 is not
      const event = makeEvent({
        start: '2025-01-08T09:00:00',
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'weekly',
          byDay: [{ day: 'mo' }, { day: 'we' }],
          until: '2025-01-15T08:59:59',
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-02-01T00:00:00');
      expect(starts(result)).toEqual(['2025-01-08T09:00:00', '2025-01-13T09:00:00']);
    });
  });

  // -----------------------------------------------------------------------
  // Monthly
  // -----------------------------------------------------------------------
  describe('monthly frequency', () => {
    it('expands monthly with implicit byMonthDay', () => {
      const event = makeEvent({
        start: '2025-01-15T10:00:00',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'monthly' })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-04-01T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-15T10:00:00',
        '2025-02-15T10:00:00',
        '2025-03-15T10:00:00',
      ]);
    });

    it('expands monthly with byMonthDay', () => {
      const event = makeEvent({
        start: '2025-01-01T08:00:00',
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'monthly',
          byMonthDay: [1, 15],
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-02-28T00:00:00');
      expect(starts(result)).toEqual([
        '2025-01-01T08:00:00',
        '2025-01-15T08:00:00',
        '2025-02-01T08:00:00',
        '2025-02-15T08:00:00',
      ]);
    });

    it('expands monthly with negative byMonthDay (-1 = last day)', () => {
      const event = makeEvent({
        start: '2025-01-31T08:00:00',
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'monthly',
          byMonthDay: [-1],
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-04-01T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      expect(days).toEqual(['2025-01-31', '2025-02-28', '2025-03-31']);
    });

    it('expands monthly with byDay + nthOfPeriod (2nd Tuesday)', () => {
      const event = makeEvent({
        start: '2025-01-14T09:00:00', // 2nd Tuesday
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'monthly',
          byDay: [{ day: 'tu', nthOfPeriod: 2 }],
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-04-01T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      expect(days).toEqual(['2025-01-14', '2025-02-11', '2025-03-11']);
    });

    it('expands monthly with byDay nthOfPeriod=-1 (last Friday)', () => {
      const event = makeEvent({
        start: '2025-01-31T09:00:00', // last Friday of Jan
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'monthly',
          byDay: [{ day: 'fr', nthOfPeriod: -1 }],
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-04-01T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      expect(days).toEqual(['2025-01-31', '2025-02-28', '2025-03-28']);
    });
  });

  // -----------------------------------------------------------------------
  // Yearly
  // -----------------------------------------------------------------------
  describe('yearly frequency', () => {
    it('expands yearly on the same date', () => {
      const event = makeEvent({
        start: '2023-03-15T12:00:00',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'yearly' })],
      });
      const result = expand(event, '2023-01-01T00:00:00', '2026-01-01T00:00:00');
      expect(starts(result)).toEqual([
        '2023-03-15T12:00:00',
        '2024-03-15T12:00:00',
        '2025-03-15T12:00:00',
      ]);
    });

    it('expands yearly with byMonth and byDay (last Friday of November = Thanksgiving-ish)', () => {
      const event = makeEvent({
        start: '2025-11-28T09:00:00', // last Friday of Nov 2025
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'yearly',
          byMonth: ['11'],
          byDay: [{ day: 'fr', nthOfPeriod: -1 }],
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2028-01-01T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      // Last Friday of November: 2025-11-28, 2026-11-27, 2027-11-26
      expect(days).toEqual(['2025-11-28', '2026-11-27', '2027-11-26']);
    });

    it('expands yearly with byMonth + byMonthDay', () => {
      const event = makeEvent({
        start: '2025-07-04T00:00:00',
        showWithoutTime: true,
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'yearly',
          byMonth: ['7'],
          byMonthDay: [4],
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2028-01-01T00:00:00');
      expect(result).toHaveLength(3);
    });
  });

  // -----------------------------------------------------------------------
  // bySetPosition
  // -----------------------------------------------------------------------
  describe('bySetPosition', () => {
    it('selects first and last from monthly byDay expansion', () => {
      const event = makeEvent({
        start: '2025-01-06T10:00:00',
        recurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'monthly',
          byDay: [{ day: 'mo' }, { day: 'tu' }, { day: 'we' }, { day: 'th' }, { day: 'fr' }],
          bySetPosition: [1, -1], // first and last weekday of month
        })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-03-01T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      // Jan: first weekday = Jan 1 (Wed), last weekday = Jan 31 (Fri)
      // Feb: first weekday = Feb 3 (Mon), last weekday = Feb 28 (Fri)
      // But event starts Jan 6, so Jan 1 is before start → filtered out
      expect(days).toContain('2025-01-31');
      expect(days).toContain('2025-02-03');
      expect(days).toContain('2025-02-28');
    });
  });

  // -----------------------------------------------------------------------
  // Recurrence overrides
  // -----------------------------------------------------------------------
  describe('recurrenceOverrides', () => {
    it('applies overrides to matching occurrences', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
        recurrenceOverrides: {
          '2025-01-07T09:00:00': { title: 'Modified' },
        },
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      const modified = result.find(e => e.recurrenceId === '2025-01-07T09:00:00');
      expect(modified?.title).toBe('Modified');
    });

    it("completes an override's participants from the series by address", () => {
      // Stalwart records an attendee's reply to one occurrence as an override
      // naming the organizer under a new id and without a status.
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
        participants: {
          org: { '@type': 'Participant', calendarAddress: 'mailto:a@example.org', participationStatus: 'accepted' },
          att: { '@type': 'Participant', calendarAddress: 'mailto:b@example.org', participationStatus: 'needs-action' },
        } as unknown as CalendarEvent['participants'],
        recurrenceOverrides: {
          '2025-01-07T09:00:00': {
            participants: {
              att: { '@type': 'Participant', calendarAddress: 'mailto:b@example.org', participationStatus: 'declined' },
              x1: { '@type': 'Participant', calendarAddress: 'mailto:a@example.org' },
            } as unknown as CalendarEvent['participants'],
          },
        },
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      const answered = result.find(e => e.recurrenceId === '2025-01-07T09:00:00')!;
      expect(answered.participants).toEqual({
        org: { '@type': 'Participant', calendarAddress: 'mailto:a@example.org', participationStatus: 'accepted' },
        att: { '@type': 'Participant', calendarAddress: 'mailto:b@example.org', participationStatus: 'declined' },
      });
    });

    it('excludes occurrences marked as excluded', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
        recurrenceOverrides: {
          '2025-01-07T09:00:00': { excluded: true } as Partial<CalendarEvent> & { excluded?: boolean },
        },
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      expect(result).toHaveLength(2);
      expect(starts(result)).toEqual(['2025-01-06T09:00:00', '2025-01-08T09:00:00']);
    });

    it('adds RDATE-style overrides not generated by rules', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
        recurrenceOverrides: {
          '2025-01-08T09:00:00': { title: 'Extra Wednesday' }, // Not a Monday
        },
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-14T00:00:00');
      expect(result.some(e => e.recurrenceId === '2025-01-08T09:00:00')).toBe(true);
    });

    // A daily 09:00-10:00 in Berlin (UTC+1 in January).
    const berlinDaily = (recurrenceOverrides: CalendarEvent['recurrenceOverrides']) => makeEvent({
      timeZone: 'Europe/Berlin',
      utcStart: '2025-01-06T08:00:00Z',
      utcEnd: '2025-01-06T09:00:00Z',
      recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      recurrenceOverrides,
    });

    it('places a moved occurrence at its own start, in its time zone', () => {
      const result = expand(berlinDaily({ '2025-01-07T09:00:00': { start: '2025-01-07T14:30:00' } }), '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      const moved = result.find(e => e.recurrenceId === '2025-01-07T09:00:00')!;
      expect(moved.start).toBe('2025-01-07T14:30:00');
      expect(moved.utcStart).toBe('2025-01-07T13:30:00.000Z');
      expect(moved.utcEnd).toBe('2025-01-07T14:30:00.000Z');
    });

    it('gives a resized occurrence its own length', () => {
      const result = expand(berlinDaily({ '2025-01-07T09:00:00': { duration: 'PT2H30M' } }), '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      const resized = result.find(e => e.recurrenceId === '2025-01-07T09:00:00')!;
      expect(resized.utcStart).toBe('2025-01-07T08:00:00.000Z');
      expect(resized.utcEnd).toBe('2025-01-07T10:30:00.000Z');
    });

    it('shows an occurrence moved into the range from outside it', () => {
      const event = berlinDaily({ '2025-01-12T09:00:00': { start: '2025-01-08T15:00:00' } });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      expect(result.map(e => e.recurrenceId)).toEqual([
        '2025-01-06T09:00:00', '2025-01-07T09:00:00', '2025-01-08T09:00:00', '2025-01-12T09:00:00',
      ]);
      expect(result[3]).toMatchObject({ start: '2025-01-08T15:00:00', utcStart: '2025-01-08T14:00:00.000Z' });
    });

    it('leaves out an occurrence moved out of the range', () => {
      const event = berlinDaily({ '2025-01-07T09:00:00': { start: '2025-01-20T09:00:00' } });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      expect(result.map(e => e.recurrenceId)).toEqual(['2025-01-06T09:00:00', '2025-01-08T09:00:00']);
    });

    it('applies an override returned as a PatchObject on Stalwart 1.0', () => {
      const event = makeEvent({
        description: 'Agenda',
        locations: { l1: { '@type': 'Location', name: 'Room A' } } as unknown as CalendarEvent['locations'],
        participants: {
          org: { '@type': 'Participant', calendarAddress: 'mailto:a@example.org', participationStatus: 'accepted' },
          att: { '@type': 'Participant', calendarAddress: 'mailto:b@example.org', participationStatus: 'needs-action' },
        } as unknown as CalendarEvent['participants'],
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
        recurrenceOverrides: {
          '2025-01-07T09:00:00': {
            'participants/att/participationStatus': 'declined',
            'locations/l1/name': 'Room B',
            description: null,
          } as unknown as Partial<CalendarEvent>,
        },
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-09T00:00:00');
      const answered = result.find(e => e.recurrenceId === '2025-01-07T09:00:00')!;
      expect(answered.participants?.att.participationStatus).toBe('declined');
      expect(answered.participants?.org.participationStatus).toBe('accepted');
      expect(answered.locations?.l1.name).toBe('Room B');
      expect(answered).not.toHaveProperty('description');
      // No pointer keys left on the occurrence as junk properties.
      expect(Object.keys(answered).filter(k => k.includes('/'))).toEqual([]);
      // The other occurrences keep the series' values.
      expect(result[0].participants?.att.participationStatus).toBe('needs-action');
      expect(result[0].locations?.l1.name).toBe('Room A');
    });
  });

  // -----------------------------------------------------------------------
  // A master's utcStart/utcEnd that are not its own
  // -----------------------------------------------------------------------
  // 0.16.23 answered utcStart = utcEnd = "32548-12-04T15:30:07Z" for the
  // master of a counted series once every occurrence was overridden or
  // excluded, and shifted them to the next plain occurrence once the first
  // one was. 1.0 answers the master's own times. The expansion used to take
  // the occurrences' length from those instants, copy them onto occurrences
  // it could not time otherwise, and drop a moved occurrence whose copied
  // end did not parse.
  describe("a master's instants that are not its own", () => {
    const BOGUS = '32548-12-04T15:30:07Z';
    // Read back from the test servers: a daily series of five in Berlin
    // (UTC+2 in October), every occurrence overridden or excluded.
    const countedSeries = (instants: Pick<CalendarEvent, 'utcStart' | 'utcEnd'>) => makeEvent({
      start: '2026-10-05T10:00:00',
      timeZone: 'Europe/Berlin',
      duration: 'PT1H',
      ...instants,
      recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily', count: 5 })],
      recurrenceOverrides: {
        '2026-10-05T10:00:00': { title: 'Device renamed' },
        '2026-10-06T10:00:00': { title: 'Renamed occurrence' },
        '2026-10-07T10:00:00': { excluded: true } as Partial<CalendarEvent> & { excluded?: boolean },
        '2026-10-08T10:00:00': { start: '2026-10-08T14:00:00', title: 'Moved standup' },
        '2026-10-09T10:00:00': { title: 'With organizer' },
      },
    });

    it.each<[string, Pick<CalendarEvent, 'utcStart' | 'utcEnd'>]>([
      ['0.16.23', { utcStart: BOGUS, utcEnd: BOGUS }],
      ['1.0', { utcStart: '2026-10-05T08:00:00Z', utcEnd: '2026-10-05T09:00:00Z' }],
    ])('times every occurrence from its own start and the duration on Stalwart %s', (_version, instants) => {
      const result = expand(countedSeries(instants), '2026-10-01T00:00:00', '2026-10-31T00:00:00');

      expect(result.map(e => [e.recurrenceId, e.title, e.utcStart, e.utcEnd])).toEqual([
        ['2026-10-05T10:00:00', 'Device renamed', '2026-10-05T08:00:00.000Z', '2026-10-05T09:00:00.000Z'],
        ['2026-10-06T10:00:00', 'Renamed occurrence', '2026-10-06T08:00:00.000Z', '2026-10-06T09:00:00.000Z'],
        // Moved to 14:00; it was dropped while its end was the master's.
        ['2026-10-08T10:00:00', 'Moved standup', '2026-10-08T12:00:00.000Z', '2026-10-08T13:00:00.000Z'],
        ['2026-10-09T10:00:00', 'With organizer', '2026-10-09T08:00:00.000Z', '2026-10-09T09:00:00.000Z'],
      ]);
    });

    it("gives no occurrence the master's instants when it cannot time one (0.16.23)", () => {
      // No time zone: occurrences are timed from the master's offset, which
      // these instants do not give.
      const floating = { ...countedSeries({ utcStart: BOGUS, utcEnd: BOGUS }), timeZone: null };

      const result = expand(floating, '2026-10-01T00:00:00', '2026-10-31T00:00:00');

      expect(result.map(e => e.recurrenceId)).toEqual([
        '2026-10-05T10:00:00', '2026-10-06T10:00:00', '2026-10-08T10:00:00', '2026-10-09T10:00:00',
      ]);
      for (const occurrence of result) {
        expect(occurrence).not.toHaveProperty('utcStart');
        expect(occurrence).not.toHaveProperty('utcEnd');
      }
    });

    it.each<[string, string]>([
      ['shifted a day to the next plain occurrence (0.16.23)', '2026-10-06T08:00:00Z'],
      ['that parse but are far off', '2999-01-01T08:00:00Z'],
    ])('takes no offset from instants %s', (_label, utcStart) => {
      const floating = makeEvent({
        start: '2026-10-05T10:00:00',
        timeZone: null,
        utcStart,
        utcEnd: utcStart.replace('T08', 'T09'),
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily', count: 3 })],
      });

      const result = expand(floating, '2026-10-01T00:00:00', '2026-10-31T00:00:00');

      expect(result.map(e => [e.start, e.utcStart, e.utcEnd])).toEqual([
        ['2026-10-05T10:00:00', undefined, undefined],
        ['2026-10-06T10:00:00', undefined, undefined],
        ['2026-10-07T10:00:00', undefined, undefined],
      ]);
    });

    it("keeps the master's instants off the other occurrences of an all-day series", () => {
      const event = makeEvent({
        start: '2025-01-06T00:00:00',
        showWithoutTime: true,
        duration: 'P1D',
        utcStart: '2025-01-05T23:00:00Z',
        utcEnd: '2025-01-06T23:00:00Z',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      });

      const result = expand(event, '2025-01-06T00:00:00', '2025-01-21T00:00:00');

      expect(result.map(e => [e.start, e.utcStart])).toEqual([
        ['2025-01-06T00:00:00', undefined],
        ['2025-01-13T00:00:00', undefined],
        ['2025-01-20T00:00:00', undefined],
      ]);
      // An alert goes off before its own day, not before the series' first.
      expect(computeFireTime(result[1], { '@type': 'OffsetTrigger', offset: '-PT15M', relativeTo: 'start' }))
        .toBe(parseISO('2025-01-13T00:00:00').getTime() - 15 * 60_000);
    });
  });

  // -----------------------------------------------------------------------
  // excludedRecurrenceRules (EXRULE)
  // -----------------------------------------------------------------------
  describe('excludedRecurrenceRules', () => {
    it('removes occurrences generated by excluded rules', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
        excludedRecurrenceRules: [rule({
          '@type': 'RecurrenceRule',
          frequency: 'weekly',
          byDay: [{ day: 'tu' }],
        })],
      });
      // Jan 6-12 2025: Mon-Sun, Tuesday Jan 7 excluded
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-13T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      expect(days).not.toContain('2025-01-07');
      expect(days).toContain('2025-01-06');
      expect(days).toContain('2025-01-08');
      expect(result).toHaveLength(6);
    });
  });

  // -----------------------------------------------------------------------
  // Long-running series
  // -----------------------------------------------------------------------
  describe('long-running series', () => {
    it('expands a daily series started years before the visible range', () => {
      const event = makeEvent({
        start: '2022-01-03T09:00:00',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      });
      const result = expand(event, '2025-06-02T00:00:00', '2025-06-05T00:00:00');
      expect(starts(result)).toEqual([
        '2025-06-02T09:00:00',
        '2025-06-03T09:00:00',
        '2025-06-04T09:00:00',
      ]);
    });

    it('expands a weekly series started years before the visible range', () => {
      const event = makeEvent({
        start: '2020-01-06T09:00:00', // Monday
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      });
      const result = expand(event, '2025-06-01T00:00:00', '2025-06-30T00:00:00');
      const days = result.map(e => e.start.substring(0, 10));
      expect(days).toEqual(['2025-06-02', '2025-06-09', '2025-06-16', '2025-06-23']);
    });

    it('still respects count for old series (no fast-forward shortcut)', () => {
      const event = makeEvent({
        start: '2025-01-06T09:00:00',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily', count: 5 })],
      });
      // Range far after the 5 occurrences ran out
      const result = expand(event, '2025-06-01T00:00:00', '2025-06-30T00:00:00');
      expect(result).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // Event-timezone DST handling
  // -----------------------------------------------------------------------
  describe('event timezone DST handling', () => {
    it('keeps wall time across a DST transition in the event timezone', () => {
      // America/New_York: EST (UTC-5) until 2025-03-09, EDT (UTC-4) after
      const event = makeEvent({
        start: '2025-03-03T10:00:00',
        timeZone: 'America/New_York',
        utcStart: '2025-03-03T15:00:00Z',
        utcEnd: '2025-03-03T16:00:00Z',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      } as Partial<CalendarEvent>);
      const result = expand(event, '2025-03-03T00:00:00', '2025-03-17T00:00:00');
      const utcStarts = result.map(e => e.utcStart);
      expect(utcStarts[0]).toBe('2025-03-03T15:00:00.000Z'); // EST: 10:00 -5
      expect(utcStarts[1]).toBe('2025-03-10T14:00:00.000Z'); // EDT: 10:00 -4
      const utcEnds = result.map(e => e.utcEnd);
      expect(utcEnds[1]).toBe('2025-03-10T15:00:00.000Z');
    });
  });

  // -----------------------------------------------------------------------
  // Edge cases
  // -----------------------------------------------------------------------
  describe('edge cases', () => {
    it('handles invalid start date gracefully', () => {
      const event = makeEvent({
        start: 'invalid',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      });
      const result = expand(event, '2025-01-01T00:00:00', '2025-02-01T00:00:00');
      expect(result).toHaveLength(0);
    });

    it('generates synthetic IDs for occurrences', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-08T00:00:00');
      expect(result[0].id).toBe('evt1:2025-01-06T09:00:00');
      expect(result[1].id).toBe('evt1:2025-01-07T09:00:00');
    });

    it('preserves originalId pointing to master', () => {
      const event = makeEvent({
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-08T00:00:00');
      expect(result[0].originalId).toBe('evt1');
    });

    it('skips server-returned override events that belong to a recurring master', () => {
      // Server returns the master event plus override instances with recurrenceId set
      const master = makeEvent({
        id: 'master1',
        uid: 'shared-uid',
        start: '2025-01-06T09:00:00',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      });
      const override1 = makeEvent({
        id: 'override1',
        uid: 'shared-uid',
        start: '2025-01-13T09:00:00',
        recurrenceId: '2025-01-13T09:00:00',
        recurrenceRules: null,
      });
      const override2 = makeEvent({
        id: 'override2',
        uid: 'shared-uid',
        start: '2025-01-20T09:00:00',
        recurrenceId: '2025-01-20T09:00:00',
        recurrenceRules: null,
      });

      const result = expandRecurringEvents(
        [master, override1, override2],
        '2025-01-06T00:00:00',
        '2025-01-27T00:00:00',
      );

      // Should have 3 weekly occurrences from master expansion only (Jan 6, 13, 20)
      // Override events should be skipped since they share the master's UID
      expect(result).toHaveLength(3);
      expect(starts(result)).toEqual([
        '2025-01-06T09:00:00',
        '2025-01-13T09:00:00',
        '2025-01-20T09:00:00',
      ]);
    });

    it('keeps override events whose UID has no matching master', () => {
      // Standalone override event with no master in the batch
      const orphanOverride = makeEvent({
        id: 'orphan1',
        uid: 'orphan-uid',
        start: '2025-01-13T09:00:00',
        recurrenceId: '2025-01-13T09:00:00',
        recurrenceRules: null,
      });

      const result = expandRecurringEvents(
        [orphanOverride],
        '2025-01-06T00:00:00',
        '2025-01-27T00:00:00',
      );

      expect(result).toHaveLength(1);
      expect(result[0].id).toBe('orphan1');
    });
  });

  // -----------------------------------------------------------------------
  // utcStart computation for occurrences
  // -----------------------------------------------------------------------
  describe('utcStart per occurrence', () => {
    it('computes distinct utcStart for each weekly occurrence', () => {
      const event = makeEvent({
        start: '2026-09-01T12:00:00',
        utcStart: '2026-09-01T10:00:00Z',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      });
      const result = expand(event, '2026-09-01T00:00:00', '2026-10-01T00:00:00');
      const utcStarts = result.map(e => e.utcStart);
      // Each occurrence should have a unique utcStart
      expect(new Set(utcStarts).size).toBe(result.length);
      // First occurrence keeps master's UTC offset relationship
      expect(utcStarts[0]).toContain('2026-09-01');
      expect(utcStarts[1]).toContain('2026-09-08');
      expect(utcStarts[2]).toContain('2026-09-15');
    });

    it('computes distinct utcEnd for each weekly occurrence', () => {
      const event = makeEvent({
        start: '2026-09-01T12:00:00',
        duration: 'PT1H',
        utcStart: '2026-09-01T10:00:00Z',
        utcEnd: '2026-09-01T11:00:00Z',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
      });
      const result = expand(event, '2026-09-01T00:00:00', '2026-10-01T00:00:00');
      const utcEnds = result.map(e => e.utcEnd);
      // Each occurrence should have a unique utcEnd
      expect(new Set(utcEnds).size).toBe(result.length);
      expect(utcEnds[0]).toContain('2026-09-01');
      expect(utcEnds[1]).toContain('2026-09-08');
      expect(utcEnds[2]).toContain('2026-09-15');
    });

    it('does not set utcStart when master has none', () => {
      const event = makeEvent({
        start: '2025-01-06T09:00:00',
        recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'daily' })],
      });
      const result = expand(event, '2025-01-06T00:00:00', '2025-01-08T00:00:00');
      expect(result[0].utcStart).toBeUndefined();
    });
  });
});

// What the scope code asks when a series is split or changed: how much of
// a COUNT the occurrences before a date use up, and whether a series still
// has an occurrence at a recurrence id.
describe('a start its own rule does not give', () => {
  // Monday, repeating every Tuesday, 3 times.
  const event = makeEvent({
    recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly', byDay: [{ day: 'tu' }], count: 3 })],
  });

  it('is shown in a range that holds nothing else, and counts as the first occurrence', () => {
    expect(starts(expand(event, '2025-01-06T00:00:00', '2025-01-07T00:00:00'))).toEqual(['2025-01-06T09:00:00']);
    expect(starts(expand(event, '2025-01-14T00:00:00', '2025-02-01T00:00:00'))).toEqual(['2025-01-14T09:00:00']);
    expect(starts(expand(event, '2025-01-01T00:00:00', '2025-02-01T00:00:00'))).toEqual([
      '2025-01-06T09:00:00', '2025-01-07T09:00:00', '2025-01-14T09:00:00',
    ]);
  });
});

describe('yearly on a weekday without a month', () => {
  const originalTZ = process.env.TZ;
  beforeEach(() => { process.env.TZ = 'Europe/Berlin'; });
  afterEach(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  // All-day: midnight in summer time is the 23rd hour of the day before in winter time.
  const yearly = (byDay: CalendarRecurrenceRule['byDay']) => makeEvent({
    start: '2025-01-06T00:00:00',
    showWithoutTime: true,
    recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'yearly', byDay })],
  });

  it('gives that weekday in every month', () => {
    expect(expand(yearly([{ day: 'mo' }]), '2026-01-01T00:00:00', '2027-01-01T00:00:00')).toHaveLength(52);
  });

  it('counts a numbered weekday within the year', () => {
    const out = expand(yearly([{ day: 'mo', nthOfPeriod: 20 }, { day: 'fr', nthOfPeriod: -1 }]), '2026-01-01T00:00:00', '2027-01-01T00:00:00');
    expect(starts(out)).toEqual(['2026-05-18T00:00:00', '2026-12-25T00:00:00']);
  });
});

describe('occurrencesBefore', () => {
  it('counts the occurrences before a date, the start included', () => {
    expect(occurrencesBefore('2026-12-07T10:00:00', rule({ frequency: 'weekly', count: 6 }), '2026-12-21T10:00:00')).toBe(2);
    expect(occurrencesBefore('2026-12-07T10:00:00', rule({ frequency: 'weekly', count: 6 }), '2026-12-07T10:00:00')).toBe(0);
  });

  it('stops where the rule ends', () => {
    expect(occurrencesBefore('2026-12-07T10:00:00', rule({ frequency: 'weekly', count: 2 }), '2027-03-01T10:00:00')).toBe(2);
    expect(occurrencesBefore('2026-12-07T10:00:00', rule({ frequency: 'daily', until: '2026-12-09T23:59:59' }), '2027-03-01T10:00:00')).toBe(3);
  });

  it('counts past the cap on occurrences the expansion shows', () => {
    expect(occurrencesBefore('2026-01-01T08:00:00', rule({ frequency: 'daily', count: 900 }), '2027-12-31T08:00:00')).toBe(729);
  });
});

describe('seriesOccursAt', () => {
  const weekly = [rule({ frequency: 'weekly', count: 5 })];

  it('is true for the start and each occurrence the rule gives', () => {
    expect(seriesOccursAt('2026-12-09T10:00:00', weekly, '2026-12-09T10:00:00')).toBe(true);
    expect(seriesOccursAt('2026-12-09T10:00:00', weekly, '2027-01-06T10:00:00')).toBe(true);
  });

  it('is false for another time, another day, or after the count', () => {
    expect(seriesOccursAt('2026-12-09T10:00:00', weekly, '2026-12-16T11:00:00')).toBe(false);
    expect(seriesOccursAt('2026-12-09T10:00:00', weekly, '2026-12-17T10:00:00')).toBe(false);
    expect(seriesOccursAt('2026-12-09T10:00:00', weekly, '2027-01-13T10:00:00')).toBe(false);
    expect(seriesOccursAt('2026-12-09T10:00:00', null, '2026-12-16T10:00:00')).toBe(false);
  });

  it('knows all-day occurrences by their day', () => {
    expect(seriesOccursAt('2026-12-09T00:00:00', [rule({ frequency: 'weekly' })], '2026-12-23T00:00:00')).toBe(true);
  });
});

describe('nominal days on recurring events', () => {
  const event = makeEvent({
    start: '2026-03-21T12:00:00',
    duration: 'P1D',
    timeZone: 'Europe/Berlin',
    utcStart: '2026-03-21T11:00:00Z',
    utcEnd: '2026-03-22T11:00:00Z',
    recurrenceRules: [rule({ '@type': 'RecurrenceRule', frequency: 'weekly' })],
  });

  it('ends a day-long occurrence at the same local hour across the spring transition', () => {
    const [occurrence] = expand(event, '2026-03-28T00:00:00', '2026-03-29T00:00:00');
    expect(occurrence.utcEnd).toBe('2026-03-29T10:00:00.000Z');
  });

  it('computes end alarms in the event zone when utcEnd is absent', () => {
    const start = makeEvent({ start: '2026-03-28T12:00:00', utcStart: '2026-03-28T11:00:00Z', duration: event.duration, timeZone: event.timeZone });
    expect(computeFireTime(start, { '@type': 'OffsetTrigger', relativeTo: 'end', offset: 'PT0S' }))
      .toBe(Date.parse('2026-03-29T10:00:00Z'));
  });
});

// Daily expansion advanced a Date across the browser's DST gap and kept the
// shifted time (02:30 became 03:30, midnight became 01:00); the implicit
// byHour then rejected every later day, so the series ended at the gap.
describe('daily recurrence across a DST gap', () => {
  function daily(start: string, allDay: boolean, timeZone?: string): CalendarEvent {
    return {
      id: 'E1', uid: 'u1', title: 'Daily', calendarIds: { c: true },
      start, duration: allDay ? 'P1D' : 'PT30M', showWithoutTime: allDay,
      ...(timeZone ? { timeZone } : {}),
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'daily' }],
    } as unknown as CalendarEvent;
  }

  let originalTZ: string | undefined;
  beforeEach(() => {
    originalTZ = process.env.TZ;
  });
  afterEach(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  it('keeps a 02:30 series going past the spring-forward night (Berlin)', () => {
    process.env.TZ = 'Europe/Berlin';
    const out = expandRecurringEvents([daily('2026-03-01T02:30:00', false, 'Europe/Berlin')], '2026-03-01T00:00:00', '2026-04-01T00:00:00');
    expect(out).toHaveLength(31);
    expect(out.at(-1)!.start.slice(0, 16)).toBe('2026-03-31T02:30');
  });

  it('keeps the week whose day skips the time of a weekly or monthly series', () => {
    process.env.TZ = 'Europe/Berlin';
    for (const frequency of ['weekly', 'monthly'] as const) {
      const series = makeEvent({ start: '2026-03-01T02:30:00', timeZone: 'Europe/Berlin', recurrenceRules: [rule({ frequency, byDay: [{ day: 'su' }] })] });
      expect(starts(expand(series, '2026-03-20T00:00:00', '2026-04-06T00:00:00')))
        .toEqual(['2026-03-22T02:30:00', '2026-03-29T02:30:00', '2026-04-05T02:30:00']);
    }
  });

  // The browser is in Berlin, where 02:30 on 29 March does not exist; in Phoenix it does.
  describe('for a series in a zone without that gap', () => {
    const series = (overrides: CalendarEvent['recurrenceOverrides'] = null, start = '2026-03-22T02:30:00') => {
      process.env.TZ = 'Europe/Berlin';
      const event = makeEvent({ start, timeZone: 'America/Phoenix', recurrenceRules: [rule({ frequency: 'weekly' })], recurrenceOverrides: overrides });
      return expand(event, '2026-03-20T00:00:00', '2026-04-08T00:00:00').map((e) => [e.recurrenceId, e.start, e.utcStart, e.title]);
    };

    it('gives the occurrence its own time and id', () => {
      expect(series()[1]).toEqual(['2026-03-29T02:30:00', '2026-03-29T02:30:00', '2026-03-29T09:30:00.000Z', 'Test Event']);
      expect(series(null, '2026-03-29T02:30:00').map(([id]) => id)).toEqual(['2026-03-29T02:30:00', '2026-04-05T02:30:00']);
    });

    it('leaves a deleted occurrence out and shows a changed one once', () => {
      expect(series({ '2026-03-29T02:30:00': { excluded: true } as never }).map(([id]) => id)).toEqual(['2026-03-22T02:30:00', '2026-04-05T02:30:00']);
      expect(series({ '2026-03-29T02:30:00': { title: 'New' } }).map(([, , , title]) => title)).toEqual(['Test Event', 'New', 'Test Event']);
    });

    it('still finds a change stored under the shifted time', () => {
      expect(series({ '2026-03-29T03:30:00': { title: 'New' } }).map(([id, , , title]) => [id, title]))
        .toEqual([['2026-03-22T02:30:00', 'Test Event'], ['2026-03-29T03:30:00', 'New'], ['2026-04-05T02:30:00', 'Test Event']]);
    });
  });

  it('keeps an all-day series going after a midnight gap (Santiago)', () => {
    process.env.TZ = 'America/Santiago';
    const out = expandRecurringEvents([daily('2026-08-20T00:00:00', true)], '2026-09-07T00:00:00', '2026-09-14T00:00:00');
    expect(out).toHaveLength(7);
    expect(out.map((o) => o.start.slice(11, 16))).toEqual(Array(7).fill('00:00'));
  });
});

describe('a long series with a count', () => {
  it('still has its occurrences after more than 2000 periods', () => {
    const daily = makeEvent({ start: '2018-01-01T09:00:00', recurrenceRules: [rule({ frequency: 'daily', count: 3000 })] });
    expect(starts(expand(daily, '2026-03-01T00:00:00', '2026-03-03T00:00:00')).map((start) => start.slice(0, 10)))
      .toEqual(['2026-03-01', '2026-03-02']);
    expect(expand(daily, '2026-03-20T00:00:00', '2026-03-22T00:00:00')).toEqual([]);
    expect(occurrencesBefore('2018-01-01T09:00:00', rule({ frequency: 'daily', count: 3000 }), '2025-01-01T09:00:00')).toBe(2557);
  });
});

describe('a rule that names several times of day', () => {
  const startsOf = (start: string, partial: Partial<CalendarRecurrenceRule>) =>
    starts(expand(makeEvent({ start, recurrenceRules: [rule(partial)] }), '2026-04-01T00:00:00', '2026-05-01T00:00:00'));

  it('gives each of them on every day, up to the count', () => {
    expect(startsOf('2026-04-06T09:00:00', { frequency: 'daily', byHour: [17, 9], count: 5 })).toEqual([
      '2026-04-06T09:00:00', '2026-04-06T17:00:00', '2026-04-07T09:00:00', '2026-04-07T17:00:00', '2026-04-08T09:00:00',
    ]);
    expect(startsOf('2026-04-06T09:15:00', { frequency: 'weekly', byHour: [9, 10], byMinute: [15, 45], count: 5 })).toEqual([
      '2026-04-06T09:15:00', '2026-04-06T09:45:00', '2026-04-06T10:15:00', '2026-04-06T10:45:00', '2026-04-13T09:15:00',
    ]);
  });

  it('starts within the first day and ends within the last', () => {
    expect(startsOf('2026-04-06T17:00:00', { frequency: 'daily', byHour: [9, 17], until: '2026-04-07T12:00:00' }))
      .toEqual(['2026-04-06T17:00:00', '2026-04-07T09:00:00']);
  });

  it('picks bySetPosition out of all times of the period', () => {
    expect(startsOf('2026-04-06T17:00:00', { frequency: 'daily', byHour: [9, 17], bySetPosition: [-1], count: 2 }))
      .toEqual(['2026-04-06T17:00:00', '2026-04-07T17:00:00']);
  });

  it('gives the minutes of an hourly rule', () => {
    expect(startsOf('2026-04-06T09:30:00', { frequency: 'hourly', interval: 2, byMinute: [0, 30], count: 4 })).toEqual([
      '2026-04-06T09:30:00', '2026-04-06T11:00:00', '2026-04-06T11:30:00', '2026-04-06T13:00:00',
    ]);
  });
});

describe('the last month or year of a series', () => {
  it('keeps the dates up to the end that lie before the day of the start', () => {
    const series = (partial: Partial<CalendarRecurrenceRule>) => makeEvent({ start: '2026-01-20T09:00:00', recurrenceRules: [rule(partial)] });
    expect(starts(expand(series({ frequency: 'monthly', byMonthDay: [5, 20], until: '2026-03-10T00:00:00' }), '2026-02-01T00:00:00', '2026-05-01T00:00:00')))
      .toEqual(['2026-02-05T09:00:00', '2026-02-20T09:00:00', '2026-03-05T09:00:00']);
    expect(starts(expand(series({ frequency: 'yearly', byMonthDay: [5, 20], until: '2027-01-10T00:00:00' }), '2026-02-01T00:00:00', '2028-01-01T00:00:00')))
      .toEqual(['2027-01-05T09:00:00']);
  });
});

describe('rules with very many times', () => {
  const all = (length: number) => Array.from({ length }, (_, i) => i);
  const weekdays = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'].map((day) => ({ day }));
  const everySecond = { byHour: all(24), byMinute: all(60), bySecond: all(60) };

  // Took more than a minute when every time of a period was built first.
  it.each<[string, Partial<CalendarRecurrenceRule>]>([
    ['yearly', { frequency: 'yearly', byDay: weekdays, ...everySecond }],
    ['yearly with a count', { frequency: 'yearly', byDay: weekdays, count: 1_000_000_000, ...everySecond }],
    ['yearly by position', { frequency: 'yearly', byDay: weekdays, bySetPosition: [1, -1], ...everySecond }],
    ['daily', { frequency: 'daily', ...everySecond }],
    ['hourly', { frequency: 'hourly', byMinute: all(60), bySecond: all(60) }],
  ])('are expanded, counted and excluded without a freeze: %s', (_name, partial) => {
    const crafted = rule(partial);
    const started = performance.now();
    const event = makeEvent({ start: '2020-01-01T00:00:00', timeZone: 'Europe/Berlin', recurrenceRules: [crafted] });
    expect(expand(event, '2026-01-01T00:00:00', '2027-01-01T00:00:00').length).toBeLessThanOrEqual(10_000);
    expand({ ...event, recurrenceRules: [rule({ frequency: 'daily' })], excludedRecurrenceRules: [crafted] }, '2026-01-01T00:00:00', '2027-01-01T00:00:00');
    occurrencesBefore('2020-01-01T00:00:00', crafted, '2026-01-01T00:00:00');
    expect(performance.now() - started).toBeLessThan(10_000);
  });

  // Six weeks of a daily series; each of these took from seconds to more than a minute.
  const sixWeeks = (event: CalendarEvent) => expand(event, '2026-11-30T00:00:00', '2027-01-11T00:00:00').map((e) => e.start.slice(0, 10));
  const many = (length: number, partial: Partial<CalendarRecurrenceRule>) => all(length).map(() => rule(partial));
  const positions = [...all(366).map((i) => i + 1), ...all(366).map((i) => -i - 1)];
  const daily = (start: string, partial: Partial<CalendarEvent> = {}) => makeEvent({ start, recurrenceRules: [rule({ frequency: 'daily' })], ...partial });

  it.each<[string, () => CalendarEvent]>([
    ['200 every second, all day', () => daily('2026-11-30T00:00:00', { showWithoutTime: true, excludedRecurrenceRules: many(200, { frequency: 'secondly' }) })],
    ['20 every second with a count', () => daily('2026-11-30T09:00:00', { excludedRecurrenceRules: many(20, { frequency: 'secondly', count: 1_000_000_000 }) })],
    ['every second by position since 1920', () => daily('1920-01-01T00:00:00', { recurrenceRules: [rule({ frequency: 'daily', count: 1_000_000_000, bySetPosition: positions, ...everySecond })] })],
    ['1000 daily with a count since 1920', () => daily('1920-01-01T09:00:00', { excludedRecurrenceRules: many(1000, { frequency: 'daily', count: 1_000_000 }) })],
  ])('share one budget in an event: %s', (_name, make) => {
    const event = make();
    const started = performance.now();
    sixWeeks(event);
    // Each takes a fraction of a second.
    expect(performance.now() - started).toBeLessThan(4000);
  });

  it('show no date that an excluding rule not worked out could remove', () => {
    // The last rule takes out Mondays; those before it use up the budget.
    const costly = many(5, { frequency: 'secondly', count: 1_000_000_000, byMonth: ['1'] });
    const mondays = rule({ frequency: 'weekly', byDay: [{ day: 'mo' }] });
    expect(sixWeeks(daily('2026-11-30T09:00:00', { excludedRecurrenceRules: [mondays] }))).toHaveLength(36);
    expect(sixWeeks(daily('2026-11-30T09:00:00', { excludedRecurrenceRules: [...costly, mondays] }))).toEqual([]);
  });

  it('show the dates before the point where the budget ran out', () => {
    const minutes = rule({ frequency: 'minutely', count: 1_000_000_000, byMinute: [30] });
    const days = expand(daily('2026-01-01T09:00:00', { excludedRecurrenceRules: [minutes] }), '2026-01-01T00:00:00', '2027-01-01T00:00:00');
    expect(days.length).toBeGreaterThan(30);
    expect(days.length).toBeLessThan(365);
    expect(starts(days)).toEqual(days.map((_, i) => new Date(Date.UTC(2026, 0, 1 + i, 9)).toISOString().slice(0, 19)));
  });

  it('leave a counted daily series since 1920 complete, also beside many crafted ones', () => {
    const since = (start: string) => daily(start, { recurrenceRules: [rule({ frequency: 'daily', count: 1_000_000 })] });
    expect(sixWeeks(since('1920-01-01T09:00:00'))).toHaveLength(42);
    const crafted = all(60).map((i) => daily('2026-11-30T00:00:00', { id: `c${i}`, uid: `c${i}`, showWithoutTime: true, excludedRecurrenceRules: many(200, { frequency: 'secondly' }) }));
    const started = performance.now();
    const events = expandRecurringEvents([...crafted, { ...since('2021-01-01T09:00:00'), uid: 'ordinary' }], '2026-11-30T00:00:00', '2027-01-11T00:00:00');
    expect(performance.now() - started).toBeLessThan(10_000);
    expect(events.filter((e) => e.uid === 'ordinary')).toHaveLength(42);
  });

  it('are complete in every range the app and plugins ask for', () => {
    const halfHours = rule({ frequency: 'daily', byHour: all(11).map((i) => i + 8), byMinute: [0, 30] });
    const event = makeEvent({ start: '2025-01-01T08:00:00', recurrenceRules: [halfHours] });
    const year = expand(event, '2026-01-01T00:00:00', '2027-01-02T00:00:00');
    expect(year).toHaveLength(366 * 22);
    expect(year.at(-1)!.start).toBe('2027-01-01T18:30:00');
    expect(expand(makeEvent({ start: '2025-01-01T08:00:00', recurrenceRules: [rule({ frequency: 'hourly' })] }), '2026-01-01T00:00:00', '2027-01-02T00:00:00').at(-1)!.start)
      .toBe('2027-01-01T23:00:00');
  });

  it('leave the other series complete and share a limit among themselves', () => {
    const crowded = all(60).map((i) => makeEvent({ id: `crowded${i}`, uid: `u${i}`, recurrenceRules: [rule({ frequency: 'daily', byHour: all(24), byMinute: all(60) })] }));
    const daily = makeEvent({ id: 'daily', uid: 'daily', recurrenceRules: [rule({ frequency: 'daily' })] });
    const events = expandRecurringEvents([...crowded, daily], '2026-01-01T00:00:00', '2026-02-12T00:00:00');
    expect(events.filter((e) => e.uid === 'daily')).toHaveLength(42);
    expect(events.length).toBeLessThanOrEqual(60 * 500 + 20_000 + 4200);
  });

  it('take out every occurrence they name', () => {
    const daily = makeEvent({ start: '2025-01-01T09:00:00', recurrenceRules: [rule({ frequency: 'daily' })] });
    for (const excluding of [
      rule({ frequency: 'daily', byHour: all(24), byMinute: all(60) }), rule({ frequency: 'minutely' }), rule({ frequency: 'secondly', interval: 60 }),
    ]) {
      expect(expand({ ...daily, excludedRecurrenceRules: [excluding] }, '2026-01-01T00:00:00', '2027-01-01T00:00:00')).toEqual([]);
    }
  });
});

describe('weeks of the year at its turn', () => {
  const week = (number: number, to: string) => starts(expand(makeEvent({
    start: '2020-01-01T09:00:00', recurrenceRules: [rule({ frequency: 'yearly', byWeekNo: [number], byDay: ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'].map((day) => ({ day })) })],
  }), '2026-12-20T00:00:00', to)).map((start) => start.slice(0, 10));

  it('keep the days of the last week that fall in January', () => {
    const last = ['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'];
    expect(week(-1, '2027-02-01T00:00:00')).toEqual(last);
    expect(week(53, '2027-02-01T00:00:00')).toEqual(last);
  });

  it('keep the days of week 1 that fall in December when the range ends there', () => {
    const first = starts(expand(makeEvent({
      start: '2020-01-01T09:00:00', recurrenceRules: [rule({ frequency: 'yearly', byWeekNo: [1], byDay: [{ day: 'mo' }, { day: 'th' }] })],
    }), '2025-12-20T00:00:00', '2026-01-01T00:00:00'));
    expect(first).toEqual(['2025-12-29T09:00:00']);
  });
});
