import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { getPublicSuffix } from 'tldts';
import { getRootDomain, organizationalDomain } from '../root-domain';

describe('getRootDomain', () => {
  it('keeps the last two labels under a plain TLD', () => {
    expect(getRootDomain('newsletter.example.com')).toBe('example.com');
    expect(getRootDomain('example.com')).toBe('example.com');
  });

  it('keeps one label below a two-label public suffix', () => {
    expect(getRootDomain('mail.shop.example.co.uk')).toBe('example.co.uk');
  });

  it('keeps one label below a multi-level public suffix', () => {
    expect(getRootDomain('telegraphe.fr.eu.org')).toBe('telegraphe.fr.eu.org');
    expect(getRootDomain('news.telegraphe.fr.eu.org')).toBe('telegraphe.fr.eu.org');
    expect(getRootDomain('example.eu.org')).toBe('example.eu.org');
    expect(getRootDomain('www.example.eu.org')).toBe('example.eu.org');
  });
});

describe('organizationalDomain', () => {
  it('is the registrable domain where that can be told', () => {
    expect(organizationalDomain('r7f3.news.example.co.uk')).toBe('example.co.uk');
    expect(organizationalDomain('example.com')).toBe('example.com');
    expect(organizationalDomain('company.msk.ru')).toBe('company.msk.ru');
  });

  it('is nothing below a suffix the Public Suffix List does not have', () => {
    expect(organizationalDomain('shop.soc.uk')).toBeNull();
    expect(organizationalDomain('mail.shop.soc.uk')).toBeNull();
    // The name itself can have nobody else's name above it.
    expect(organizationalDomain('soc.uk')).toBe('soc.uk');
  });

  it('tells none of the suffixes for one that tldts does not know', () => {
    const source = readFileSync(path.join(__dirname, '..', 'root-domain.ts'), 'utf8');
    const list = source.slice(source.indexOf('MULTI_PART_TLDS = new Set(['), source.indexOf(']);'));
    const suffixes = [...list.matchAll(/"([a-z0-9.-]+)"/g)].map((match) => match[1]);
    expect(suffixes.length).toBeGreaterThan(1000);
    const unknown = suffixes.filter((suffix) => getPublicSuffix(`a.${suffix}`, { allowPrivateDomains: true }) !== suffix);
    expect(unknown.filter((suffix) => organizationalDomain(`a.${suffix}`) !== null), 'add these to UNLISTED_SUFFIXES in lib/root-domain.ts').toEqual([]);
  });
});
