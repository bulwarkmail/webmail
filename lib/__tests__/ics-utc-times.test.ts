import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { CalendarEvent } from '@/lib/jmap/types';
import { normalizeCalendarEventLike } from '@/lib/calendar-event-normalization';
import { getEventEndDate, getEventStartDate } from '@/lib/calendar-utils';
import { eventZonedTimes, zonedTimesText } from '@/lib/event-time-zone';
import { reconcileIcsUtcTimes } from '@/lib/ics-utc-times';
import { projectEvent } from '@/lib/store/calendar/records';
import { useSettingsStore } from '@/stores/settings-store';

const TORONTO_FEED = [
  'BEGIN:VCALENDAR',
  'PRODID:-//Google Inc//Google Calendar 70.9054//EN',
  'VERSION:2.0',
  'CALSCALE:GREGORIAN',
  'METHOD:PUBLISH',
  'X-WR-CALNAME:Personal',
  'X-WR-TIMEZONE:America/Toronto',
  'BEGIN:VTIMEZONE',
  'TZID:America/Toronto',
  'BEGIN:DAYLIGHT',
  'TZOFFSETFROM:-0500',
  'TZOFFSETTO:-0400',
  'TZNAME:EDT',
  'DTSTART:19700308T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU',
  'END:DAYLIGHT',
  'BEGIN:STANDARD',
  'TZOFFSETFROM:-0400',
  'TZOFFSETTO:-0500',
  'TZNAME:EST',
  'DTSTART:19701101T020000',
  'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU',
  'END:STANDARD',
  'END:VTIMEZONE',
  'BEGIN:VEVENT',
  'DTSTART:20261226T000000Z',
  'DTEND:20261226T010000Z',
  'UID:christmas-dinner@google.com',
  'SUMMARY:Christmas Dinner',
  'BEGIN:VALARM',
  'ACTION:DISPLAY',
  'TRIGGER:-PT15M',
  'END:VALARM',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;TZID=America/Toronto:20261221T090000',
  'DTEND;TZID=America/Toronto:20261221T100000',
  'RRULE:FREQ=WEEKLY;COUNT=4',
  'UID:weekly-standup@google.com',
  'SUMMARY:Weekly Standup',
  'END:VEVENT',
  'BEGIN:VEVENT',
  'DTSTART;VALUE=DATE:20261225',
  'DTEND;VALUE=DATE:20261226',
  'UID:christmas-day@google.com',
  'SUMMARY:Christmas Day',
  'END:VEVENT',
  'END:VCALENDAR',
].join('\r\n');

describe('UTC Z-suffix calendar events (bulwarkmail/desktop#14)', () => {
  const prevZone = useSettingsStore.getState().timeZone;

  beforeEach(() => {
    useSettingsStore.setState({ timeZone: 'America/Toronto' });
  });

  afterEach(() => {
    useSettingsStore.setState({ timeZone: prevZone });
  });

  it('normalizes a Z-suffixed start into LocalDateTime + Etc/UTC instead of dropping UTC', () => {
    const normalized = normalizeCalendarEventLike({
      uid: 'christmas-dinner@google.com',
      title: 'Christmas Dinner',
      start: '2026-12-26T00:00:00Z',
      timeZone: null as string | null,
      duration: 'PT1H',
      showWithoutTime: false,
    });

    expect(normalized.start).toBe('2026-12-26T00:00:00');
    expect(normalized.timeZone).toBe('Etc/UTC');
  });

  it('does not coerce a 24-hour zoned UTC event starting at 00:00:00Z into an all-day event', () => {
    const normalized = normalizeCalendarEventLike({
      uid: 'full-utc-day@google.com',
      title: '24h UTC Window',
      start: '2026-12-26T00:00:00Z',
      timeZone: null as string | null,
      duration: 'PT24H',
      showWithoutTime: false,
    });

    expect(normalized.showWithoutTime).toBe(false);
    expect(normalized.timeZone).toBe('Etc/UTC');
    expect(normalized.start).toBe('2026-12-26T00:00:00');
  });

  it('displays a Z-suffixed start in America/Toronto as Fri Dec 25 19:00-20:00, not Sat Dec 26 00:00-01:00', () => {
    const event = {
      id: 'evt-dinner',
      uid: 'christmas-dinner@google.com',
      title: 'Christmas Dinner',
      start: '2026-12-26T00:00:00Z',
      duration: 'PT1H',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
      utcStart: null,
      utcEnd: null,
    } as unknown as CalendarEvent;

    const start = getEventStartDate(event);
    const end = getEventEndDate(event);

    expect(start.getFullYear()).toBe(2026);
    expect(start.getMonth()).toBe(11); // December
    expect(start.getDate()).toBe(25);
    expect(start.getHours()).toBe(19);
    expect(end.getHours()).toBe(20);

    const zoned = eventZonedTimes(event, start, end);
    expect(zoned?.zone).toBe('UTC');
    const text = zonedTimesText(zoned!, start, end, 'HH:mm', 'en');
    expect(text.local).toBe('19:00–20:00');
    expect(text.times).toContain('00:00–01:00');
  });

  it('projects utcStart/utcEnd from a Z-suffixed start as UTC even under America/Toronto request zone', () => {
    const projected = projectEvent(
      {
        id: 'evt-dinner',
        uid: 'christmas-dinner@google.com',
        title: 'Christmas Dinner',
        start: '2026-12-26T00:00:00Z',
        duration: 'PT1H',
        timeZone: null,
        showWithoutTime: false,
      },
      ['id', 'start', 'duration', 'timeZone', 'utcStart', 'utcEnd'],
      'America/Toronto',
    );

    expect(projected.utcStart).toBe('2026-12-26T00:00:00Z');
    expect(projected.utcEnd).toBe('2026-12-26T01:00:00Z');
  });

  it('reconciles UTC VEVENTs in an America/Toronto feed while keeping TZID and VALUE=DATE events intact', () => {
    const parsedFromServer: Partial<CalendarEvent>[] = [
      // Simulate CalendarEvent/parse losing UTC zone or tagging feed zone on DTSTART:...Z
      {
        uid: 'christmas-dinner@google.com',
        title: 'Christmas Dinner',
        start: '2026-12-26T00:00:00',
        duration: 'PT1H',
        timeZone: 'America/Toronto',
        showWithoutTime: false,
      },
      {
        uid: 'weekly-standup@google.com',
        title: 'Weekly Standup',
        start: '2026-12-21T09:00:00',
        duration: 'PT1H',
        timeZone: 'America/Toronto',
        showWithoutTime: false,
      },
      {
        uid: 'christmas-day@google.com',
        title: 'Christmas Day',
        start: '2026-12-25T00:00:00',
        duration: 'P1D',
        timeZone: null,
        showWithoutTime: true,
      },
    ];

    const reconciled = reconcileIcsUtcTimes(parsedFromServer, TORONTO_FEED);

    expect(reconciled[0]).toMatchObject({
      uid: 'christmas-dinner@google.com',
      start: '2026-12-26T00:00:00',
      duration: 'PT1H',
      timeZone: 'Etc/UTC',
      showWithoutTime: false,
    });
    // Displaying the reconciled event in America/Toronto must give Fri Dec 25, 19:00-20:00.
    const start = getEventStartDate(reconciled[0] as CalendarEvent);
    const end = getEventEndDate(reconciled[0] as CalendarEvent);
    expect(start.getDate()).toBe(25);
    expect(start.getHours()).toBe(19);
    expect(end.getHours()).toBe(20);

    // TZID recurring event stays in America/Toronto untouched.
    expect(reconciled[1]).toBe(parsedFromServer[1]);
    expect(reconciled[1]).toMatchObject({
      start: '2026-12-21T09:00:00',
      timeZone: 'America/Toronto',
    });

    // VALUE=DATE all-day event stays all-day untouched.
    expect(reconciled[2]).toBe(parsedFromServer[2]);
    expect(reconciled[2]).toMatchObject({
      start: '2026-12-25T00:00:00',
      duration: 'P1D',
      showWithoutTime: true,
      timeZone: null,
    });
  });

  it('handles folded RFC 5545 lines when extracting UTC timestamps', () => {
    const folded = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'BEGIN:VEVENT',
      'UID:folded-',
      ' uid@google.com',
      'DTSTART:20261226',
      ' T000000Z',
      'DTEND:20261226T010000Z',
      'SUMMARY:Christmas Dinner',
      'END:VEVENT',
      'END:VCALENDAR',
    ].join('\r\n');

    const [event] = reconcileIcsUtcTimes(
      [{ uid: 'folded-uid@google.com', title: 'Christmas Dinner', start: '2026-12-26T00:00:00', timeZone: null }],
      folded,
    );
    expect(event).toMatchObject({
      start: '2026-12-26T00:00:00',
      timeZone: 'Etc/UTC',
      duration: 'PT1H',
    });
  });
});
