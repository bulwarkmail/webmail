import { describe, expect, it } from 'vitest';
import { PROVIDERS, correctedRecipientDomain } from '../recipient-domain-typos';

/**
 * Domains that take mail in their own right, near the ones PROVIDERS corrects.
 */
const REAL_PROVIDER_DOMAINS: readonly string[] = [
  'gmail.com', 'googlemail.com', 'hotmail.com', 'hotmail.co.uk', 'hotmail.de', 'hotmail.fr',
  'outlook.com', 'outlook.co', 'outlook.de', 'outlook.fr', 'live.com', 'live.de', 'live.co.uk', 'msn.com',
  'yahoo.com', 'yahoo.co.uk', 'yahoo.co.jp', 'yahoo.de', 'ymail.com', 'icloud.com', 'me.com', 'mac.com',
  'aol.com', 'aol.de', 'gmx.de', 'gmx.net', 'gmx.com', 'gmx.at', 'gmx.ch', 'web.de', 't-online.de',
  'mail.com', 'mail.de', 'proton.me', 'protonmail.com', 'posteo.de', 'mailbox.org', 'freenet.de',
];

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

describe('the typo list', () => {
  it('never corrects a domain that takes mail in its own right', () => {
    const typos = Object.values(PROVIDERS).flat();
    expect(typos.filter((typo) => REAL_PROVIDER_DOMAINS.includes(typo))).toEqual([]);
    expect(correctedRecipientDomain('lee@outlook.co')).toBeNull();
  });

  it('corrects only to real provider domains', () => {
    expect(Object.keys(PROVIDERS).filter((domain) => !REAL_PROVIDER_DOMAINS.includes(domain))).toEqual([]);
  });
});
