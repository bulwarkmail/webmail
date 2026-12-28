// @vitest-environment node
import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { X509Certificate } from 'node:crypto';
import path from 'node:path';
import { createBimiResolver } from '@/lib/bimi/lookup';
import { publicDomain } from '@/lib/security/public-domain';

const LOGO = '<svg version="1.2" baseProfile="tiny-ps" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><title>Brand</title><rect width="10" height="10" fill="#c00"/></svg>';
const fixtures = path.join(__dirname, 'fixtures', 'bimi');
const fixture = (name: string) => readFileSync(path.join(fixtures, `${name}.pem`), 'utf8');

function dnsError(code: string) {
  return Object.assign(new Error(code), { code });
}

/** A resolver over fake DNS records and URLs; unknown names are NXDOMAIN. */
function setup(records: Record<string, string[]>, urls: Record<string, string> = {}, now = Date.UTC(2026, 9, 29)) {
  const clock = { now };
  const resolveTxt = vi.fn(async (name: string) => {
    if (records[name]) return records[name].map((r) => [r]);
    throw dnsError('ENOTFOUND');
  });
  const fetchBytes = vi.fn(async (url: string) => (url in urls ? new Uint8Array(Buffer.from(urls[url])) : null));
  const resolver = createBimiResolver({
    resolveTxt,
    fetchBytes,
    roots: () => [new X509Certificate(fixture('root'))],
    now: () => clock.now,
  });
  return { resolver, resolveTxt, fetchBytes, clock };
}

describe('BIMI resolver', () => {
  it('shows a self-published logo when DMARC enforces', async () => {
    const { resolver } = setup(
      { '_dmarc.brand.org': ['v=DMARC1; p=reject'], 'default._bimi.brand.org': ['v=BIMI1; l=https://cdn.brand.org/logo.svg'] },
      { 'https://cdn.brand.org/logo.svg': LOGO },
    );
    const indicator = await resolver.resolve('brand.org');
    expect(indicator?.status).toBe('self-asserted');
    expect(indicator?.png.subarray(1, 4).toString()).toBe('PNG');
  });

  it('looks no further when DMARC does not enforce', async () => {
    const { resolver, fetchBytes, resolveTxt } = setup(
      { '_dmarc.brand.org': ['v=DMARC1; p=none'], 'default._bimi.brand.org': ['v=BIMI1; l=https://cdn.brand.org/logo.svg'] },
      { 'https://cdn.brand.org/logo.svg': LOGO },
    );
    expect(await resolver.resolve('brand.org')).toBeNull();
    expect(fetchBytes).not.toHaveBeenCalled();
    expect(resolveTxt).not.toHaveBeenCalledWith('default._bimi.brand.org');
  });

  it('falls back to the organizational domain for a subdomain that may be looked up itself', async () => {
    const { resolver, resolveTxt } = setup(
      { '_dmarc.brand.org': ['v=DMARC1; p=reject'], 'default._bimi.brand.org': ['v=BIMI1; l=https://cdn.brand.org/logo.svg'] },
      { 'https://cdn.brand.org/logo.svg': LOGO },
    );
    const indicator = await resolver.resolve('news.brand.org', { exact: true });
    expect([indicator?.status, indicator?.domain]).toEqual(['self-asserted', 'brand.org']);
    expect(resolveTxt).toHaveBeenCalledWith('default._bimi.news.brand.org');
  });

  it('shows the certificate\'s logo, not the l= one, when a valid VMC backs the record', async () => {
    const { resolver } = setup(
      { '_dmarc.brand.example': ['v=DMARC1; p=quarantine'], 'default._bimi.brand.example': ['v=BIMI1; l=https://cdn.brand.example/logo.svg; a=https://cdn.brand.example/vmc.pem'] },
      { 'https://cdn.brand.example/vmc.pem': `${fixture('leaf')}\n${fixture('intermediate')}` },
    );
    const indicator = await resolver.resolve('brand.example');
    expect(indicator?.status).toBe('verified');
    expect(indicator?.organization).toBe('Brand Example Ltd');
    // The certificate's logo is green (#0a6); the l= URL was never fetched.
    const sharp = (await import('sharp')).default;
    const { data } = await sharp(indicator!.png).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2]]).toEqual([0x00, 0xaa, 0x66]);
  });

  it('refuses the logo when the certificate does not validate, even with a valid l=', async () => {
    const { resolver } = setup(
      { '_dmarc.brand.org': ['v=DMARC1; p=reject'], 'default._bimi.brand.org': ['v=BIMI1; l=https://cdn.brand.org/logo.svg; a=https://cdn.brand.org/vmc.pem'] },
      // The test leaf names brand.example, not brand.org.
      { 'https://cdn.brand.org/logo.svg': LOGO, 'https://cdn.brand.org/vmc.pem': `${fixture('leaf')}\n${fixture('intermediate')}` },
    );
    expect(await resolver.resolve('brand.org')).toBeNull();
  });

  it('caches per domain and shares a lookup between concurrent callers', async () => {
    const { resolver, resolveTxt } = setup(
      { '_dmarc.brand.org': ['v=DMARC1; p=reject'], 'default._bimi.brand.org': ['v=BIMI1; l=https://cdn.brand.org/logo.svg'] },
      { 'https://cdn.brand.org/logo.svg': LOGO },
    );
    await Promise.all([resolver.resolve('brand.org'), resolver.resolve('Brand.org.')]);
    await resolver.resolve('brand.org');
    expect(resolveTxt.mock.calls.filter(([name]) => name === '_dmarc.brand.org')).toHaveLength(1);
  });

  it('asks again soon after a DNS failure instead of hiding the logo for hours', async () => {
    const { resolver, resolveTxt, clock } = setup({});
    resolveTxt.mockRejectedValueOnce(dnsError('ESERVFAIL'));
    expect(await resolver.resolve('brand.org')).toBeNull();
    const calls = resolveTxt.mock.calls.length;
    await resolver.resolve('brand.org');
    expect(resolveTxt.mock.calls.length).toBe(calls);
    clock.now += 11 * 60 * 1000;
    await resolver.resolve('brand.org');
    expect(resolveTxt.mock.calls.length).toBeGreaterThan(calls);
  });

  describe('for a name below an organisational domain', () => {
    const OTHER = LOGO.replace('#c00', '#00c');
    const brand = {
      '_dmarc.brand.org': ['v=DMARC1; p=reject'],
      'default._bimi.brand.org': ['v=BIMI1; l=https://cdn.brand.org/logo.svg'],
      'default._bimi.news.brand.org': ['v=BIMI1; l=https://cdn.brand.org/news.svg'],
    };
    const urls = { 'https://cdn.brand.org/logo.svg': LOGO, 'https://cdn.brand.org/news.svg': OTHER };
    const asked = (resolveTxt: ReturnType<typeof setup>['resolveTxt']) => resolveTxt.mock.calls.map(([name]) => name).sort();
    const ana = ['ana'], ben = ['ben'];
    const ask = async (resolver: ReturnType<typeof setup>['resolver'], domain: string, reach: { exact?: boolean; askers?: string[] }) =>
      (await resolver.answer(domain, undefined, false, undefined, reach)).indicator?.domain;

    it('asks the organisational domain alone, once for all names below it', async () => {
      const { resolver, resolveTxt } = setup(brand, urls);
      for (const name of ['r7f3.brand.org', 'r7f4.brand.org', 'a.b.brand.org', 'news.brand.org', 'brand.org']) {
        expect((await resolver.resolve(name))?.domain).toBe('brand.org');
      }
      expect(asked(resolveTxt)).toEqual(['_dmarc.brand.org', 'default._bimi.brand.org']);
    });

    it('asks the name itself once it may, and gives that answer to the same caller from then on', async () => {
      const { resolver, resolveTxt, clock } = setup(brand, urls);
      expect(await ask(resolver, 'news.brand.org', { askers: ana })).toBe('brand.org');
      expect(asked(resolveTxt).some((name) => name.includes('news'))).toBe(false);
      expect(await ask(resolver, 'news.brand.org', { exact: true, askers: ana })).toBe('news.brand.org');
      expect(asked(resolveTxt).filter((name) => name.includes('news'))).toEqual(['_dmarc.news.brand.org', 'default._bimi.news.brand.org']);
      const lookups = resolveTxt.mock.calls.length;
      expect(await ask(resolver, 'news.brand.org', { askers: ana })).toBe('news.brand.org');
      expect(resolveTxt).toHaveBeenCalledTimes(lookups);
      // Once the answer is no longer kept, the name isn't asked again by itself.
      clock.now += 25 * 60 * 60 * 1000;
      resolveTxt.mockClear();
      expect(await ask(resolver, 'news.brand.org', { askers: ana })).toBe('brand.org');
      expect(asked(resolveTxt)).toEqual(['_dmarc.brand.org', 'default._bimi.brand.org']);
    });

    it('answers another caller as if nobody had asked for the name', async () => {
      const { resolver } = setup(brand, urls);
      await ask(resolver, 'news.brand.org', { exact: true, askers: ana });
      expect(await ask(resolver, 'news.brand.org', { askers: ben })).toBe('brand.org');
      expect(await ask(resolver, 'news.brand.org', {})).toBe('brand.org');
      expect((await resolver.answer('news.brand.org', undefined, 'phone')).indicator?.domain).toBe('brand.org');
      // A lookup the caller may not start leaves nothing it could ask about later.
      const spent = async () => false;
      await resolver.answer('shop.brand.org', spent, false, undefined, { exact: true, askers: ben });
      await ask(resolver, 'shop.brand.org', { exact: true, askers: ana });
      expect((await resolver.answer('shop.brand.org', spent, false, undefined, { askers: ben })).indicator?.domain).toBe('brand.org');
    });

    it('keeps a caller without a session to what it asked for itself', async () => {
      const { resolver } = setup(brand, urls);
      const phone = async (exact?: boolean) => (await resolver.answer('news.brand.org', undefined, 'phone', undefined, { exact })).indicator?.domain;
      expect(await phone()).toBe('brand.org');
      expect(await phone(true)).toBe('news.brand.org');
      expect(await phone()).toBe('news.brand.org');
      expect((await resolver.answer('news.brand.org', undefined, 'other phone')).indicator?.domain).toBe('brand.org');
    });

    it('shows no logo of the organisational domain where its policy leaves out the names below it', async () => {
      for (const policy of ['v=DMARC1; p=reject; sp=none', 'v=DMARC1; p=none; sp=reject']) {
        const { resolver } = setup({ ...brand, '_dmarc.brand.org': [policy] }, urls);
        expect((await resolver.resolve('brand.org')) !== null).toBe(policy.includes('p=reject; sp'));
        expect(await resolver.resolve('r7f3.brand.org')).toBeNull();
      }
    });

    it('names the organisational domain behind a certified logo, and takes no certificate made out to the name alone', async () => {
      const chain = `${fixture('leaf')}\n${fixture('intermediate')}`;
      const certified = (domain: string) => ({ [`_dmarc.${domain}`]: ['v=DMARC1; p=reject'], [`default._bimi.${domain}`]: [`v=BIMI1; a=https://cdn.${domain}/vmc.pem`] });
      // The test leaf names brand.example.
      const fits = setup(certified('brand.example'), { 'https://cdn.brand.example/vmc.pem': chain });
      const indicator = await fits.resolver.resolve('news.brand.example');
      expect([indicator?.status, indicator?.domain]).toEqual(['verified', 'brand.example']);
      const other = setup(certified('brand.org'), { 'https://cdn.brand.org/vmc.pem': chain });
      expect(await other.resolver.resolve('news.brand.org')).toBeNull();
    });

    it('takes a domain right below a public suffix for the organisational one, in any country', async () => {
      for (const domain of ['brand.com.bd', 'brand.co.zw', 'brand.uk.com', 'brand.oslo.no', 'brand.co.ck']) {
        const { resolver, resolveTxt } = setup({ [`_dmarc.${domain}`]: ['v=DMARC1; p=reject'], [`default._bimi.${domain}`]: ['v=BIMI1; l=https://cdn.brand.org/logo.svg'] }, urls);
        expect((await resolver.resolve(domain))?.domain).toBe(domain);
        expect((await resolver.resolve(`news.${domain}`))?.domain).toBe(domain);
        expect(asked(resolveTxt)).toEqual([`_dmarc.${domain}`, `default._bimi.${domain}`]);
      }
    });

    it('asks nothing where it can\'t be told who holds the domain, until the name may be asked', async () => {
      const { resolver, resolveTxt } = setup({ '_dmarc.shop.soc.uk': ['v=DMARC1; p=reject'], 'default._bimi.shop.soc.uk': ['v=BIMI1; l=https://cdn.brand.org/logo.svg'] }, urls);
      expect(await resolver.resolve('shop.soc.uk')).toBeNull();
      expect(await resolver.resolve('mail.shop.soc.uk')).toBeNull();
      expect(resolveTxt).not.toHaveBeenCalled();
      expect((await resolver.resolve('shop.soc.uk', { exact: true }))?.status).toBe('self-asserted');
    });
  });

  it('refuses names it must not look up', async () => {
    const { resolver, resolveTxt } = setup({});
    for (const name of ['localhost', 'printer.local', 'nas.lan', 'x', '10.0.0.1.in-addr.arpa', 'a..b', 'brand.org/x']) {
      expect(publicDomain(name)).toBeNull();
      expect(await resolver.resolve(name)).toBeNull();
    }
    expect(resolveTxt).not.toHaveBeenCalled();
  });
});
