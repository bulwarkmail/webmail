import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import {
  findCalendarAttachment,
  getInvitationActorSummary,
  getInvitationMethod,
  getInvitationTrustAssessment,
  findParticipantByEmail,
  findParticipantByEmails,
  type InvitationMethod,
} from '../calendar-invitation';
import { formatEventSummary, formatInvitationSchedule } from '../calendar-invitation-schedule';
import type { Email, CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';

// As the reader opens a message: the full fetch has found its results written on receipt.
function makeEmail(overrides: Partial<Email> = {}): Email {
  return {
    id: 'e1',
    threadId: 't1',
    mailboxIds: { inbox: true },
    keywords: {},
    size: 1024,
    receivedAt: '2026-02-17T10:00:00Z',
    hasAttachment: false,
    authenticationResultsOnReceipt: true,
    ...overrides,
  };
}

function makeParticipant(overrides: Partial<CalendarParticipant> = {}): CalendarParticipant {
  return {
    '@type': 'Participant',
    name: 'Test',
    email: 'test@example.com',
    calendarAddress: null,
    description: null,
    sendTo: null,
    kind: 'individual',
    roles: { attendee: true },
    participationStatus: 'needs-action',
    participationComment: null,
    expectReply: false,
    scheduleAgent: 'server',
    scheduleForceSend: false,
    scheduleId: null,
    scheduleSequence: 0,
    scheduleStatus: null,
    scheduleUpdated: null,
    invitedBy: null,
    delegatedTo: null,
    delegatedFrom: null,
    memberOf: null,
    locationId: null,
    language: null,
    links: null,
    ...overrides,
  };
}

describe('findCalendarAttachment', () => {
  it('finds attachment by MIME type text/calendar', () => {
    const email = makeEmail({
      attachments: [
        { partId: '1', blobId: 'b1', size: 500, type: 'text/calendar', name: 'invite.ics' },
      ],
      hasAttachment: true,
    });
    const result = findCalendarAttachment(email);
    expect(result).toBeTruthy();
    expect(result!.blobId).toBe('b1');
  });

  it('finds attachment by application/ics type', () => {
    const email = makeEmail({
      attachments: [
        { partId: '1', blobId: 'b2', size: 500, type: 'application/ics', name: 'event.ics' },
      ],
      hasAttachment: true,
    });
    expect(findCalendarAttachment(email)?.blobId).toBe('b2');
  });

  it('finds attachment by .ics file extension', () => {
    const email = makeEmail({
      attachments: [
        { partId: '1', blobId: 'b3', size: 500, type: 'application/octet-stream', name: 'meeting.ics' },
      ],
      hasAttachment: true,
    });
    expect(findCalendarAttachment(email)?.blobId).toBe('b3');
  });

  it('returns null when no calendar attachment exists', () => {
    const email = makeEmail({
      attachments: [
        { partId: '1', blobId: 'b5', size: 500, type: 'application/pdf', name: 'doc.pdf' },
      ],
      hasAttachment: true,
    });
    expect(findCalendarAttachment(email)).toBeNull();
  });

  it('returns null when attachments is undefined', () => {
    const email = makeEmail();
    expect(findCalendarAttachment(email)).toBeNull();
  });

  it('finds attachment when text/calendar includes MIME parameters', () => {
    const email = makeEmail({
      attachments: [
        { partId: '1', blobId: 'b6', size: 500, type: 'text/calendar; method=REQUEST; charset=UTF-8' },
      ],
      hasAttachment: true,
    });
    expect(findCalendarAttachment(email)?.blobId).toBe('b6');
  });

  it('detects nested text/calendar body parts inside multipart structures', () => {
    const email = makeEmail({
      textBody: [
        {
          partId: 'root',
          blobId: 'rootBlob',
          size: 100,
          type: 'multipart/alternative',
          subParts: [
            { partId: 'plain', blobId: 'plainBlob', size: 50, type: 'text/plain' },
            { partId: 'ical', blobId: 'tbNested', size: 300, type: 'text/calendar; method=REQUEST; charset=UTF-8' },
          ],
        },
      ],
    });
    expect(findCalendarAttachment(email)?.blobId).toBe('tbNested');
  });

  it('prioritizes attachments over textBody', () => {
    const email = makeEmail({
      attachments: [
        { partId: '1', blobId: 'att1', size: 500, type: 'text/calendar', name: 'invite.ics' },
      ],
      textBody: [
        { partId: 'p1', blobId: 'tb1', size: 300, type: 'text/calendar' },
      ],
      hasAttachment: true,
    });
    expect(findCalendarAttachment(email)?.blobId).toBe('att1');
  });
});

describe('getInvitationMethod', () => {
  it('detects cancel when status is cancelled', () => {
    expect(getInvitationMethod({ status: 'cancelled' })).toBe('cancel');
  });

  it('detects request from MIME Content-Type method parameter', () => {
    const event: Partial<CalendarEvent> = {};
    const email = makeEmail({
      headers: {
        'Content-Type': 'text/calendar; method=REQUEST; charset=UTF-8',
      },
    });
    expect(getInvitationMethod(event, { email })).toBe('request');
  });

  it('detects reply from attachment MIME method parameter', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        att: makeParticipant({ participationStatus: 'accepted' }),
      },
    };
    expect(getInvitationMethod(event, {
      attachment: { type: 'text/calendar; method=REPLY; charset=UTF-8' },
    })).toBe('reply');
  });

  it('detects publish, add, refresh, counter, and declinecounter from MIME parameters', () => {
    const event: Partial<CalendarEvent> = {};
    expect(getInvitationMethod(event, { attachment: { type: 'text/calendar; method=PUBLISH' } })).toBe('publish');
    expect(getInvitationMethod(event, { attachment: { type: 'text/calendar; method=ADD' } })).toBe('add');
    expect(getInvitationMethod(event, { attachment: { type: 'text/calendar; method=REFRESH' } })).toBe('refresh');
    expect(getInvitationMethod(event, { attachment: { type: 'text/calendar; method=COUNTER' } })).toBe('counter');
    expect(getInvitationMethod(event, { attachment: { type: 'text/calendar; method=DECLINECOUNTER' } })).toBe('declinecounter');
  });

  it('does not treat text/calendar without method as iMIP metadata', () => {
    const event: Partial<CalendarEvent> = {};
    const email = makeEmail({
      headers: {
        'Content-Type': 'text/calendar; charset=UTF-8',
      },
    });
    expect(getInvitationMethod(event, { email })).toBe('unknown');
  });

  it('detects request when participants have organizer role', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, name: 'Organizer' }),
        att: makeParticipant({ roles: { attendee: true }, name: 'Attendee' }),
      },
    };
    expect(getInvitationMethod(event)).toBe('request');
  });

  it('detects request with chair role', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { chair: true }, name: 'Chair' }),
      },
    };
    expect(getInvitationMethod(event)).toBe('request');
  });

  it('returns unknown when no participants', () => {
    expect(getInvitationMethod({})).toBe('unknown');
  });

  it('returns unknown when participants have no organizer', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        att: makeParticipant({ roles: { attendee: true } }),
      },
    };
    expect(getInvitationMethod(event)).toBe('unknown');
  });

  it('takes an attendee without a status as not having answered', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true } }),
        att: makeParticipant({ roles: { attendee: true }, participationStatus: undefined }),
      },
    };
    expect(getInvitationMethod(event)).toBe('request');
  });

  it('infers reply when attendee status is present without an organizer', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        att: makeParticipant({ roles: { attendee: true }, participationStatus: 'accepted' }),
      },
    };
    expect(getInvitationMethod(event)).toBe('reply');
  });
});

// #1688: a reply as Stalwart 0.16 and 1.0 return it from CalendarEvent/parse
// (checked on the test servers): the attendee has no roles, the organizer
// has roles.owner, and the .ics METHOD comes back as `method`.
describe('getInvitationMethod with a Stalwart reply', () => {
  const stalwartReply = (method?: string): Partial<CalendarEvent> => ({
    '@type': 'Event',
    uid: 'reply-1688@example.org',
    title: 'Planning',
    organizerCalendarAddress: 'mailto:organizer@example.org',
    participants: {
      att: { '@type': 'Participant', calendarAddress: 'mailto:attendee@example.org', participationStatus: 'accepted' } as unknown as CalendarParticipant,
      org: { '@type': 'Participant', calendarAddress: 'mailto:organizer@example.org', roles: { owner: true }, name: 'Organizer' } as unknown as CalendarParticipant,
    },
    ...(method ? { method } : {}),
  });
  const RAW_REPLY = 'BEGIN:VCALENDAR\r\nVERSION:2.0\r\nMETHOD:REPLY\r\nBEGIN:VEVENT\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n';

  it('takes the method CalendarEvent/parse reports', () => {
    expect(getInvitationMethod(stalwartReply('reply'))).toBe('reply');
  });

  it('takes the METHOD of the raw .ics over the participant guess', () => {
    expect(getInvitationMethod(stalwartReply(), { rawIcs: RAW_REPLY })).toBe('reply');
    expect(getInvitationMethod(stalwartReply(), { rawIcs: 'method;x-a=b: reply\n' })).toBe('reply');
  });

  it('still guesses without a stated method', () => {
    expect(getInvitationMethod(stalwartReply())).toBe('request');
  });

  it('lets the MIME method parameter win over the .ics', () => {
    expect(getInvitationMethod(stalwartReply('reply'), { attachment: { type: 'text/calendar; method=CANCEL' } })).toBe('cancel');
  });

  it('compares the sender with the replying attendee, not the organizer', () => {
    const event = stalwartReply('reply');
    const email = makeEmail({ from: [{ email: 'attendee@example.org' }], authenticationResults: undefined, headers: {} } as Partial<Email>);
    const result = getInvitationTrustAssessment(event, email, getInvitationMethod(event), ['organizer@example.org'], ['example.org']);
    expect(result.reason).not.toBe('sender_mismatch_unverified');
  });
});

describe('getInvitationActorSummary', () => {
  it('picks the attendee as actor for reply-like methods', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com', name: 'Organizer' }),
        att: makeParticipant({
          roles: { attendee: true },
          email: 'alice@example.com',
          name: 'Alice',
          participationStatus: 'accepted',
          participationComment: 'Works for me',
        }),
      },
    };

    expect(getInvitationActorSummary(event, 'reply')).toMatchObject({
      role: 'attendee',
      name: 'Alice',
      participationStatus: 'accepted',
      participationComment: 'Works for me',
    });
  });

  it('takes the guest who sent a reply that lists all of them, and judges the message by that one', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
        first: makeParticipant({ roles: { attendee: true }, email: 'cara@example.com', name: 'Cara', participationStatus: 'declined', participationComment: 'On holiday' }),
        sender: makeParticipant({ roles: { attendee: true }, email: 'alice@example.com', name: 'Alice', participationStatus: 'accepted' }),
      },
    };
    expect(getInvitationActorSummary(event, 'reply', 'Alice@example.com')).toMatchObject({ name: 'Alice', participationStatus: 'accepted', participationComment: null });
    // Nobody of them: as before, the one with the most to say.
    expect(getInvitationActorSummary(event, 'reply', 'mallory@example.com')?.name).toBe('Cara');
    const passed = { authenticationResults: { dmarc: { result: 'pass' as const, domain: 'example.com' } }, authenticationResultsOnReceipt: true };
    expect(getInvitationTrustAssessment(event, makeEmail({ from: [{ email: 'alice@example.com' }], ...passed }), 'reply').level).toBe('trusted');
    expect(getInvitationTrustAssessment(event, makeEmail({ from: [{ email: 'mallory@example.com' }], ...passed }), 'reply').reason).toBe('attendee_mismatch');
  });

  it('picks the organizer as actor for declinecounter', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com', name: 'Organizer' }),
        att: makeParticipant({
          roles: { attendee: true },
          email: 'alice@example.com',
          name: 'Alice',
          participationStatus: 'tentative',
        }),
      },
    };

    expect(getInvitationActorSummary(event, 'declinecounter')).toMatchObject({
      role: 'organizer',
      name: 'Organizer',
      email: 'organizer@example.com',
    });
  });
});

describe('a meeting chaired by somebody other than its organizer', () => {
  const chaired: Partial<CalendarEvent> = {
    organizerCalendarAddress: 'mailto:alice@example.com',
    participants: {
      bob: makeParticipant({ roles: { attendee: true, chair: true }, email: 'bob@example.net', name: 'Bob', participationStatus: 'accepted' }),
      alice: makeParticipant({ roles: { attendee: true }, email: undefined, calendarAddress: 'MAILTO:Alice@example.com', name: 'Alice' }),
    },
  };
  const passed = (address: string) => makeEmail({
    from: [{ email: address }],
    authenticationResults: { dmarc: { result: 'pass', domain: address.split('@')[1] } },
  });

  it('names the ORGANIZER as the organizer', () => {
    expect(formatEventSummary(chaired)).toMatchObject({ organizer: 'Alice', organizerEmail: 'alice@example.com' });
    expect(getInvitationActorSummary(chaired, 'request')).toMatchObject({ role: 'organizer', name: 'Alice', email: 'alice@example.com' });
  });

  it('compares the sender with the ORGANIZER, not with the chair', () => {
    expect(getInvitationTrustAssessment(chaired, passed('alice@example.com'), 'request').level).toBe('trusted');
    expect(getInvitationTrustAssessment(chaired, passed('bob@example.net'), 'request')).toMatchObject({
      level: 'caution', reason: 'sender_mismatch', organizerEmail: 'alice@example.com',
    });
  });

  it('takes the chair for the one who answers in a reply', () => {
    const reply = { ...chaired, participants: { bob: chaired.participants!.bob } };
    expect(getInvitationActorSummary(reply, 'reply')).toMatchObject({ role: 'attendee', name: 'Bob', participationStatus: 'accepted' });
  });

  it('names an ORGANIZER who is not on the list of attendees', () => {
    const event = { ...chaired, participants: { bob: chaired.participants!.bob } };
    expect(formatEventSummary(event)).toMatchObject({ organizer: 'alice@example.com', organizerEmail: 'alice@example.com' });
    expect(getInvitationActorSummary(event, 'request')).toMatchObject({ role: 'organizer', email: 'alice@example.com' });
  });
});

describe('formatEventSummary', () => {
  it('extracts location from event', () => {
    const summary = formatEventSummary({
      locations: { loc1: { '@type': 'Location', name: 'Room A', description: null, locationTypes: null, coordinates: null, timeZone: null, links: null, relativeTo: null } },
    });
    expect(summary.location).toBe('Room A');
  });

  it('extracts organizer info', () => {
    const summary = formatEventSummary({
      participants: {
        org: makeParticipant({ roles: { owner: true }, name: 'Alice', email: 'alice@example.com' }),
        att: makeParticipant({ roles: { attendee: true }, name: 'Bob' }),
      },
    });
    expect(summary.organizer).toBe('Alice');
    expect(summary.organizerEmail).toBe('alice@example.com');
    expect(summary.attendeeCount).toBe(1);
  });

  it('handles missing data gracefully', () => {
    const summary = formatEventSummary({});
    expect(summary.title).toBe('');
    expect(summary.start).toBeNull();
    expect(summary.end).toBeNull();
    expect(summary.location).toBeNull();
    expect(summary.organizer).toBeNull();
    expect(summary.attendeeCount).toBe(0);
  });

  it('computes end from start + duration', () => {
    const summary = formatEventSummary({
      start: '2026-02-17T10:00:00',
      duration: 'PT1H30M',
    });
    expect(summary.start).toBe('2026-02-17T10:00:00');
    expect(summary.end).toBe('2026-02-17T11:30:00');
  });

  it('uses utcStart and utcEnd when available', () => {
    const summary = formatEventSummary({
      utcStart: '2026-02-17T15:00:00Z',
      utcEnd: '2026-02-17T16:00:00Z',
      start: '2026-02-17T10:00:00',
      duration: 'PT1H',
    });
    expect(summary.start).toBe('2026-02-17T15:00:00Z');
    expect(summary.end).toBe('2026-02-17T16:00:00Z');
    expect(summary.isAllDay).toBe(false);
  });

  it('prefers local start over utcStart for all-day events', () => {
    const summary = formatEventSummary({
      utcStart: '2026-03-16T00:00:00Z',
      utcEnd: '2026-03-17T00:00:00Z',
      start: '2026-03-16T00:00:00',
      showWithoutTime: true,
    });
    expect(summary.start).toBe('2026-03-16T00:00:00');
    expect(summary.end).toBe('2026-03-17T00:00:00');
    expect(summary.isAllDay).toBe(true);
  });

  it('computes all-day end in local format when utcEnd is missing', () => {
    const summary = formatEventSummary({
      start: '2026-03-16T00:00:00',
      duration: 'P1D',
      showWithoutTime: true,
    });
    expect(summary.start).toBe('2026-03-16T00:00:00');
    expect(summary.end).toBe('2026-03-17T00:00:00');
    expect(summary.isAllDay).toBe(true);
  });

  it('infers all-day summaries from midnight-to-midnight events without the flag', () => {
    const summary = formatEventSummary({
      start: '2026-03-16T00:00:00',
      duration: 'PT24H',
    });
    expect(summary.start).toBe('2026-03-16T00:00:00');
    expect(summary.end).toBe('2026-03-17T00:00:00');
    expect(summary.isAllDay).toBe(true);
  });
});

describe('getInvitationTrustAssessment', () => {
  it('warns when mail authentication fails', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
      },
    };

    const result = getInvitationTrustAssessment(event, makeEmail({
      from: [{ email: 'organizer@example.com' }],
      authenticationResults: {
        dmarc: { result: 'fail', domain: 'example.com', policy: 'reject' },
      },
    }), 'request');

    expect(result.level).toBe('warning');
    expect(result.reason).toBe('authentication_failed');
  });

  it('trusts an invitation a relay broke SPF for when DKIM and DMARC still pass (#1403)', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'alice@example.com' }),
      },
    };
    const from = [{ email: 'alice@example.com' }];

    const relayed = getInvitationTrustAssessment(event, makeEmail({
      from,
      authenticationResults: {
        spf: { result: 'fail', domain: 'example.com' },
        dkim: { result: 'pass', domain: 'example.com' },
        dmarc: { result: 'pass', domain: 'example.com' },
      },
    }), 'request');
    expect(relayed.level).toBe('trusted');

    const unsigned = getInvitationTrustAssessment(event, makeEmail({
      from,
      authenticationResults: { spf: { result: 'fail', domain: 'example.com' } },
    }), 'request');
    expect(unsigned.reason).toBe('authentication_failed');
  });

  it('warns when sender and organizer differ without verified authentication', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
      },
    };

    const result = getInvitationTrustAssessment(event, makeEmail({
      from: [{ email: 'calendar-bot@example.net' }],
    }), 'request');

    expect(result.level).toBe('warning');
    expect(result.reason).toBe('sender_mismatch_unverified');
  });

  it('shows caution when sender and organizer differ but authentication passed', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
      },
    };

    const result = getInvitationTrustAssessment(event, makeEmail({
      from: [{ email: 'assistant@example.com' }],
      authenticationResults: {
        dkim: { result: 'pass', domain: 'example.com', selector: 'mail' },
      },
    }), 'request');

    expect(result.level).toBe('caution');
    expect(result.reason).toBe('sender_mismatch');
  });

  it('shows caution when an invitation has no verified authentication', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
      },
    };

    const result = getInvitationTrustAssessment(event, makeEmail({
      from: [{ email: 'organizer@example.com' }],
    }), 'request');

    expect(result.level).toBe('caution');
    expect(result.reason).toBe('authentication_missing');
  });

  it('returns trusted when sender matches organizer and authentication passed', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
      },
    };

    const result = getInvitationTrustAssessment(event, makeEmail({
      from: [{ email: 'organizer@example.com' }],
      authenticationResults: {
        spf: { result: 'pass', domain: 'example.com', ip: '203.0.113.5' },
      },
    }), 'request');

    expect(result.level).toBe('trusted');
    expect(result.reason).toBeNull();
  });

  // A reply comes from the attendee, and the organizer is the user reading
  // it: comparing with the organizer warned on every genuine reply, and a
  // forged one looked just the same.
  it.each(['reply', 'counter', 'refresh'] as const)('compares the sender of a %s with the attendee who answers', (method) => {
    const event: Partial<CalendarEvent> = {
      participants: {
        // As Stalwart parses it: the organizer is an attendee too, addresses as mailto:.
        org: makeParticipant({ roles: { owner: true, attendee: true }, email: undefined, calendarAddress: 'mailto:me@example.com', participationStatus: 'accepted' }),
        bob: makeParticipant({ roles: { attendee: true }, email: undefined, calendarAddress: 'mailto:Bob@example.net', participationStatus: 'accepted' }),
      },
    };
    const aligned = { dkim: { result: 'pass', domain: 'example.net', selector: 's' } } as const;

    const genuine = getInvitationTrustAssessment(event, makeEmail({ from: [{ email: 'bob@example.net' }], authenticationResults: aligned }), method);
    expect(genuine.level).toBe('trusted');

    const forged = getInvitationTrustAssessment(event, makeEmail({ from: [{ email: 'mallory@evil.example' }] }), method);
    expect(forged).toMatchObject({
      level: 'warning', reason: 'attendee_mismatch_unverified', senderEmail: 'mallory@evil.example', attendeeEmail: 'bob@example.net',
    });
  });

  it('does not trust an SPF or DKIM pass for a domain other than the From domain', () => {
    // MAIL FROM at the attacker's domain (SPF pass there), From and ORGANIZER
    // at the victim's; the victim publishes no DMARC policy, so dmarc=none.
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'organizer@example.com' }),
      },
    };
    const email = (authenticationResults: NonNullable<ReturnType<typeof makeEmail>['authenticationResults']>) =>
      makeEmail({ from: [{ email: 'organizer@example.com' }], authenticationResults });

    const spf = getInvitationTrustAssessment(event, email({
      spf: { result: 'pass', domain: 'attacker.example', ip: '203.0.113.5' },
      dmarc: { result: 'none', domain: 'example.com' },
    }), 'request');
    expect(spf.level).toBe('caution');
    expect(spf.reason).toBe('authentication_missing');

    const dkim = getInvitationTrustAssessment(event, email({
      dkim: { result: 'pass', domain: 'attacker.example', selector: 's1' },
      dmarc: { result: 'none', domain: 'example.com' },
    }), 'request');
    expect(dkim.level).toBe('caution');
    expect(dkim.reason).toBe('authentication_missing');
  });

  // Whether mail was handed in on the reader's own server shows in its
  // Received lines: the formats are those of the servers named (#1374).
  describe('mail between users of the reader\'s own domains', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'alice@example.com' }),
      },
    };
    const own = ['bob@example.com', 'Bob@Example.org'];
    const from = [{ email: 'alice@example.com' }];
    // What Stalwart puts on a message at delivery, whoever sent it.
    const delivered = { 'Return-Path': ' <alice@example.com>', 'Delivered-To': ' bob@example.com', 'X-Spam-Status': ' No' };
    const stalwart = (protocol: string) =>
      ` from client.example (unknown [192.0.2.10] (AS64496 Example Net, DE))\r\n\t(using TLSv1.3 with cipher TLS13_AES_256_GCM_SHA384)\r\n\tby mail.example.com (Stalwart SMTP) with ${protocol} id 2C5F8A1B0C3D4E5;\r\n\tTue, 17 Feb 2026 10:00:00 +0000`;
    const sieve = ' from localhost (localhost [127.0.0.1])\r\n\tby mail.example.com (Stalwart SMTP) with LMTP id 2C5F8A1B0C3D4E6;\r\n\tTue, 17 Feb 2026 10:00:01 +0000';
    const postfix = (protocol: string) =>
      ` from [192.0.2.10] (client.example [192.0.2.10])\r\n\t(using TLSv1.3 with cipher TLS_AES_256_GCM_SHA384 (256/256 bits)\r\n\t key-exchange X25519)\r\n\t(Authenticated sender: alice@example.com)\r\n\tby mail.example.com (Postfix) with ${protocol} id 4XyZ1k2Lm3\r\n\tfor <bob@example.com>; Tue, 17 Feb 2026 10:00:00 +0000 (UTC)`;
    const dovecot = ' from mail.example.com ([172.18.0.3])\r\n\tby mail.example.com with LMTP\r\n\tid cKzGJ2Y1k2fPAAAA+/s3Aw==\r\n\t(envelope-from <alice@example.com>)\r\n\tfor <bob@example.com>; Tue, 17 Feb 2026 10:00:01 +0000';
    const exim = ' from client.example ([192.0.2.10] helo=laptop)\r\n\tby mail.example.com with esmtpsa  (TLS1.3) tls TLS_AES_256_GCM_SHA384\r\n\t(Exim 4.98)\r\n\t(envelope-from <alice@example.com>)\r\n\tid 1vsHAB-00000001abC-2xYz\r\n\tfor bob@example.com;\r\n\tTue, 17 Feb 2026 10:00:00 +0000';
    // A filter behind Postfix: amavis over SMTP, which hands the message back on another port.
    const handedBack = ' from localhost (localhost [127.0.0.1])\r\n\tby mail.example.com (Postfix) with ESMTP id 4XyZ1k2Lm9\r\n\tfor <bob@example.com>; Tue, 17 Feb 2026 10:00:01 +0000 (UTC)';
    const amavis = ' from mail.example.com ([127.0.0.1])\r\n by localhost (mail.example.com [127.0.0.1]) (amavis, port 10024) with ESMTP\r\n id kQ2v_x7-Ab1 for <bob@example.com>; Tue, 17 Feb 2026 10:00:01 +0000 (UTC)';
    const piped = ' by mail.example.com (Postfix, from userid 5001)\r\n\tid 4XyZ1k2Lm8; Tue, 17 Feb 2026 10:00:01 +0000 (UTC)';
    const hop = (from: string) => ` from ${from}\r\n\tby mail.example.com (Postfix) with ESMTP id 4XyZ1k2Lm7; Tue, 17 Feb 2026 10:00:01 +0000 (UTC)`;
    const exchange = (via: string) =>
      ` from EX01.example.com (10.0.0.11) by EX02.example.com (10.0.0.12) with Microsoft SMTP Server\r\n (version=TLS1_2, cipher=TLS_ECDHE_RSA_WITH_AES_256_GCM_SHA384) id 15.1.2507.39${via}; Tue, 17 Feb 2026 11:00:00 +0100`;
    const mapi = ' from EX01.example.com ([fe80::1]) by EX01.example.com ([fe80::1%5]) with mapi id\r\n 15.01.2507.039; Tue, 17 Feb 2026 11:00:00 +0100';
    const cyrus = ' from mail.example.com ([unix socket])\r\n\tby mail.example.com (Cyrus 3.6.1) with LMTPA;\r\n\tTue, 17 Feb 2026 10:00:01 +0000';
    const hmail = (protocol: string) => ` from [192.168.1.5] (client.example [192.0.2.10])\r\n\tby MAIL with ${protocol}\r\n\t(version=TLSv1.3 cipher=TLS_AES_256_GCM_SHA384 bits=256)\r\n\t; Tue, 17 Feb 2026 11:00:00 +0100`;
    const authAs = (value: string) => ({ 'X-MS-Exchange-Organization-AuthAs': ` ${value}` });
    const assess = (headers: Email['headers'], overrides: Partial<Email> = {}, method: InvitationMethod = 'request') =>
      getInvitationTrustAssessment(event, makeEmail({ from, headers, authenticationResultsOnReceipt: undefined, ...overrides }), method, own);

    it.each([
      ['over JMAP or submission, for which Stalwart writes no Received line', { ...delivered }],
      ['over submission, with Stalwart\'s Received line turned on', { ...delivered, Received: stalwart('ESMTPSA') }],
      ['through a Sieve script of a Stalwart user', { ...delivered, Received: sieve }],
      ['over Postfix', { Received: postfix('ESMTPSA') }],
      ['over Postfix with Dovecot', { received: [dovecot, postfix('ESMTPSA')] }],
      ['over mailcow', { Received: [dovecot, ' from [127.0.0.1] (localhost [127.0.0.1]) by localhost (Mailerdaemon) with ESMTPSA id 4XyZ1k2Lm3\r\n\tfor <bob@example.com>; Tue, 17 Feb 2026 10:00:00 +0000 (UTC)'] }],
      ['over Exim', { Received: exim }],
      ['over Postfix with amavis', { Received: [handedBack, amavis, postfix('ESMTPSA')] }],
      ['over Postfix with amavis and Dovecot', { Received: [dovecot, handedBack, amavis, postfix('ESMTPSA')] }],
      ['over Postfix with a filter on the IPv6 loopback address', { Received: [hop('localhost (localhost [IPv6:::1])'), postfix('ESMTPSA')] }],
      ['over Postfix with SpamAssassin over a pipe', { Received: [piped, postfix('ESMTPSA')] }],
      ['over Postfix with Cyrus', { Received: [cyrus, postfix('ESMTPSA')] }],
      ['over hMailServer', { Received: hmail('ESMTPSA') }],
      ['over Exchange', { Received: [exchange(' via Mailbox Transport'), exchange(''), mapi], ...authAs('Internal') }],
    ])('trusts an invitation a signed-in user sent %s', (_way, headers) => {
      expect(assess(headers).level).toBe('trusted');
    });

    it.each([
      ['Stalwart with its checks turned off', { Received: stalwart('ESMTPS') }],
      ['Postfix', { Received: postfix('ESMTPS') }],
      ['Postfix with Dovecot', { Received: [dovecot, postfix('ESMTPS')] }],
      ['a relay that signs in', { Received: [postfix('ESMTPSA'), ' from host.example ([198.51.100.7]) by relay.example (Postfix) with ESMTPS id 4XyZ1k2Lm4; Tue, 17 Feb 2026 09:59:59 +0000 (UTC)'] }],
      ['hMailServer', { Received: hmail('ESMTPS') }],
      ['Dovecot alone', { Received: dovecot }],
      ['Postfix with amavis', { Received: [handedBack, amavis, postfix('ESMTPS')] }],
      ['Postfix with SpamAssassin over a pipe', { Received: [piped, postfix('ESMTPS')] }],
      ['Postfix, with a loopback line below its own', { Received: [postfix('ESMTPS'), handedBack, postfix('ESMTPSA')] }],
      ['a filter on another machine', { Received: [hop('filter.example.com (filter.example.com [10.0.0.6])'), postfix('ESMTPSA')] }],
      ['a host that gives a loopback name for itself', { Received: [hop('[127.0.0.1] (host.example [192.0.2.20])'), postfix('ESMTPSA')] }],
      ['qmail, which notes that name in brackets', { Received: [hop('unknown (HELO [127.0.0.1]) (192.0.2.20)'), postfix('ESMTPSA')] }],
      ['a filter loop and nothing before it', { Received: [handedBack, amavis] }],
      ['Exchange', { Received: [exchange(' via Mailbox Transport'), exchange(' via Frontend Transport')], ...authAs('Anonymous') }],
      ['a gateway whose mail Exchange takes for internal', { Received: [exchange(' via Mailbox Transport'), exchange(' via Frontend Transport'), postfix('ESMTPS')], ...authAs('Internal') }],
      ['Postfix, with the header of Exchange', { Received: [postfix('ESMTPS'), exchange(' via Mailbox Transport'), mapi], ...authAs('Internal') }],
      ['Exchange, over a connector it takes for secured', { Received: exchange(' via Mailbox Transport'), ...authAs('Internal'), 'X-MS-Exchange-Organization-AuthMechanism': ' 10' }],
      ['Exchange, with the header twice', { Received: exchange(' via Mailbox Transport'), 'X-MS-Exchange-Organization-AuthAs': [' Internal', ' Anonymous'] }],
    ])('cautions when the message came over %s without results', (_way, headers) => {
      expect(assess(headers)).toMatchObject({ level: 'caution', reason: 'authentication_missing' });
    });

    it.each([
      ['a letter outside ASCII', 'jürgen@example.com'],
      ['a quoted name', '"bob miller"@example.com'],
      ['a backslash', 'bob\\miller@example.com'],
    ])('counts only plain lines: not one with %s', (_what, recipient) => {
      const line = postfix('ESMTPSA').replace('bob@example.com', recipient);
      expect(line).toContain(recipient);
      expect(assess({ Received: line }).reason).toBe('authentication_missing');
      expect(assess({ Received: line.replace(/\r\n/g, '\n') }).reason).toBe('authentication_missing');
      // Control: the same line for a plain address, with either line end.
      expect(assess({ Received: postfix('ESMTPSA').replace(/\r\n/g, '\n') }).level).toBe('trusted');
    });

    it('cautions while the headers of the message are not known', () => {
      expect(assess(undefined).reason).toBe('authentication_missing');
      expect(assess({}).reason).toBe('authentication_missing');
    });

    it('reads the headers in message order too, as a conversation has them', () => {
      const ordered = (...lines: string[]) => lines.map((value) => ({ name: 'Received', value })) as unknown as Email['headers'];
      expect(assess(ordered(dovecot, postfix('ESMTPSA'))).level).toBe('trusted');
      expect(assess(ordered(postfix('ESMTPS'))).reason).toBe('authentication_missing');
    });

    it('goes by the same sign for a cancellation', () => {
      expect(assess(delivered, {}, 'cancel').level).toBe('trusted');
      expect(assess({ Received: postfix('ESMTPS') }, {}, 'cancel').reason).toBe('authentication_missing');
    });

    it.each(['reply', 'counter'] as const)('goes by the same sign for a %s', (method) => {
      const meeting: Partial<CalendarEvent> = {
        participants: {
          org: makeParticipant({ roles: { owner: true }, email: 'bob@example.com', participationStatus: 'accepted' }),
          alice: makeParticipant({ roles: { attendee: true }, email: 'alice@example.com', participationStatus: 'accepted' }),
        },
      };
      const answer = (headers: Email['headers']) => getInvitationTrustAssessment(meeting, makeEmail({ from, headers }), method, own);
      expect(answer(delivered).level).toBe('trusted');
      expect(answer({ Received: postfix('ESMTPS') }).reason).toBe('authentication_missing');
    });

    it('trusts mail that came over another server once an aligned check passed', () => {
      const result = assess({ Received: stalwart('ESMTPS') }, {
        authenticationResults: { dkim: { result: 'pass', domain: 'example.com', selector: 's' } },
        authenticationResultsOnReceipt: true,
      });
      expect(result.level).toBe('trusted');
    });

    it('cautions on imported mail, whatever its headers say', () => {
      expect(assess(delivered, { keywords: { $imported: true } }).reason).toBe('authentication_missing');
      expect(assess({ Received: postfix('ESMTPSA') }, { keywords: { $imported: true } }).reason).toBe('authentication_missing');
    });

    it('still cautions when the sender is on another domain', () => {
      const result = getInvitationTrustAssessment(event, makeEmail({ from, headers: delivered }), 'request', ['bob@example.net']);
      expect(result.reason).toBe('authentication_missing');
    });

    it('still cautions when the results are there but nothing in them passed', () => {
      expect(assess(delivered, { authenticationResults: { dmarc: { result: 'none', domain: 'example.com' } } }).reason).toBe('authentication_missing');
    });

    it('still warns when the sender is not the organizer', () => {
      expect(assess(delivered, { from: [{ email: 'carol@example.com' }] }).reason).toBe('sender_mismatch_unverified');
    });
  });

  // One server, several domains: the admin lists them as internal (#1593).
  describe('mail from another of the organisation\'s domains', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ roles: { owner: true }, email: 'alice@a.example' }),
      },
    };
    const own = ['bob@b.example'];
    const from = [{ email: 'alice@a.example' }];
    const headers = { 'Delivered-To': ' bob@b.example' };

    it('cautions while the domain is not listed', () => {
      const result = getInvitationTrustAssessment(event, makeEmail({ from, headers }), 'request', own);
      expect(result.reason).toBe('authentication_missing');
    });

    it('trusts an invitation from a listed domain that was handed in on the same server', () => {
      const listed = (email: Partial<Email>) => getInvitationTrustAssessment(event, makeEmail({ from, ...email }), 'request', own, ['b.example', 'a.example']);
      expect(listed({ headers }).level).toBe('trusted');
      expect(listed({ headers: { Received: ' from mail.a.example (mail.a.example [192.0.2.20]) by mail.b.example (Postfix) with ESMTPS id 4XyZ1k2Lm3; Tue, 17 Feb 2026 10:00:00 +0000 (UTC)' } }).reason)
        .toBe('authentication_missing');
    });

    it('counts a subdomain of a listed domain, as the External chip does', () => {
      const sub: Partial<CalendarEvent> = { participants: { org: makeParticipant({ roles: { owner: true }, email: 'alice@eu.a.example' }) } };
      const result = getInvitationTrustAssessment(sub, makeEmail({ from: [{ email: 'alice@eu.a.example' }], headers }), 'request', own, ['a.example']);
      expect(result.level).toBe('trusted');
      const lookalike: Partial<CalendarEvent> = { participants: { org: makeParticipant({ roles: { owner: true }, email: 'alice@nota.example' }) } };
      expect(getInvitationTrustAssessment(lookalike, makeEmail({ from: [{ email: 'alice@nota.example' }], headers }), 'request', own, ['a.example']).reason)
        .toBe('authentication_missing');
    });

    it('still checks a listed domain whose mail came in from outside', () => {
      const result = getInvitationTrustAssessment(event, makeEmail({
        from,
        headers,
        authenticationResults: { dmarc: { result: 'none', domain: 'a.example' } },
      }), 'request', own, ['a.example']);
      expect(result.reason).toBe('authentication_missing');
      const failed = getInvitationTrustAssessment(event, makeEmail({
        from,
        headers,
        authenticationResults: { dmarc: { result: 'fail', domain: 'a.example' } },
      }), 'request', own, ['a.example']);
      expect(failed.reason).toBe('authentication_failed');
    });

    it('still warns when the sender is not the organizer', () => {
      const result = getInvitationTrustAssessment(event, makeEmail({ from: [{ email: 'carol@a.example' }], headers }), 'request', own, ['a.example']);
      expect(result.reason).toBe('sender_mismatch_unverified');
    });
  });
});

describe('findParticipantByEmail', () => {
  it('finds participant by direct email match', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        p1: makeParticipant({ email: 'alice@example.com', name: 'Alice' }),
      },
    };
    const result = findParticipantByEmail(event, 'alice@example.com');
    expect(result).toBeTruthy();
    expect(result!.id).toBe('p1');
    expect(result!.participant.name).toBe('Alice');
  });

  it('matches case-insensitively', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        p1: makeParticipant({ email: 'Alice@Example.COM' }),
      },
    };
    expect(findParticipantByEmail(event, 'alice@example.com')).toBeTruthy();
  });

  it('finds participant by sendTo mailto', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        p1: makeParticipant({ email: '', sendTo: { imip: 'mailto:bob@example.com' } }),
      },
    };
    const result = findParticipantByEmail(event, 'bob@example.com');
    expect(result).toBeTruthy();
    expect(result!.id).toBe('p1');
  });

  it('finds an attendee whose address an Outlook invitation spells MAILTO: (#1893, #1907)', () => {
    // CalendarEvent/parse keeps the scheme as the ICS wrote it.
    const event: Partial<CalendarEvent> = {
      participants: {
        org: makeParticipant({ email: '', calendarAddress: 'MAILTO:boss@outside.test', roles: { owner: true } }),
        me: makeParticipant({ email: '', calendarAddress: 'MAILTO:Me@Example.com' }),
        old: makeParticipant({ email: '', sendTo: { imip: 'MAILTO:old@example.com' } }),
      },
    };
    expect(findParticipantByEmail(event, 'me@example.com')?.id).toBe('me');
    expect(findParticipantByEmails(event, ['other@example.com', 'me@example.com'])?.id).toBe('me');
    expect(findParticipantByEmail(event, 'old@example.com')?.id).toBe('old');
  });

  it('returns null when no match', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        p1: makeParticipant({ email: 'alice@example.com' }),
      },
    };
    expect(findParticipantByEmail(event, 'unknown@example.com')).toBeNull();
  });

  it('returns null with no participants', () => {
    expect(findParticipantByEmail({}, 'test@example.com')).toBeNull();
  });

  it('returns null with empty email', () => {
    const event: Partial<CalendarEvent> = {
      participants: {
        p1: makeParticipant({ email: 'alice@example.com' }),
      },
    };
    expect(findParticipantByEmail(event, '')).toBeNull();
  });
});

describe('invitation times across time zones (#1252)', () => {
  // A process zone that differs from both the organizer's and the viewer's,
  // so reading a LocalDateTime as browser-local would show up as a shift.
  let originalTZ: string | undefined;
  beforeAll(() => {
    originalTZ = process.env.TZ;
    process.env.TZ = 'America/New_York';
  });
  afterAll(() => {
    if (originalTZ === undefined) delete process.env.TZ;
    else process.env.TZ = originalTZ;
  });

  // The banner's options for a user in `timeZone`. Intl writes ranges with
  // thin spaces around the dash; the expectations use plain ones.
  const formatIn = (timeZone: string, hour12 = false) => ({ locale: 'en-US', timeZone, hour12 });
  const plain = (text: string) => text.replace(/[\u2009\u202f]/g, ' ');

  // CalendarEvent/parse output for the Exchange invite in the issue.
  const londonInvite: Partial<CalendarEvent> = {
    title: 'Sync',
    start: '2026-10-20T15:00:00',
    timeZone: 'Europe/London',
    duration: 'PT25M',
  };

  it('resolves start + timeZone to a real instant when there is no utcStart', () => {
    const summary = formatEventSummary(londonInvite);
    expect(summary.start).toBe('2026-10-20T14:00:00.000Z');
    expect(summary.end).toBe('2026-10-20T14:25:00.000Z');
    expect(summary.isFloating).toBe(false);
  });

  it('shows the invite in the viewer zone, the date once, and its own times after it (pim-23)', () => {
    const summary = formatEventSummary(londonInvite);
    expect(plain(formatInvitationSchedule(summary, formatIn('Europe/Warsaw'))))
      .toBe('Tue, Oct 20, 16:00 – 16:25 (15:00 – 15:25 London)');
    expect(plain(formatInvitationSchedule(summary, formatIn('America/New_York', true))))
      .toBe('Tue, Oct 20, 10:00 – 10:25 AM (3:00 – 3:25 PM London)');
  });

  it('shows no zone for an invite on the viewer clock (pim-23)', () => {
    const berlin = formatEventSummary({ title: 'Sprint planning', start: '2026-11-05T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT1H30M' });
    expect(plain(formatInvitationSchedule(berlin, formatIn('Europe/Berlin')))).toBe('Thu, Nov 5, 10:00 – 11:30');
    // Another zone with the same clock that day says nothing either.
    expect(plain(formatInvitationSchedule(berlin, formatIn('Europe/Paris')))).toBe('Thu, Nov 5, 10:00 – 11:30');
  });

  it('gives the event zone its date when its day there is another (pim-23)', () => {
    const tokyo = formatEventSummary({ start: '2026-11-06T08:00:00', timeZone: 'Asia/Tokyo', duration: 'PT1H' });
    expect(plain(formatInvitationSchedule(tokyo, formatIn('Europe/Berlin'))))
      .toBe('Fri, Nov 6, 00:00 – 01:00 (08:00 – 09:00 Tokyo)');
    expect(plain(formatInvitationSchedule(tokyo, formatIn('America/New_York'))))
      .toBe('Thu, Nov 5, 18:00 – 19:00 (Fri, Nov 6, 08:00 – 09:00 Tokyo)');
  });

  it('treats a UTC start as UTC', () => {
    const summary = formatEventSummary({ start: '2026-10-20T14:00:00', timeZone: 'Etc/UTC', duration: 'PT1H' });
    expect(summary.start).toBe('2026-10-20T14:00:00.000Z');
    expect(summary.end).toBe('2026-10-20T15:00:00.000Z');
  });

  it('keeps nominal days in the event zone across a DST change', () => {
    // Oct 25 2026 is the end of BST: 15:00 the next day is 15:00 GMT.
    const summary = formatEventSummary({ start: '2026-10-24T15:00:00', timeZone: 'Europe/London', duration: 'P1DT1H' });
    expect(summary.start).toBe('2026-10-24T14:00:00.000Z');
    expect(summary.end).toBe('2026-10-25T16:00:00.000Z');
  });

  it('shows floating times as the same wall clock everywhere, without a zone label', () => {
    const summary = formatEventSummary({ start: '2026-10-20T15:00:00', timeZone: null, duration: 'PT30M' });
    expect(summary.isFloating).toBe(true);
    expect(plain(formatInvitationSchedule(summary, formatIn('Asia/Tokyo'))))
      .toBe('Tue, Oct 20, 15:00 – 15:30');
  });

  it('does not shift all-day dates in zones west or east of UTC', () => {
    const oneDay = formatEventSummary({ start: '2026-03-16T00:00:00', duration: 'P1D', showWithoutTime: true, timeZone: 'Europe/London' });
    expect(formatInvitationSchedule(oneDay, formatIn('America/Los_Angeles'))).toBe('Mon, Mar 16');
    expect(formatInvitationSchedule(oneDay, formatIn('Pacific/Auckland'))).toBe('Mon, Mar 16');

    const threeDays = formatEventSummary({
      start: '2026-03-16T00:00:00',
      showWithoutTime: true,
      utcStart: '2026-03-16T00:00:00Z',
      utcEnd: '2026-03-19T00:00:00Z',
    });
    expect(plain(formatInvitationSchedule(threeDays, formatIn('America/Los_Angeles')))).toBe('Mon, Mar 16 – Wed, Mar 18');
  });

  it('shows only the start for a zero-duration event', () => {
    const summary = formatEventSummary({
      ...londonInvite,
      duration: 'PT0S',
      utcStart: '2026-10-20T14:00:00Z',
      utcEnd: '2026-10-20T14:00:00Z',
    });
    expect(plain(formatInvitationSchedule(summary, formatIn('Europe/Warsaw'))))
      .toBe('Tue, Oct 20, 16:00 (15:00 London)');
  });

  it('still prefers the server utcStart/utcEnd when present', () => {
    const summary = formatEventSummary({
      ...londonInvite,
      utcStart: '2026-10-20T14:00:00Z',
      utcEnd: '2026-10-20T14:25:00Z',
    });
    expect(plain(formatInvitationSchedule(summary, formatIn('UTC'))))
      .toBe('Tue, Oct 20, 14:00 – 14:25 (15:00 – 15:25 London)');
  });
});
