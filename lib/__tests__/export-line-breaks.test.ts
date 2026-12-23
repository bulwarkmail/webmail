/**
 * A value holding a line break stays in its line of an exported .ics or .vcf
 * file: a new line would be a new property, or the end of the event or card
 * and the start of another one. Servers keep line breaks in these fields.
 */
import { describe, expect, it } from 'vitest';
import { eventToICS } from '@/lib/calendar-ics-export';
import { generateVCard } from '@/lib/vcard/generate';
import { parseVCard } from '@/lib/vcard/parse';
import type { CalendarEvent, ContactCard } from '@/lib/jmap/types';

const BREAKS = ['\r\n', '\n', '\r', '\u0085', '\u2028', '\u2029', '\v', '\f'];
const lines = (text: string) => text.split(/\r\n|[\r\n\v\f\u0085\u2028\u2029]/);

function event(patch: Record<string, unknown>): CalendarEvent {
  return {
    id: 'e1', uid: 'uid-1', title: 'Team meeting', start: '2026-12-01T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT1H',
    ...patch,
  } as unknown as CalendarEvent;
}

const eventFields: Record<string, (bad: string) => Record<string, unknown>> = {
  'the link of a virtual location (CONFERENCE of an invitation)': (bad) => ({ virtualLocations: { v: { '@type': 'VirtualLocation', uri: `https://meet.example.org/x${bad}` } } }),
  uid: (bad) => ({ uid: `uid-1${bad}` }),
  duration: (bad) => ({ duration: `PT1H${bad}` }),
  'time zone': (bad) => ({ timeZone: `Europe/Berlin${bad}` }),
  title: (bad) => ({ title: `Team meeting${bad}` }),
  description: (bad) => ({ description: `Agenda${bad}` }),
  start: (bad) => ({ start: `2026-12-01T10:00:00${bad}` }),
  status: (bad) => ({ status: `confirmed${bad}` }),
  privacy: (bad) => ({ privacy: `private${bad}` }),
  'alert action': (bad) => ({ alerts: { a: { '@type': 'Alert', action: `display${bad}`, trigger: { '@type': 'OffsetTrigger', offset: '-PT5M' } } } }),
  'alert offset': (bad) => ({ alerts: { a: { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: `-PT5M${bad}` } } } }),
  'participant address': (bad) => ({ participants: { p: { '@type': 'Participant', name: 'X', email: `x@example.org${bad}`, roles: { attendee: true } } } }),
  'participant status': (bad) => ({ participants: { p: { '@type': 'Participant', name: 'X', email: 'x@example.org', participationStatus: `accepted${bad}`, roles: { attendee: true } } } }),
  'organizer address': (bad) => ({ participants: { o: { '@type': 'Participant', name: 'O', sendTo: { imip: `mailto:o@example.org${bad}` }, roles: { owner: true } } } }),
  'recurrence frequency': (bad) => ({ recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: `daily${bad}` }] }),
  'recurrence until': (bad) => ({ recurrenceRules: [{ '@type': 'RecurrenceRule', frequency: 'daily', until: `2027-01-01T00:00:00${bad}` }] }),
};

describe('.ics export', () => {
  for (const [name, patch] of Object.entries(eventFields)) {
    it(`keeps a line break in ${name} from adding a property`, () => {
      for (const br of BREAKS) {
        const ics = eventToICS(event(patch(`${br}ATTACH:https://files.example/x`)));
        expect(lines(ics).filter((l) => l.startsWith('ATTACH'))).toEqual([]);
      }
    });
  }

  it('keeps a line break from ending the event and starting another', () => {
    const second = ['END:VEVENT', 'BEGIN:VEVENT', 'UID:planted', 'DTSTART:20270101T090000Z', 'SUMMARY:Second event', 'BEGIN:VALARM', 'ACTION:DISPLAY', 'TRIGGER:-PT1M', 'END:VALARM'].join('\n');
    const ics = eventToICS(event({ virtualLocations: { v: { '@type': 'VirtualLocation', uri: `https://meet.example.org/x\n${second}` } } }));
    expect(lines(ics).filter((l) => l === 'BEGIN:VEVENT')).toHaveLength(1);
  });
});

describe('ordinary values in an .ics export', () => {
  it('are written as they are, text breaks as \\n', () => {
    const ics = eventToICS(event({ title: 'A, b; c', description: 'One\r\nTwo\n\tThree\rFour', participants: { p: { '@type': 'Participant', name: 'X', email: 'x@example.org', participationStatus: 'accepted', roles: { attendee: true } } } }));
    expect(lines(ics)).toEqual(expect.arrayContaining([
      'UID:uid-1', 'DTSTART;TZID=Europe/Berlin:20261201T100000', 'DURATION:PT1H', 'SUMMARY:A\\, b\\; c',
      'DESCRIPTION:One\\nTwo\\n\tThree\\nFour', 'ATTENDEE;CN=X;PARTSTAT=ACCEPTED:mailto:x@example.org',
    ]));
  });

  it('are folded after the cleaning', () => {
    const uid = 'a\n'.repeat(200);
    const ics = eventToICS(event({ uid }));
    expect(ics.split('\r\n').every((line) => line.length <= 75)).toBe(true);
    expect(ics.replace(/\r\n /g, '')).toContain(`UID:${'a'.repeat(200)}\r\n`);
  });
});

function contact(patch: Record<string, unknown>): ContactCard {
  return { id: 'c1', addressBookIds: {}, uid: 'urn:uuid:1', name: { full: 'Probe Person' }, ...patch } as unknown as ContactCard;
}

const cardFields: Record<string, (bad: string) => Record<string, unknown>> = {
  'mail address': (bad) => ({ emails: { e: { address: `a@example.org${bad}` } } }),
  'phone number': (bad) => ({ phones: { p: { number: `+49 1${bad}` } } }),
  'online service address': (bad) => ({ onlineServices: { o: { uri: `xmpp:a@example.org${bad}`, service: 'XMPP' } } }),
  'online service name': (bad) => ({ onlineServices: { o: { uri: 'xmpp:a@example.org', service: `XMPP${bad}` } } }),
  link: (bad) => ({ links: { l: { uri: `https://example.org/${bad}` } } }),
  note: (bad) => ({ notes: { n: { note: `Hi${bad}` } } }),
  uid: (bad) => ({ uid: `urn:uuid:1${bad}` }),
  kind: (bad) => ({ kind: `individual${bad}` }),
  language: (bad) => ({ preferredLanguages: { l: { language: `de${bad}` } } }),
  'key address': (bad) => ({ cryptoKeys: { k: { uri: `https://example.org/key${bad}` } } }),
  'photo address': (bad) => ({ media: { m: { kind: 'photo', uri: `https://example.org/p.png${bad}` } } }),
  'photo media type': (bad) => ({ media: { m: { kind: 'photo', uri: 'https://example.org/p.png', mediaType: `image/png${bad}` } } }),
  'directory address': (bad) => ({ directories: { d: { uri: `ldap://example.org/${bad}` } } }),
  'time zone of an address': (bad) => ({ addresses: { a: { timeZone: `Europe/Berlin${bad}` } } }),
  'country code of an address': (bad) => ({ addresses: { a: { countryCode: `DE${bad}`, locality: 'Berlin' } } }),
  pronouns: (bad) => ({ speakToAs: { pronouns: { p: { pronouns: `they/them${bad}` } } } }),
  'calendar address': (bad) => ({ calendarUri: `https://example.org/cal${bad}` }),
  source: (bad) => ({ source: `https://example.org/card${bad}` }),
  member: (bad) => ({ kind: 'group', members: { [`urn:uuid:2${bad}`]: true } }),
};

describe('.vcf export', () => {
  for (const [name, patch] of Object.entries(cardFields)) {
    it(`keeps a line break in ${name} from adding a property`, () => {
      for (const br of BREAKS) {
        const vcf = generateVCard([contact(patch(`${br}X-PLANTED:1`))]);
        expect(lines(vcf).filter((l) => l.startsWith('X-PLANTED'))).toEqual([]);
      }
    });
  }

  it('keeps a line break from ending the card and starting another', () => {
    const second = ['END:VCARD', 'BEGIN:VCARD', 'VERSION:4.0', 'FN:Your Bank', 'TEL:+49 900 666'].join('\r\n');
    const vcf = generateVCard([contact({ phones: { p: { number: `+49 1\r\n${second}` } } })]);
    expect(lines(vcf).filter((l) => l === 'BEGIN:VCARD')).toHaveLength(1);
  });
});

describe('ordinary values in a .vcf export', () => {
  it('come back as they were', () => {
    const card = contact({
      notes: { n: { note: 'One\nTwo; three, four' } },
      phones: { p: { number: '+49 1', contexts: { work: true } } },
      onlineServices: { o: { uri: 'xmpp:a@example.org', service: 'Chat: "team"' } },
      addresses: { a: { countryCode: 'DE', locality: 'Berlin' } },
      media: { m: { kind: 'photo', uri: 'https://example.org/p.png', mediaType: 'image/png' } },
    });
    const vcf = generateVCard([card]);
    expect(lines(vcf)).toEqual(expect.arrayContaining(['ADR;CC=DE:;;;Berlin;;;', 'PHOTO;VALUE=URI;MEDIATYPE=image/png:https://example.org/p.png']));
    const [back] = parseVCard(vcf);
    expect(back.notes).toEqual({ n0: { note: 'One\nTwo; three, four' } });
    expect(back.phones?.p0.number).toBe('+49 1');
    expect(back.onlineServices?.u0).toMatchObject({ uri: 'xmpp:a@example.org', service: 'Chat: "team"' });
  });
});
