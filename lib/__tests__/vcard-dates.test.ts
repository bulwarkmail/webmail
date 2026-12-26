import { describe, expect, it } from 'vitest';
import { stringToPartialDate } from '@/components/contacts/contact-form-model';
import type { PartialDate } from '@/lib/jmap/types';
import { anniversaryDateToString, anniversaryDateToVcardString } from '../vcard/dates';

describe('an anniversary as text', () => {
  it.each<[PartialDate, string, string]>([
    [{ year: 985, month: 4, day: 2 }, '0985-04-02', '09850402'],
    [{ month: 4, day: 12 }, '--04-12', '--0412'],
    [{ year: 1985, month: 4 }, '1985-04', '1985-04'],
    [{ year: 1985 }, '1985', '1985'],
    [{ month: 4 }, '--04', '--04'],
    [{ day: 12 }, '---12', '---12'],
  ])('%j reads %s in the form, which takes it back, and %s in a vCard', (date, form, vcard) => {
    expect(anniversaryDateToString(date)).toBe(form);
    expect(stringToPartialDate(form)).toEqual(date);
    expect(anniversaryDateToVcardString(date)).toBe(vcard);
  });

  it('is empty for a date with nothing in it', () => {
    expect(anniversaryDateToString({})).toBe('');
  });
});
