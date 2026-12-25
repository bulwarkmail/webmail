import { describe, it, expect } from 'vitest';
import type { CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';
import { isForeignPublication } from '@/lib/calendar-participants';

function parsed(overrides: Partial<CalendarEvent> = {}, participants?: Record<string, Partial<CalendarParticipant>>): Partial<CalendarEvent> {
  return {
    uid: 'ticket-1@cinema.example',
    title: 'Film',
    start: '2026-12-21T20:00:00',
    ...overrides,
    ...(participants ? { participants: participants as Record<string, CalendarParticipant> } : {}),
  };
}

const ME = ['me@example.com', 'alias@example.com'];

describe('isForeignPublication (an imported event the user was not invited to)', () => {
  it('is true for a foreign organizer who is the only participant', () => {
    const event = parsed({ organizerCalendarAddress: 'mailto:box-office@cinema.example' }, {
      org: { '@type': 'Participant', calendarAddress: 'mailto:box-office@cinema.example', roles: { owner: true } },
    });
    expect(isForeignPublication(event, ME)).toBe(true);
  });

  it('is true when the file lists other attendees but not the user', () => {
    const event = parsed({ organizerCalendarAddress: 'mailto:club@example.org' }, {
      org: { '@type': 'Participant', calendarAddress: 'mailto:club@example.org', roles: { owner: true } },
      a: { '@type': 'Participant', calendarAddress: 'mailto:someone@example.org', roles: { attendee: true } },
    });
    expect(isForeignPublication(event, ME)).toBe(true);
  });

  it('is true for a foreign organizer given only as an organizer address', () => {
    expect(isForeignPublication(parsed({ organizerCalendarAddress: 'mailto:box-office@cinema.example' }), ME)).toBe(true);
  });

  it('is false when the user is invited, under any of their addresses and any casing', () => {
    const event = parsed({ organizerCalendarAddress: 'mailto:boss@work.example' }, {
      org: { '@type': 'Participant', calendarAddress: 'mailto:boss@work.example', roles: { owner: true } },
      me: { '@type': 'Participant', calendarAddress: 'mailto:Alias@Example.com', roles: { attendee: true } },
    });
    expect(isForeignPublication(event, ME)).toBe(false);
  });

  it('is false when the user is invited by email only, without a calendar address', () => {
    const event = parsed({ organizerCalendarAddress: 'mailto:boss@work.example' }, {
      me: { '@type': 'Participant', email: 'me@example.com', roles: { attendee: true } },
    });
    expect(isForeignPublication(event, ME)).toBe(false);
  });

  it('is false when the user organizes it, by organizer address or owner participant', () => {
    expect(isForeignPublication(parsed({ organizerCalendarAddress: 'mailto:ME@example.com' }), ME)).toBe(false);
    expect(isForeignPublication(parsed({}, {
      o: { '@type': 'Participant', calendarAddress: 'mailto:alias@example.com', roles: { owner: true } },
    }), ME)).toBe(false);
  });

  it('is false for an event without an organizer', () => {
    expect(isForeignPublication(parsed(), ME)).toBe(false);
  });

  it('is false when the user\'s addresses are not known', () => {
    expect(isForeignPublication(parsed({ organizerCalendarAddress: 'mailto:box-office@cinema.example' }), [])).toBe(false);
  });
});
