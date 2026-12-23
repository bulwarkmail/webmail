import { describe, expect, it } from 'vitest';
import { senderCheckFailed, senderInDoubt } from '../sender-doubt';
import { parseAuthenticationResults } from '../email-headers';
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

  // The header as mail-auth writes it: 0.8 to 0.13 in Stalwart 0.16, 0.14 and later from 1.0 on.
  describe('in the header Stalwart writes', () => {
    const spfNone = (of: string) => `spf=none (mx.example.org: no SPF records found for ${of}) smtp.mailfrom=${of}`;
    const helo = 'spf=pass (mx.example.org: domain of postmaster@host.example designates 192.0.2.9 as permitted sender) smtp.helo=host.example';
    const broken = 'dkim=neutral (body hash did not verify) header.d=shop.example header.s=s1 header.b=AAAAAAAA';
    const failed = (...parts: string[]) => senderCheckFailed(mail(parseAuthenticationResults(['mx.example.org', ...parts].join(';\r\n\t'))));

    it.each<[string, string[]]>([
      ['nothing passes against p=reject, 0.16', [helo, spfNone('x@nosuch.shop.example'), 'dmarc=none header.from=shop.example policy.dmarc=reject']],
      ['nothing passes against p=reject, 1.0', [helo, spfNone('x@nosuch.shop.example'), 'dmarc=fail (policy not aligned) header.from=shop.example policy.dmarc=reject']],
      ['nothing passes against p=quarantine', [spfNone('x@shop.example'), 'dmarc=none header.from=shop.example policy.dmarc=quarantine']],
      ['a signature that says nothing against p=reject', [broken, spfNone('x@shop.example'), 'dmarc=none header.from=shop.example policy.dmarc=reject']],
      ['only the HELO name passes', [helo, 'dmarc=none header.from=shop.example policy.dmarc=none']],
      ['no SPF result at all against p=reject', ['dmarc=none header.from=shop.example policy.dmarc=reject']],
      ['only another domain passes against p=reject', ['spf=pass smtp.mailfrom=x@service.example', 'dmarc=fail (policy not aligned) header.from=shop.example policy.dmarc=reject']],
    ])('counts when %s', (_name, parts) => expect(failed(...parts)).toBe(true));

    it.each<[string, string[]]>([
      ['a small sender without any record', [helo, spfNone('info@shop.example'), 'dmarc=none header.from=shop.example policy.dmarc=none']],
      ['a small sender whose bounces go to a subdomain', [spfNone('bounce@mail.shop.example'), 'dmarc=none header.from=shop.example policy.dmarc=none']],
      ['a newsletter service that signs with its own name', ['dkim=pass header.d=service.example header.s=s1 header.b=AAAAAAAA', 'spf=pass smtp.mailfrom=b@service.example', 'dmarc=none header.from=shop.example policy.dmarc=none']],
      ['an aligned pass under p=reject', ['spf=pass smtp.mailfrom=info@shop.example', 'dmarc=pass header.from=shop.example policy.dmarc=reject']],
      ['a server that checks no DMARC', [spfNone('info@shop.example')]],
      ['a policy that stands in a comment only', [spfNone('info@shop.example'), 'dmarc=none (p=reject dis=none) header.from=shop.example']],
    ])('leaves %s', (_name, parts) => expect(failed(...parts)).toBe(false));
  });
});
