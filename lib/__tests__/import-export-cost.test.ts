/**
 * Files a user imports and mail that is exported, sorted or answered: the
 * work grows in step with the input (helpers/linear-time.ts).
 */
import { describe, expect, it } from 'vitest';
import { expectLinear } from './helpers/linear-time';
import { MAX_VALUES_PER_KIND } from '../contacts/value-list';
import { csvToContacts, matchColumns, readCsv } from '../contacts/csv-import';
import { dateFromHeaderBlock } from '../eml-import';
import { stripSubjectPrefixes } from '../filters/quick-rules';
import { htmlToPlainText } from '../html-to-text';
import { mboxEntry } from '../mail-export/mbox-writer';
import { sanitizeDisplayName, splitMailbox } from '../rfc5322-mailbox';
import { baseSubject as storedSubject } from '../store/mail/records';
import { parseVCard } from '../vcard/parse';
import { baseSubject as noteSubject } from '@/stores/team-mailbox-store';

const card = (lines: string) => `BEGIN:VCARD\nVERSION:4.0\nFN:Ann\n${lines}END:VCARD\n`;
const lines = (n: number, line: (i: number) => string) => Array.from({ length: n }, (_, i) => `${line(i)}\n`).join('');
const spaces = (n: number) => ' '.repeat(n);

describe('importing contacts', () => {
  it('reads a card with thousands of lines of one kind', () => {
    for (const line of [
      (i: number) => `EMAIL:a${i}@b.example`,
      (i: number) => `TEL:+49 ${i}`,
      (i: number) => `ADR:;;Street ${i};City;;1;DE`,
      (i: number) => `IMPP:xmpp:${i}`,
      (i: number) => `NOTE:${i}`,
      () => 'X-ABDATE:2020-01-02',
    ]) {
      expectLinear(line(0), (n) => parseVCard(card(lines(n, line))), 4_000);
    }
    expectLinear('soft line breaks', (n) => parseVCard(card(`NOTE;ENCODING=QUOTED-PRINTABLE:${'a=\n'.repeat(n)}b\n`)), 20_000);
  }, 120_000);

  it('keeps the first values of a kind and the rest of the card', () => {
    const [ann, bob] = parseVCard(card(`${lines(MAX_VALUES_PER_KIND + 5, (i) => `EMAIL:a${i}@b.example`)}TEL:+1\n`) + card('EMAIL:bob@b.example\n'));
    const addresses = Object.values(ann.emails ?? {}).map((email) => email.address);
    expect(addresses).toHaveLength(MAX_VALUES_PER_KIND);
    expect(addresses.at(-1)).toBe(`a${MAX_VALUES_PER_KIND - 1}@b.example`);
    expect(Object.values(ann.phones ?? {})).toHaveLength(1);
    expect(Object.values(bob.emails ?? {})).toHaveLength(1);
  });

  it('keeps every member of a group', () => {
    const [group] = parseVCard(card(`KIND:group\n${lines(1200, (i) => `MEMBER:urn:uuid:${i}`)}`));
    expect(Object.keys(group.members ?? {})).toHaveLength(1200);
  });

  it('reads a table cell with thousands of values', () => {
    const table = (cell: string) => readCsv(`First Name,E-mail 1 - Value\nAnn,${cell}\n`);
    expectLinear('values in a cell', (n) => {
      const csv = table(Array.from({ length: n }, (_, i) => `a${i}@b.example`).join(' ::: '));
      csvToContacts(csv, matchColumns(csv));
    }, 4_000);
    expectLinear('blanks in a cell', (n) => {
      const csv = table(`a${spaces(n)}b`);
      csvToContacts(csv, matchColumns(csv));
    }, 20_000);
  }, 120_000);
});

describe('importing and exporting messages', () => {
  it('reads the date of a message', () => {
    expectLinear('open comments', (n) => dateFromHeaderBlock(`Date: ${'('.repeat(n)}\r\n\r\n`), 16_000);
    expect(dateFromHeaderBlock('Subject: x\r\nDate: Tue, 05 May 2020 10:11:12 +0200\r\n (Central European Summer Time, written out)\r\n\r\n'))
      .toBe('2020-05-05T08:11:12Z');
  });

  it('writes a message whose header lines have no colon', () => {
    const encoder = new TextEncoder();
    expectLinear('lines without a colon', (n) => mboxEntry(encoder.encode('a\n'.repeat(n)), {}, undefined), 20_000);
  });
});

describe('subjects and names of a message', () => {
  it('takes the prefixes off a subject', () => {
    for (const [label, strip] of [['rules', stripSubjectPrefixes], ['offline store', storedSubject], ['team notes', noteSubject]] as const) {
      expectLinear(`${label}, blanks`, (n) => strip(`re${spaces(n)}x`), 20_000);
      expectLinear(`${label}, many prefixes`, (n) => strip('Re: '.repeat(n / 4)), 20_000);
      expect(strip(' Re: FWD [2] : AW:Offer: re 5 ').toLowerCase(), label).toBe('offer: re 5');
    }
  }, 120_000);

  it('reads a display name', () => {
    expectLinear('blanks in a name', (n) => sanitizeDisplayName(`a${spaces(n)}b`), 20_000);
    expectLinear('blanks behind a bracket', (n) => splitMailbox(`a <${spaces(n)}>x`), 20_000);
  });
});

describe('the text part of a reply', () => {
  const text = (html: string) => htmlToPlainText(html, { mailMarkup: true });

  it('numbers a long list', () => {
    expectLinear('list items', (n) => text(`<ol>${'<li>x</li>'.repeat(n)}</ol>`), 1_000);
    expectLinear('line breaks, then empty blocks', (n) => text(`a${'<br>'.repeat(n)}${'<div></div>'.repeat(n)}`), 2_000);
    expectLinear('blanks in a link', (n) => text(`<a href="https://a.example/${spaces(n)}x">y</a>`), 20_000);
  }, 120_000);

  it('gives each item its number in its own list', () => {
    expect(text('<ol start="3"><li>a<ol><li>b</li><li>c</li></ol></li><li>d</li></ol><ol><li>e</li></ol>'))
      .toBe('3. a\n1. b\n2. c\n4. d\n1. e');
  });
});
