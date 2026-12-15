import { describe, expect, it } from 'vitest';
import { correctedRecipientDomain } from '../recipient-domain-typos';

describe('correctedRecipientDomain', () => {
  it('corrects a misspelt provider domain and keeps the local part as typed', () => {
    expect(correctedRecipientDomain('Ann.Lee@gmial.com')).toBe('Ann.Lee@gmail.com');
    expect(correctedRecipientDomain('bob@HOTMIAL.COM')).toBe('bob@hotmail.com');
    expect(correctedRecipientDomain('carl@gmail.con')).toBe('carl@gmail.com');
    expect(correctedRecipientDomain('dora@tonline.de')).toBe('dora@t-online.de');
  });

  it('leaves correct and unknown domains alone', () => {
    expect(correctedRecipientDomain('ann@gmail.com')).toBeNull();
    expect(correctedRecipientDomain('ann@example.org')).toBeNull();
    expect(correctedRecipientDomain('not an address')).toBeNull();
    expect(correctedRecipientDomain('@gmial.com')).toBeNull();
  });
});
