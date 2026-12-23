/**
 * Words every JavaScript object knows ("constructor") are ordinary text in a
 * file or an address: a table looked up by such a word has no entry for it.
 */
import { describe, expect, it } from 'vitest';
import { csvToContacts, matchColumns, readCsv } from '../contacts/csv-import';
import { correctedRecipientDomain } from '../outgoing/recipient-domain-typos';
import { orderStatus, reservationStatus } from '../structured-mail/values';
import { parseVCard } from '../vcard/parse';

const WORDS = ['constructor', 'toString', '__proto__', 'hasOwnProperty'];

describe('words that every object knows', () => {
  it('are unknown properties, types and labels in a vCard', () => {
    for (const word of WORDS) {
      const [bob, ann] = parseVCard([
        'BEGIN:VCARD', 'FN:Bob', `${word}:x`, `${word}:y`, `TEL;TYPE=${word}:+1`, `HOBBY;LEVEL=${word}:chess`, `GENDER:${word}`,
        `X-ANDROID-CUSTOM:vnd.android.cursor.item/relation;Eve;${word}`,
        `X-ANDROID-CUSTOM:vnd.android.cursor.item/contact_event;2020-01-02;${word}`,
        `item1.X-ABRELATEDNAMES:Kim`, `item1.X-ABLABEL:${word}`, 'END:VCARD', 'BEGIN:VCARD', 'FN:Ann', 'END:VCARD',
      ].join('\n'));
      expect(ann.name?.full, word).toBe('Ann');
      expect(bob.phones, word).toEqual({ p0: expect.objectContaining({ number: '+1', features: undefined }) });
      expect(bob.personalInfo, word).toEqual({ i0: { kind: 'hobby', value: 'chess', level: undefined } });
      expect(bob.relatedTo, word).toEqual({ Eve: { relation: undefined }, Kim: { relation: undefined } });
      expect(Object.values(bob.anniversaries ?? {}).map((entry) => entry.kind), word).toEqual(['other']);
      expect(typeof bob.speakToAs?.grammaticalGender, word).toBe('string');
    }
  });

  it('are columns nobody knows in a contacts table', () => {
    for (const word of WORDS) {
      const table = readCsv(`First Name,${word},E-mail 1 - ${word},E-mail 1 - Value\nAnn,1,2,ann@a.example\n`);
      const columns = matchColumns(table);
      expect(columns.map((column) => column.target), word).toEqual(['name.given', 'skip', 'skip', 'email']);
      expect(csvToContacts(table, columns), word).toHaveLength(1);
    }
  });

  it('are no misspelt domain and no status', () => {
    for (const word of WORDS) {
      expect(correctedRecipientDomain(`a@${word}`), word).toBeNull();
      expect(reservationStatus(`https://schema.org/${word}`), word).toBeUndefined();
      expect(orderStatus(word), word).toBeUndefined();
    }
  });
});
