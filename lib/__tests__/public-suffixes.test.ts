// @vitest-environment node
// The suffix lists in lib/public-suffixes.ts (server, and on demand in the browser) and
// lib/root-domain.ts (first page) are embedded. These tests keep them current against the public suffix
// data in the installed tldts, a test dependency only. When one fails after a tldts update, run
//   node scripts/generate-public-suffixes.mjs
import { getDomain, getPublicSuffix } from 'tldts';
import { describe, expect, it } from 'vitest';
import { icannSuffixes } from '../../scripts/generate-public-suffixes.mjs';
import { belowOrganisation } from '../brand-lookup';
import { organizationalDomain, registrableDomain } from '../public-suffixes';
import { COMMON_SUFFIXES, getRootDomain, USUAL_KINDS } from '../root-domain';

const { rules, exceptions } = icannSuffixes();
/** A host two labels below a suffix; a wildcard gets a label of its own. */
const hostBelow = (suffix: string) => `mail.brand.${suffix.replace('*', 'any')}`;

describe('the embedded public suffixes', () => {
  it('reads the installed tldts data', () => {
    expect(rules.length).toBeGreaterThan(5000);
    for (const rule of ['co.uk', 'com.bd', 'chiyoda.tokyo.jp', 'xn--55qx5d.cn', '*.ck']) expect(rules).toContain(rule);
    expect(exceptions).toContain('www.ck');
  });

  it('give every ICANN suffix tldts knows the registrable domain tldts gives it', () => {
    const wrong = [...rules, ...exceptions].filter((rule) => registrableDomain(hostBelow(rule)) !== getDomain(hostBelow(rule)));
    expect(wrong, 'run node scripts/generate-public-suffixes.mjs').toEqual([]);
  });

  it('are in the first page\'s list where they are of the usual kinds', () => {
    const kinds = new Set(USUAL_KINDS.split(' '));
    const usual = rules.filter((rule) => rule.split('.').length === 2 && kinds.has(rule.split('.')[0]));
    expect(usual.length).toBeGreaterThan(800);
    expect(usual.filter((rule) => getRootDomain(hostBelow(rule)) !== `brand.${rule}`), 'run node scripts/generate-public-suffixes.mjs').toEqual([]);
    for (const registry of ['uk.com', 'eu.com', 'de.com', 'us.com', 'br.com', 'co.com', 'za.com']) expect(getRootDomain(hostBelow(registry))).toBe(`brand.${registry}`);
  });

  it('tell none of our own entries that tldts does not know for a suffix', () => {
    const unknown = [...COMMON_SUFFIXES].filter((suffix) => getPublicSuffix(`a.${suffix}`, { allowPrivateDomains: true }) !== suffix);
    expect(unknown.filter((suffix) => organizationalDomain(`a.${suffix}`) !== null), 'add these to UNLISTED_SUFFIXES in lib/root-domain.ts').toEqual([]);
  });
});

describe('organizationalDomain', () => {
  it('is the registrable domain where that can be told', () => {
    for (const [host, domain] of [
      ['r7f3.news.example.co.uk', 'example.co.uk'], ['example.com', 'example.com'], ['company.msk.ru', 'company.msk.ru'],
      ['news.brand.com.bd', 'brand.com.bd'], ['brand.oslo.no', 'brand.oslo.no'], ['www.brand.chiyoda.tokyo.jp', 'brand.chiyoda.tokyo.jp'],
      ['mail.brand.co.ck', 'brand.co.ck'], ['mail.city.kobe.jp', 'city.kobe.jp'],
    ]) expect(organizationalDomain(host)).toBe(domain);
  });

  it('is nothing below a suffix the Public Suffix List does not have', () => {
    expect(organizationalDomain('shop.soc.uk')).toBeNull();
    expect(organizationalDomain('mail.shop.soc.uk')).toBeNull();
    // The name itself can have nobody else's name above it.
    expect(organizationalDomain('soc.uk')).toBe('soc.uk');
  });

  it('agrees with the browser wherever the browser sees nothing to ask permission for', () => {
    const domains = [...COMMON_SUFFIXES, ...rules, ...exceptions].flatMap((suffix) => {
      const host = hostBelow(suffix);
      return [host, host.slice(5), suffix.replace('*', 'any')];
    });
    expect(domains.filter((domain) => !belowOrganisation(domain) && organizationalDomain(domain) !== domain)).toEqual([]);
  });
});
