import { describe, expect, it } from 'vitest';
import { eventToICS } from '@/lib/calendar-ics-export';
import type { CalendarEvent } from '@/lib/jmap/types';

function event(overrides: Partial<CalendarEvent> = {}): CalendarEvent {
  return {
    id: 'e1', uid: 'export-test@example.com', title: 'Sync', start: '2026-11-20T09:00:00',
    timeZone: 'Europe/Berlin', duration: 'PT1H', showWithoutTime: false, calendarIds: { c: true },
    ...overrides,
  } as CalendarEvent;
}

// As the downloaded file holds it: UTF-8, where half an emoji on each side
// of a fold turns into two U+FFFD.
const asFile = (ics: string) => new TextDecoder().decode(new TextEncoder().encode(ics));
const unfold = (ics: string) => asFile(ics).replace(/\r\n /g, '');
const line = (ics: string, name: string) => unfold(ics).split('\r\n').find((l) => l.startsWith(name)) ?? '';

describe('eventToICS', () => {
  // Stalwart 0.16 and 1.0 both read a title folded inside an emoji back
  // with two U+FFFD in its place.
  it('folds lines between characters, at most 75 octets long', () => {
    const title = `${'A'.repeat(64)} 🎉🎉🎉 Launch party 🎉 ${'Ünïcödé '.repeat(12)}`;
    const ics = eventToICS(event({ title }));

    expect(line(ics, 'SUMMARY:')).toBe(`SUMMARY:${title}`);
    for (const physical of ics.split('\r\n')) {
      expect(new TextEncoder().encode(physical).length).toBeLessThanOrEqual(75);
    }
  });

  // A colon in an unquoted CN ended the parameters there: both servers read
  // the organizer's address as " Alice:mailto:...".
  it('quotes participant names that hold a colon, semicolon or comma', () => {
    const ics = eventToICS(event({
      participants: {
        o: { '@type': 'Participant', email: 'alice@example.com', name: 'Ops: Alice', roles: { owner: true } },
        p: { '@type': 'Participant', email: 'john@example.com', name: 'Doe, John; "JD"', roles: { attendee: true } },
      } as unknown as CalendarEvent['participants'],
    }));

    expect(line(ics, 'ORGANIZER')).toBe('ORGANIZER;CN="Ops: Alice":mailto:alice@example.com');
    expect(line(ics, 'ATTENDEE')).toBe('ATTENDEE;CN="Doe, John; \'JD\'";PARTSTAT=NEEDS-ACTION:mailto:john@example.com');
  });

  it('leaves a plain name unquoted', () => {
    const ics = eventToICS(event({
      participants: {
        o: { '@type': 'Participant', email: 'alice@example.com', name: 'Alice', roles: { owner: true } },
      } as unknown as CalendarEvent['participants'],
    }));

    expect(line(ics, 'ORGANIZER')).toBe('ORGANIZER;CN=Alice:mailto:alice@example.com');
  });

  // DESCRIPTION is plain text: an HTML description goes out as its text.
  it('writes an HTML description as text', () => {
    const ics = eventToICS(event({
      description: '<p>Budget &amp; plans<br>Room 2</p>',
      descriptionContentType: 'text/html',
    }));

    expect(line(ics, 'DESCRIPTION:')).toBe('DESCRIPTION:Budget & plans\\nRoom 2');
  });

  // Stalwart 1.0 keeps a participant's address only in calendarAddress, and
  // its organizer participant may carry no roles: the file had no ORGANIZER
  // and no ATTENDEE lines.
  it('reads participants and the organizer as Stalwart 1.0 holds them', () => {
    const ics = eventToICS(event({
      organizerCalendarAddress: 'mailto:alice@example.com',
      participants: {
        o: { '@type': 'Participant', calendarAddress: 'mailto:alice@example.com', name: 'Alice' },
        p: { '@type': 'Participant', calendarAddress: 'mailto:john@example.com', name: 'John', roles: { attendee: true }, participationStatus: 'accepted' },
      } as unknown as CalendarEvent['participants'],
    }));

    expect(line(ics, 'ORGANIZER')).toBe('ORGANIZER;CN=Alice:mailto:alice@example.com');
    expect(unfold(ics).split('\r\n').filter((l) => l.startsWith('ATTENDEE'))).toEqual(['ATTENDEE;CN=John;PARTSTAT=ACCEPTED:mailto:john@example.com']);
  });

  it('writes the role of an optional, chairing or informed attendee (#1986)', () => {
    const ics = eventToICS(event({
      organizerCalendarAddress: 'mailto:alice@example.com',
      participants: {
        o: { '@type': 'Participant', calendarAddress: 'mailto:alice@example.com', roles: { owner: true } },
        r: { '@type': 'Participant', calendarAddress: 'mailto:req@example.com', roles: { attendee: true } },
        p: { '@type': 'Participant', calendarAddress: 'mailto:opt@example.com', roles: { attendee: true, optional: true } },
        c: { '@type': 'Participant', calendarAddress: 'mailto:chair@example.com', roles: { attendee: true, chair: true } },
        i: { '@type': 'Participant', calendarAddress: 'mailto:info@example.com', roles: { informational: true } },
      } as unknown as CalendarEvent['participants'],
    }));

    expect(unfold(ics).split('\r\n').filter((l) => l.startsWith('ATTENDEE'))).toEqual([
      'ATTENDEE;PARTSTAT=NEEDS-ACTION:mailto:req@example.com',
      'ATTENDEE;ROLE=OPT-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:opt@example.com',
      'ATTENDEE;ROLE=CHAIR;PARTSTAT=NEEDS-ACTION:mailto:chair@example.com',
      'ATTENDEE;ROLE=NON-PARTICIPANT;PARTSTAT=NEEDS-ACTION:mailto:info@example.com',
    ]);
  });

  it('writes one URL, the link out of a pasted invitation (#1986)', () => {
    const urls = (virtualLocations: Record<string, { uri: string }>) => unfold(eventToICS(event({
      virtualLocations: virtualLocations as unknown as CalendarEvent['virtualLocations'],
    }))).split('\r\n').filter((l) => l.startsWith('URL'));

    expect(urls({
      a: { uri: 'Microsoft Teams meeting\nJoin: https://teams.microsoft.com/meet/123?p=abc.\nMeeting ID: 123 Passcode: abc' },
      b: { uri: 'https://example.org/second' },
    })).toEqual(['URL:https://teams.microsoft.com/meet/123?p=abc']);
    expect(urls({ a: { uri: 'Room 4, ask at the desk' }, b: { uri: 'https://meet.jit.si/standup' } })).toEqual(['URL:https://meet.jit.si/standup']);
    expect(urls({ a: { uri: 'Room 4, ask at the desk' } })).toEqual([]);
  });

  it('writes METHOD:REQUEST for a forwarded invitation, PUBLISH otherwise', () => {
    expect(line(eventToICS(event()), 'METHOD:')).toBe('METHOD:PUBLISH');
    expect(line(eventToICS(event(), { method: 'REQUEST' }), 'METHOD:')).toBe('METHOD:REQUEST');
  });

  it('leaves the days taken out of a series out of the file too', () => {
    const ics = eventToICS(event({
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }] as CalendarEvent['recurrenceRules'],
      recurrenceOverrides: {
        '2026-11-27T09:00:00': { excluded: true } as never,
        '2026-12-04T09:00:00': { title: 'Moved' },
      },
    }));

    expect(unfold(ics).split('\r\n').filter((l) => l.startsWith('EXDATE'))).toEqual(['EXDATE;TZID=Europe/Berlin:20261127T090000']);
  });

  it('writes a plain-text description as it is', () => {
    const ics = eventToICS(event({ description: 'a <b> c', descriptionContentType: 'text/plain' }));

    expect(line(ics, 'DESCRIPTION:')).toBe('DESCRIPTION:a <b> c');
  });

  it('ends an all-day event the day after its last day, also east of UTC', () => {
    // Three days in Berlin: the end in UTC falls on the evening before.
    const ics = eventToICS(event({ start: '2026-11-20T00:00:00', duration: 'P3D', utcEnd: '2026-11-22T23:00:00Z', showWithoutTime: true }));

    expect(line(ics, 'DTSTART')).toBe('DTSTART;VALUE=DATE:20261120');
    expect(line(ics, 'DTEND')).toBe('DTEND;VALUE=DATE:20261123');
  });

  it('writes a changed occurrence of a series as an event with RECURRENCE-ID', () => {
    const ics = unfold(eventToICS(event({
      utcEnd: '2026-11-20T09:00:00Z',
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly' }] as CalendarEvent['recurrenceRules'],
      recurrenceOverrides: {
        '2026-11-27T09:00:00': { start: '2026-11-27T11:00:00' },
        '2026-12-01T09:00:00': {},
      },
    })));
    const [series, moved, ...others] = ics.split('BEGIN:VEVENT').slice(1);

    expect(others).toEqual([]);
    expect(series).toContain('DTSTART;TZID=Europe/Berlin:20261120T090000\r\n');
    expect(series).toContain('RRULE:FREQ=WEEKLY\r\n');
    // An occurrence the rule doesn't give is an added date.
    expect(series.match(/^RDATE.*$/gm)).toEqual(['RDATE;TZID=Europe/Berlin:20261201T090000']);
    expect(moved).toContain('UID:export-test@example.com\r\n');
    expect(moved).toContain('RECURRENCE-ID;TZID=Europe/Berlin:20261127T090000\r\n');
    expect(moved).toContain('DTSTART;TZID=Europe/Berlin:20261127T110000\r\n');
    expect(moved).toContain('DURATION:PT1H\r\n');
    expect(moved).not.toContain('RRULE');
  });

  it('writes the end of a series in UTC, as a date when all-day, and as it is without a zone', () => {
    const until = (change: Partial<CalendarEvent>) => /UNTIL=([^;]+)/.exec(line(eventToICS(event({
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'weekly', until: '2026-10-30T23:59:59' }] as CalendarEvent['recurrenceRules'],
      ...change,
    })), 'RRULE'))?.[1];
    expect(until({ timeZone: 'America/New_York' })).toBe('20261031T035959Z');
    expect(until({ showWithoutTime: true, timeZone: null })).toBe('20261030');
    expect(until({ timeZone: null })).toBe('20261030T235959');
  });

  it('writes every rule of a series, and the rules that take days out', () => {
    const rule = (byDay: string) => ({ '@type': 'RecurrenceRule', frequency: 'weekly', byDay: [{ '@type': 'NDay', day: byDay }] });
    const ics = eventToICS(event({
      recurrenceRules: [rule('mo'), rule('tu')] as unknown as CalendarEvent['recurrenceRules'],
      excludedRecurrenceRules: [{ ...rule('mo'), interval: 4 }] as unknown as CalendarEvent['recurrenceRules'],
    }));
    expect(ics.match(/^(RR|EXR)ULE:.*$/gm)).toEqual([
      'RRULE:FREQ=WEEKLY;BYDAY=MO', 'RRULE:FREQ=WEEKLY;BYDAY=TU', 'EXRULE:FREQ=WEEKLY;INTERVAL=4;BYDAY=MO',
    ]);
  });

  it('writes a secret event as confidential, the word iCalendar has for it', () => {
    expect(line(eventToICS(event({ privacy: 'secret' })), 'CLASS')).toBe('CLASS:CONFIDENTIAL');
    expect(line(eventToICS(event({ privacy: 'private' })), 'CLASS')).toBe('CLASS:PRIVATE');
  });

  it('writes every part of the rule', () => {
    const rule = (parts: object) => line(eventToICS(event({
      recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'monthly', ...parts }] as CalendarEvent['recurrenceRules'],
    })), 'RRULE');
    const weekdays = ['mo', 'tu', 'we', 'th', 'fr'].map((day) => ({ '@type': 'NDay', day }));

    expect(rule({ byDay: weekdays, bySetPosition: [-1] })).toBe('RRULE:FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1');
    expect(rule({ frequency: 'yearly', byYearDay: [1, -1], byWeekNo: [20], firstDayOfWeek: 'su' })).toBe('RRULE:FREQ=YEARLY;BYYEARDAY=1,-1;BYWEEKNO=20;WKST=SU');
  });
});
