import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followingSeriesData, isOwnChange, seriesUpdatesFromOccurrence, WHEN_KEYS, type EventEditorState } from '@/lib/recurrence-series-changes';
import { saveOccurrenceEdit, type OccurrenceEditActions } from '@/lib/recurrence-scope-edit';
import { expandRecurringEvents } from '@/lib/recurrence-expansion';
import { buildOccurrencePatch, hydrateRecurrenceInstances } from '@/lib/recurrence-instances';
import { getEventEndDate, getEventStartDate } from '@/lib/calendar-utils';
import { AUTO_TIME_ZONE } from '@/lib/timezone';
import { useSettingsStore } from '@/stores/settings-store';
import { useCalendarStore } from '@/stores/calendar-store';
import type { CalendarEvent } from '@/lib/jmap/types';
import type { IJMAPClient } from '@/lib/jmap/client-interface';

// #2749: a series whose end is on another zone's clock (endTimeZone), a
// weekly flight from New York at 10:00 landing in London at 22:00.

function series(extra: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'b', uid: 'flight@example.org', '@type': 'Event', title: 'Flight', description: '',
    start: '2026-12-07T10:00:00', duration: 'PT7H', timeZone: 'America/New_York', endTimeZone: 'Europe/London',
    showWithoutTime: false, utcStart: '2026-12-07T15:00:00Z', utcEnd: '2026-12-07T22:00:00Z',
    calendarIds: { cal: true }, participants: null,
    recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly', count: 5 }],
    recurrenceOverrides: null, excludedRecurrenceRules: null, alerts: null,
    ...extra,
  } as unknown as CalendarEvent;
}

function occurrence(master = series()): CalendarEvent {
  return expandRecurringEvents([master], '2026-12-01T00:00:00', '2027-01-31T00:00:00')
    .find((o) => o.recurrenceId === '2026-12-14T10:00:00')!;
}

function editorOn(event: CalendarEvent, change: Partial<EventEditorState> = {}): EventEditorState {
  return {
    initialAttendees: [], attendees: [],
    when: { allDay: false, start: getEventStartDate(event), end: getEventEndDate(event) },
    ...change,
  };
}

function editorUpdates(event: CalendarEvent, change: Partial<CalendarEvent> = {}): Partial<CalendarEvent> {
  return {
    title: event.title, description: '', start: event.start, duration: event.duration,
    timeZone: event.timeZone, showWithoutTime: false, calendarIds: { cal: true },
    recurrenceRules: event.recurrenceRules, recurrenceId: event.recurrenceId,
    ...change,
  };
}

const context = { userEmail: 'me@example.org', userEmails: ['me@example.org'] };

beforeEach(() => useSettingsStore.setState({ timeZone: 'Europe/Berlin' }));
afterEach(() => useSettingsStore.setState({ timeZone: AUTO_TIME_ZONE }));

describe('the occurrences of a series with an end zone', () => {
  it('carry it from their series', () => {
    const o = occurrence();
    expect(o.endTimeZone).toBe('Europe/London');
    expect(o.duration).toBe('PT7H');
  });

  it('take it from the series when the server leaves it out of one', () => {
    const base = series();
    const instance = { ...occurrence(base), id: 'maaaaac', originalId: undefined, baseEventId: 'b', endTimeZone: undefined } as unknown as CalendarEvent;
    const [hydrated] = hydrateRecurrenceInstances([instance], new Map([['b', base]]));
    expect(hydrated.endTimeZone).toBe('Europe/London');
  });

  it('keep one of their own', () => {
    const base = series({ recurrenceOverrides: { '2026-12-14T10:00:00': { endTimeZone: 'Europe/Paris' } } as CalendarEvent['recurrenceOverrides'] });
    const instance = { ...occurrence(series()), id: 'maaaaac', originalId: undefined, baseEventId: 'b', endTimeZone: undefined } as unknown as CalendarEvent;
    const [hydrated] = hydrateRecurrenceInstances([instance], new Map([['b', base]]));
    expect(hydrated.endTimeZone).toBeUndefined();
  });

  it("lasts as long as the series when only one of the zones has changed its clock", () => {
    // As Stalwart 1.0.3 to 1.4.0 answer for 16 March 2027: New York is on summer time, London is not yet.
    const base = series({ start: '2027-03-02T10:00:00', utcStart: '2027-03-02T15:00:00Z', utcEnd: '2027-03-02T22:00:00Z' });
    const instance = {
      ...base, id: 'x1', baseEventId: 'b', recurrenceId: '2027-03-16T10:00:00', start: '2027-03-16T10:00:00',
      duration: 'PT8H', utcStart: '2027-03-16T14:00:00Z', utcEnd: '2027-03-16T21:00:00Z', recurrenceRules: null,
    } as unknown as CalendarEvent;
    const [hydrated] = hydrateRecurrenceInstances([instance], new Map([['b', base]]));
    expect(hydrated.duration).toBe('PT7H');
    expect(new Date(hydrated.utcEnd!).toISOString()).toBe('2027-03-16T21:00:00.000Z');
  });
});

describe('a change to every occurrence', () => {
  it('is a when-field', () => {
    expect(WHEN_KEYS).toContain('endTimeZone');
  });

  it('writes the new end zone to the series, as a change of its time', () => {
    const o = occurrence();
    const updates = seriesUpdatesFromOccurrence(o, series(), editorUpdates(o, { endTimeZone: 'Europe/Paris' }), editorOn(o, { endTimeZoneChanged: true }), context);
    expect(updates.endTimeZone).toBe('Europe/Paris');
    expect(updates).not.toHaveProperty('start');
    expect(updates).not.toHaveProperty('duration');
  });

  it('clears it with null', () => {
    const o = occurrence();
    const updates = seriesUpdatesFromOccurrence(o, series(), editorUpdates(o, { endTimeZone: null }), editorOn(o), context);
    expect(updates.endTimeZone).toBeNull();
  });

  it('leaves it alone when unchanged', () => {
    const o = occurrence();
    const updates = seriesUpdatesFromOccurrence(o, series(), editorUpdates(o, { title: 'Flight BA 178' }), editorOn(o), context);
    expect(updates.title).toBe('Flight BA 178');
    expect(updates).not.toHaveProperty('endTimeZone');
    expect(updates).not.toHaveProperty('recurrenceOverrides');
  });

  it('gives an override that held the series end zone the new one', () => {
    const master = series({
      recurrenceOverrides: {
        '2026-12-21T10:00:00': { endTimeZone: 'Europe/London', title: 'Flight, delayed' },
        '2026-12-28T10:00:00': { endTimeZone: 'Europe/Dublin' },
      } as CalendarEvent['recurrenceOverrides'],
    });
    const o = occurrence(master);
    const updates = seriesUpdatesFromOccurrence(o, master, editorUpdates(o, { endTimeZone: 'Europe/Paris' }), editorOn(o), context);
    expect(updates.recurrenceOverrides?.['2026-12-21T10:00:00']).toMatchObject({ endTimeZone: 'Europe/Paris', title: 'Flight, delayed' });
    // One of its own stays.
    expect(updates.recurrenceOverrides?.['2026-12-28T10:00:00']).toEqual({ endTimeZone: 'Europe/Dublin' });
  });

  it('drops it when the series turns all-day', () => {
    const o = occurrence();
    const start = new Date(2026, 11, 14);
    const updates = seriesUpdatesFromOccurrence(
      o, series(), editorUpdates(o, { showWithoutTime: true, start: '2026-12-14T00:00:00', duration: 'P1D', timeZone: null, endTimeZone: null }),
      editorOn(o, { when: { allDay: true, start, end: start } }), context,
    );
    expect(updates).toMatchObject({ showWithoutTime: true, endTimeZone: null });
  });
});

describe('a change from one occurrence on', () => {
  it('keeps the end zone in the new series', () => {
    const o = occurrence();
    const data = followingSeriesData(o, series(), editorUpdates(o, { title: 'Flight BA 178' }), series().recurrenceRules, { editor: editorOn(o) });
    expect(data).toMatchObject({ timeZone: 'America/New_York', endTimeZone: 'Europe/London', duration: 'PT7H' });
  });

  it('gives the new series the changed one', () => {
    const o = occurrence();
    const data = followingSeriesData(o, series(), editorUpdates(o, { endTimeZone: 'Europe/Paris' }), series().recurrenceRules, { editor: editorOn(o) });
    expect(data.endTimeZone).toBe('Europe/Paris');
  });
});

describe('a change to one occurrence', () => {
  afterEach(() => useCalendarStore.getState().clearState());

  it('is not an own change: the guests hear of it', () => {
    const o = occurrence();
    expect(isOwnChange(o, { endTimeZone: 'Europe/Paris' })).toBe(false);
    expect(isOwnChange(o, { endTimeZone: 'Europe/London' })).toBe(true);
    expect(isOwnChange(o, {})).toBe(true);
  });

  it('may carry an end zone of its own', () => {
    expect(buildOccurrencePatch({ endTimeZone: 'Europe/Paris' })).toEqual({ endTimeZone: 'Europe/Paris' });
  });

  it('is written as an override of the end zone', async () => {
    const event = occurrence();
    useCalendarStore.setState({ events: [event], calendars: [], error: null });
    const updateCalendarEvent = vi.fn().mockResolvedValue(undefined);
    const client = { updateCalendarEvent, queryAllCalendarEvents: vi.fn().mockResolvedValue([]) } as unknown as IJMAPClient;
    const actions = {
      client,
      updateEvent: useCalendarStore.getState().updateEvent,
      createEvent: vi.fn(),
      findMasterEvent: vi.fn().mockResolvedValue(series()),
    } as unknown as OccurrenceEditActions;

    await saveOccurrenceEdit('this', {
      event, updates: { endTimeZone: 'Europe/Paris' }, userEmails: [], editor: editorOn(event, { endTimeZoneChanged: true }), sendScheduling: false,
    }, actions);

    const patch = updateCalendarEvent.mock.calls[0][1];
    const override = patch.recurrenceOverrides?.[event.recurrenceId!] ?? patch[`recurrenceOverrides/${event.recurrenceId}`];
    expect(override.endTimeZone).toBe('Europe/Paris');
  });
});
