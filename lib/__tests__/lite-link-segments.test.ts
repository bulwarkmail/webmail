import { beforeEach, describe, expect, it } from 'vitest';
import {
  clearPendingLitePath,
  liteSegmentsFromPath,
  liteSurfaceRootFor,
  parseLitePath,
  peekPendingLitePath,
  stashPendingLitePath,
} from '@/lib/lite-link-segments';
import { LITE_PENDING_PATH_KEY } from '@/lib/lite';
import { hrefToString, mountedHref, stripMountedPathname } from '@/lib/lite-mounted-href';

describe('parseLitePath', () => {
  it('splits locale, surface and the remaining segments', () => {
    expect(parseLitePath('/en/mail/thread/abc')).toEqual({ locale: 'en', surface: 'mail', segments: ['thread', 'abc'] });
    expect(parseLitePath('/de/calendar/week/2026-09-17/')).toEqual({ locale: 'de', surface: 'calendar', segments: ['week', '2026-09-17'] });
    expect(parseLitePath('/zh-TW/settings/reading')).toEqual({ locale: 'zh-TW', surface: 'settings', segments: ['reading'] });
  });

  it('treats the locale root as the mail surface with no segments', () => {
    expect(parseLitePath('/en/')).toEqual({ locale: 'en', surface: 'mail', segments: [] });
    expect(parseLitePath('/en')).toEqual({ locale: 'en', surface: 'mail', segments: [] });
  });

  it('ignores query and hash and decodes each segment exactly once', () => {
    expect(parseLitePath('/en/contacts/card/a%2Fb?x=1#y')).toEqual({ locale: 'en', surface: 'contacts', segments: ['card', 'a/b'] });
    expect(parseLitePath('/en/files/folder/100%25')).toEqual({ locale: 'en', surface: 'files', segments: ['folder', '100%'] });
    // A broken escape is passed through verbatim rather than throwing.
    expect(parseLitePath('/en/files/folder/%E0%A4%A')).toEqual({ locale: 'en', surface: 'files', segments: ['folder', '%E0%A4%A'] });
  });

  it('strips a sub-path mount prefix first', () => {
    expect(parseLitePath('/webmail/fr/mail/message/m1', '/webmail')).toEqual({ locale: 'fr', surface: 'mail', segments: ['message', 'm1'] });
    expect(parseLitePath('/webmail', '/webmail')).toEqual({ locale: null, surface: 'mail', segments: [] });
    // A different first segment that merely shares the prefix text is not the prefix.
    expect(parseLitePath('/webmailer/en/mail', '/webmail').surface).toBeNull();
  });

  it('returns no surface for login, pro and unknown paths', () => {
    expect(parseLitePath('/en/login').surface).toBeNull();
    expect(parseLitePath('/en/pro').surface).toBeNull();
    expect(parseLitePath('/nonsense/deep').surface).toBeNull();
    expect(parseLitePath('/nonsense/deep').locale).toBeNull();
  });
});

describe('liteSegmentsFromPath', () => {
  it('only yields segments for the surface that is asking', () => {
    expect(liteSegmentsFromPath('/en/mail/thread/t1', 'mail')).toEqual(['thread', 't1']);
    expect(liteSegmentsFromPath('/en/mail/thread/t1', 'calendar')).toEqual([]);
    expect(liteSegmentsFromPath('/en/', 'mail')).toEqual([]);
    expect(liteSegmentsFromPath('/en/login', 'mail')).toEqual([]);
  });
});

describe('liteSurfaceRootFor (404 shim target)', () => {
  it('points a deep link at its surface shell, keeping locale and mount prefix', () => {
    expect(liteSurfaceRootFor('/en/mail/thread/t1')).toBe('/en/mail/');
    expect(liteSurfaceRootFor('/webmail/de/files/folder/x', '/webmail')).toBe('/webmail/de/files/');
  });

  it('returns null when there is nothing to replay', () => {
    expect(liteSurfaceRootFor('/en/login')).toBeNull();
    expect(liteSurfaceRootFor('/totally/unknown')).toBeNull();
    // No locale in the URL: the shells are locale-prefixed, so nothing to load.
    expect(liteSurfaceRootFor('/mail/thread/x')).toBeNull();
  });
});

describe('pending path hand-off', () => {
  beforeEach(() => {
    sessionStorage.clear();
  });

  it('parks a link and hands it to the owning surface until it is cleared', () => {
    expect(stashPendingLitePath('/en/mail/thread/t1?x=1')).toBe(true);
    expect(sessionStorage.getItem(LITE_PENDING_PATH_KEY)).toBe('/en/mail/thread/t1?x=1');
    // Another surface leaves it alone.
    expect(peekPendingLitePath('calendar')).toBeNull();
    expect(sessionStorage.getItem(LITE_PENDING_PATH_KEY)).toBe('/en/mail/thread/t1?x=1');
    expect(peekPendingLitePath('mail')).toBe('/en/mail/thread/t1?x=1');
    clearPendingLitePath();
    expect(peekPendingLitePath('mail')).toBeNull();
  });

  it('respects the mount prefix when matching the surface', () => {
    stashPendingLitePath('/webmail/en/contacts/card/c1');
    expect(peekPendingLitePath('contacts')).toBeNull(); // without prefix: "webmail" is not a locale
    expect(peekPendingLitePath('contacts', '/webmail')).toBe('/webmail/en/contacts/card/c1');
  });
});

describe('hrefToString', () => {
  it('passes strings through and serialises next-intl href objects', () => {
    expect(hrefToString('/settings?tab=x')).toBe('/settings?tab=x');
    expect(hrefToString({ pathname: '/mail', query: { a: 1, b: ['x', 'y'], skip: undefined }, hash: 'top' })).toBe('/mail?a=1&b=x&b=y#top');
    expect(hrefToString({ pathname: '/calendar' })).toBe('/calendar');
  });
});

describe('mountedHref', () => {
  it('adds the runtime mount and the locale', () => {
    expect(mountedHref('/settings', 'en', '/webmail')).toBe('/webmail/en/settings');
    expect(mountedHref('/', 'de', '/webmail')).toBe('/webmail/de/');
    expect(mountedHref('/?mode=x', 'de', '/webmail')).toBe('/webmail/de/?mode=x');
    expect(mountedHref('/login?mode=add-account', 'en', '/bulwark')).toBe('/bulwark/en/login?mode=add-account');
    expect(mountedHref({ pathname: '/contacts', query: { id: 'c1' } }, 'en', '/webmail')).toBe('/webmail/en/contacts?id=c1');
  });

  it('behaves like next-intl at the site root', () => {
    expect(mountedHref('/settings', 'en', '')).toBe('/en/settings');
    expect(mountedHref('/', 'en', '')).toBe('/en/');
  });

  it('is idempotent and leaves external, relative and protocol-relative hrefs alone', () => {
    expect(mountedHref('/webmail/en/mail', 'en', '/webmail')).toBe('/webmail/en/mail');
    expect(mountedHref('/webmail', 'en', '/webmail')).toBe('/webmail');
    expect(mountedHref('/en/mail', 'en', '')).toBe('/en/mail');
    expect(mountedHref('https://example.com/x', 'en', '/webmail')).toBe('https://example.com/x');
    expect(mountedHref('//cdn.example.com/x', 'en', '/webmail')).toBe('//cdn.example.com/x');
    expect(mountedHref('thread/1', 'en', '/webmail')).toBe('thread/1');
    expect(mountedHref('#anchor', 'en', '/webmail')).toBe('#anchor');
  });

  it('does not mistake a path that merely starts with the mount text for a mounted one', () => {
    expect(mountedHref('/webmailer', 'en', '/webmail')).toBe('/webmail/en/webmailer');
  });
});

describe('stripMountedPathname', () => {
  it('drops the mount, the locale and a trailing slash', () => {
    expect(stripMountedPathname('/webmail/en/settings/', '/webmail')).toBe('/settings');
    expect(stripMountedPathname('/webmail/en/calendar/week/2026-09-17', '/webmail')).toBe('/calendar/week/2026-09-17');
    expect(stripMountedPathname('/webmail/en/', '/webmail')).toBe('/');
    expect(stripMountedPathname('/webmail/zh-TW', '/webmail')).toBe('/');
    expect(stripMountedPathname('/webmail', '/webmail')).toBe('/');
  });

  it('matches next-intl at the site root and during prerendering (no mount)', () => {
    expect(stripMountedPathname('/en/mail', '')).toBe('/mail');
    expect(stripMountedPathname('/', '')).toBe('/');
    expect(stripMountedPathname('', '')).toBe('/');
  });

  it('keeps paths without a locale as they are', () => {
    expect(stripMountedPathname('/webmail/nope/x', '/webmail')).toBe('/nope/x');
  });
});
