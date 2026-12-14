import { describe, expect, it } from 'vitest';
import type { ContactCard } from '@/lib/jmap/types';
import { generateVCard } from '../vcard/generate';

// Every kind of property the export writes, in the order it writes them.
const card = {
  id: 'c1',
  addressBookIds: {},
  uid: 'urn:uuid:0b6d',
  kind: 'individual',
  updated: '2025-07-28T12:17:00Z',
  created: '2024-01-02T03:04:05Z',
  name: { components: [{ kind: 'given', value: 'Anna' }, { kind: 'surname', value: 'Berg' }, { kind: 'surname2', value: 'Lund' }], isOrdered: true },
  nicknames: { n0: { name: 'Annie' } },
  emails: { e0: { address: 'anna@example.org', contexts: { work: true }, pref: 1 } },
  phones: { p0: { number: '+49 30 1234', contexts: { private: true }, features: { mobile: true }, pref: 2 } },
  organizations: { o0: { name: 'Example; Inc', units: [{ name: 'R&D' }] } },
  titles: { t0: { name: 'Lead', kind: 'title' }, t1: { name: 'Mentor', kind: 'role' } },
  addresses: { a0: { street: 'Main St 1', locality: 'Berlin', postcode: '10115', country: 'Germany', countryCode: 'DE', contexts: { work: true }, coordinates: '52.52;13.40', timeZone: 'Europe/Berlin' } },
  anniversaries: {
    a0: { kind: 'birth', date: { year: 1985, month: 4, day: 12 }, place: { fullAddress: 'Hamburg' } },
    a1: { kind: 'other', date: { month: 6, day: 1 } },
  },
  onlineServices: {
    u0: { uri: 'xmpp:anna@example.org', service: 'Jabber', contexts: { private: true } },
    u1: { uri: 'https://anna.example.org', contexts: { work: true }, pref: 1 },
  },
  keywords: { Friends: true },
  preferredLanguages: { l0: { language: 'de', pref: 1 } },
  relatedTo: { 'Ben Berg': { relation: { spouse: true } } },
  cryptoKeys: { k0: { uri: 'https://example.org/anna.asc', mediaType: 'application/pgp-keys', contexts: { work: true } } },
  personalInfo: { i0: { kind: 'expertise', value: 'Climbing', level: 'high' } },
  directories: { d0: { uri: 'ldap://example.org', kind: 'directory' } },
  links: { l0: { uri: 'mailto:contact@example.org', kind: 'contact', pref: 1 } },
  notes: { n0: { note: 'Line one\nline two' } },
  media: { m0: { kind: 'photo', uri: 'data:image/png;base64,iVBO' }, m1: { kind: 'logo', uri: 'https://example.org/logo.svg', mediaType: 'image/svg+xml' } },
  speakToAs: { grammaticalGender: 'feminine', pronouns: { p0: { pronouns: 'she/her' } } },
  calendarUri: 'https://example.org/cal',
  schedulingUri: 'mailto:anna@example.org',
  freeBusyUri: 'https://example.org/fb',
  source: 'https://example.org/anna.vcf',
} as unknown as ContactCard;

// A group: MEMBER lines go after its notes and before its media.
const group = {
  id: 'g1',
  addressBookIds: {},
  uid: 'urn:uuid:9f2a',
  kind: 'group',
  name: { full: 'Climbing club' },
  notes: { n0: { note: 'Tuesdays' } },
  members: { 'urn:uuid:0b6d': true, 'c7e1': true, gone: false },
  media: { m0: { kind: 'photo', uri: 'data:image/png;base64,iVBO' } },
} as unknown as ContactCard;

describe('vCard export', () => {
  it('writes the members of a group between its notes and its media', () => {
    expect(generateVCard([group]).split('\r\n')).toMatchInlineSnapshot(`
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
        "UID:urn:uuid:9f2a",
        "KIND:group",
        "N:;;;;",
        "FN:Climbing club",
        "NOTE:Tuesdays",
        "MEMBER:urn:uuid:0b6d",
        "MEMBER:urn:uuid:c7e1",
        "PHOTO:data:image/png;base64,iVBO",
        "END:VCARD",
        "",
      ]
    `);
  });

  it('writes every property in a fixed order', () => {
    expect(generateVCard([card]).split('\r\n')).toMatchInlineSnapshot(`
      [
        "BEGIN:VCARD",
        "VERSION:4.0",
        "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
        "UID:urn:uuid:0b6d",
        "KIND:individual",
        "REV:20250728T121700Z",
        "N:Berg;Anna;;;",
        "FN:Anna Berg",
        "X-MAIDENNAME:Lund",
        "NICKNAME:Annie",
        "EMAIL;TYPE=WORK;PREF=1:anna@example.org",
        "TEL;TYPE=HOME,CELL;PREF=2:+49 30 1234",
        "ORG:Example\\; Inc;R&D",
        "TITLE:Lead",
        "ROLE:Mentor",
        "ADR;TYPE=WORK;CC=DE:;;Main St 1;Berlin;;10115;Germany",
        "BDAY:19850412",
        "BIRTHPLACE:Hamburg",
        "X-ABDATE:--0601",
        "IMPP;X-SERVICE-TYPE=Jabber;TYPE=HOME:xmpp:anna@example.org",
        "URL;TYPE=WORK;PREF=1:https://anna.example.org",
        "CATEGORIES:Friends",
        "LANG;PREF=1:de",
        "RELATED;VALUE=text;TYPE=spouse:Ben Berg",
        "KEY;TYPE=WORK;MEDIATYPE=application/pgp-keys:https://example.org/anna.asc",
        "EXPERTISE;LEVEL=expert:Climbing",
        "ORG-DIRECTORY:ldap://example.org",
        "CONTACT-URI;PREF=1:mailto:contact@example.org",
        "NOTE:Line one\\nline two",
        "PHOTO:data:image/png;base64,iVBO",
        "LOGO;VALUE=URI;MEDIATYPE=image/svg+xml:https://example.org/logo.svg",
        "GEO:geo:52.52,13.40",
        "TZ:Europe/Berlin",
        "GENDER:F;she/her",
        "CALURI:https://example.org/cal",
        "CALADRURI:mailto:anna@example.org",
        "FBURL:https://example.org/fb",
        "SOURCE:https://example.org/anna.vcf",
        "CREATED:20240102T030405Z",
        "END:VCARD",
        "",
      ]
    `);
  });
});
