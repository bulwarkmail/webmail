import { describe, it, expect } from 'vitest';
import { getRootDomain } from '../root-domain';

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
