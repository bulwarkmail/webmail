import { describe, expect, it } from 'vitest';
import { senderCheckFailed, senderInDoubt } from '../sender-doubt';
import type { Email } from '../jmap/types';

const mail = (authenticationResults: unknown, keywords = {}) => ({ from: [{ email: 'news@shop.example' }], authenticationResults, keywords }) as unknown as Email;
const spf = (result: string, domain?: string) => ({ result, domain });
const dkim = (result: string, domain?: string) => ({ result, domain });
const none = { result: 'none' };

describe('a check that speaks against the From address', () => {
  it.each<[string, unknown]>([
    ['DMARC fails', { spf: spf('pass', 'other.example'), dmarc: { result: 'fail' } }],
    ['SPF fails and nothing is signed', { spf: spf('fail', 'shop.example'), dmarc: none }],
    ['SPF says "probably not" and nothing passes', { spf: spf('softfail', 'shop.example'), dmarc: none }],
    ['the signature is broken and nothing passes', { spf: spf('none', 'shop.example'), dkim: dkim('fail', 'shop.example'), dmarc: none }],
    ['nothing passes and the envelope is of another domain', { spf: spf('none', 'other.example'), dmarc: none }],
    ['nothing passes and there is only a HELO name', { spf: { ...spf('pass', 'host.example'), all: [{ ...spf('pass', 'host.example'), identity: 'helo' }] }, dmarc: none }],
  ])('%s', (_name, results) => expect(senderCheckFailed(mail(results))).toBe(true));

  it.each<[string, unknown]>([
    ['an aligned pass', { spf: spf('pass', 'shop.example'), dmarc: { result: 'pass' } }],
    ['a pass of the newsletter service', { spf: spf('pass', 'service.example'), dkim: dkim('pass', 'service.example'), dmarc: none }],
    ['a signature by another domain, also when the forwarder isn\'t in SPF', { spf: spf('fail', 'shop.example'), dkim: dkim('pass', 'service.example'), dmarc: none }],
    ['no SPF and no DKIM', { spf: spf('none', 'shop.example'), dmarc: none }],
    ['SPF that says nothing or can\'t be read', { spf: spf('neutral', 'mail.shop.example'), dmarc: none }],
    ['an SPF lookup that didn\'t work', { spf: spf('temperror', 'shop.example'), dmarc: none }],
    ['a server that names no domain', { spf: spf('none'), dkim: none }],
    ['no results', undefined],
  ])('is not %s', (_name, results) => expect(senderCheckFailed(mail(results))).toBe(false));

  it('is nothing in an imported file, and less than what the reader warns about', () => {
    expect(senderCheckFailed(mail({ dmarc: { result: 'fail' } }, { $imported: true }))).toBe(false);
    expect(senderInDoubt(mail({ spf: spf('none', 'shop.example'), dmarc: none }))).toBe(true);
  });
});
