import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { formatDate, formatDateTime, formatRelativeAgo } from '../date-format';
import { AUTO_TIME_ZONE } from '../timezone';
import { useSettingsStore } from '@/stores/settings-store';

// The reader formats its dates on every draw. toLocaleString builds an
// Intl.DateTimeFormat each time; formatDateTime keeps one per locale and
// options, and writes exactly what toLocaleString wrote.

describe('formatDateTime', () => {
  const date = new Date('2026-03-14T15:09:26Z');

  afterEach(() => { vi.restoreAllMocks(); });

  it('writes what toLocaleString writes', () => {
    const cases: Array<[Parameters<typeof formatDateTime>[2], Intl.DateTimeFormatOptions]> = [
      [undefined, { hour: '2-digit', minute: '2-digit', hour12: false }],
      [{ weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }],
      [{ year: 'numeric', month: 'long', day: 'numeric', dateOnly: true }, { year: 'numeric', month: 'long', day: 'numeric' }],
      [{ dateOnly: true }, {}],
    ];
    for (const [options, expected] of cases) {
      const out = formatDateTime(date, '24h', options);
      expect(out).toBe(date.toLocaleString(undefined, { ...expected, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone }));
    }
  });

  it('builds no formatter per call for dates with fields', () => {
    formatDateTime(date, '12h', { weekday: 'long', day: 'numeric' });
    // toLocaleString builds an Intl.DateTimeFormat for each call.
    const perCall = vi.spyOn(Date.prototype, 'toLocaleString');
    for (let i = 0; i < 5; i++) formatDateTime(new Date(date.getTime() + i * 60_000), '12h', { weekday: 'long', day: 'numeric' });
    expect(perCall).not.toHaveBeenCalled();
  });
});

describe('formatRelativeAgo', () => {
  const now = new Date('2026-07-01T12:00:00Z');

  afterEach(() => {
    useSettingsStore.setState({ timeZone: AUTO_TIME_ZONE });
  });

  it('says how long ago in the largest whole unit', () => {
    expect(formatRelativeAgo(new Date('2026-07-01T11:57:00Z'), now)).toBe('3 minutes ago');
    expect(formatRelativeAgo(new Date('2026-07-01T08:00:00Z'), now)).toBe('4 hours ago');
    expect(formatRelativeAgo(new Date('2026-06-29T12:00:00Z'), now)).toBe('2 days ago');
  });

  it('says nothing once the message is a month old, or when the date is bad', () => {
    expect(formatRelativeAgo(new Date('2026-05-01T12:00:00Z'), now)).toBe('');
    expect(formatRelativeAgo('not a date', now)).toBe('');
  });

  it('counts calendar days in the effective time zone (#1259)', () => {
    useSettingsStore.setState({ timeZone: 'America/Denver' });
    // 16 Oct, 10:00 in Denver.
    const denverNow = new Date('2026-10-16T16:00:00Z');
    // 14 Oct, 20:51 in Denver: only 37 hours ago, but two days back.
    expect(formatRelativeAgo(new Date('2026-10-15T02:51:30Z'), denverNow)).toBe('2 days ago');
    // 15 Oct, 08:00 in Denver: 26 hours ago, and yesterday.
    expect(formatRelativeAgo(new Date('2026-10-15T14:00:00Z'), denverNow)).toBe('yesterday');
    // Under a day still reads in hours, even across midnight.
    expect(formatRelativeAgo(new Date('2026-10-15T23:00:00Z'), denverNow)).toBe('17 hours ago');
  });

  it('does not call the same day yesterday on the 25-hour day the clocks go back', () => {
    useSettingsStore.setState({ timeZone: 'America/Denver' });
    // 1 Nov 2026 in Denver: 00:10 MDT, and 24.5 hours later 23:40 MST.
    expect(formatRelativeAgo(new Date('2026-11-01T06:10:00Z'), new Date('2026-11-02T06:40:00Z'))).toBe('24 hours ago');
  });
});

// mail-p2-10: on Wednesday Nov 4 at 10:40, a mail from Wednesday Oct 28 at
// 17:40 read "Wed 17:40", as if it came later today. The weekday names only
// the last six calendar days; older mail shows its date.

describe('formatDate weekday window', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-11-04T09:40:00Z')); // Wed 10:40 in Berlin
    useSettingsStore.setState({ dateFormat: 'smart', timeFormat: '24h', dateLocale: 'auto', timeZone: 'Europe/Berlin' });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('gives a mail from the same weekday last week its date, not the weekday', () => {
    expect(formatDate(new Date('2026-10-28T16:40:00Z'))).toBe('Oct 28');
  });

  it('keeps the weekday for the last six calendar days', () => {
    expect(formatDate(new Date('2026-10-29T16:40:00Z'))).toBe('Thu 17:40');
    expect(formatDate(new Date('2026-11-03T22:40:00Z'))).toBe('Tue 23:40');
  });

  it('counts days in the display zone, not 24-hour periods', () => {
    // Late on Oct 28 in Berlin is less than seven 24-hour periods ago but
    // still last Wednesday.
    expect(formatDate(new Date('2026-10-28T22:30:00Z'))).toBe('Oct 28');
  });
});

// The list formats every row's date on every render. formatDate keeps its
// Intl.DateTimeFormat instances instead of building one per call (which each
// toLocale*String call does), without changing a single output.

describe('formatDate formatters', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    useSettingsStore.setState({ dateFormat: 'smart', timeFormat: '24h', dateLocale: 'auto' });
  });

  it('builds a formatter once per locale and option set, not once per row', () => {
    useSettingsStore.setState({ dateFormat: 'smart', timeFormat: '12h', dateLocale: 'auto', timeZone: 'Europe/Berlin' });
    const old = new Date(Date.now() - 40 * 86_400_000);
    formatDate(old); // warm
    const Real = Intl.DateTimeFormat;
    let built = 0;
    vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(((...args: ConstructorParameters<typeof Intl.DateTimeFormat>) => {
      built++;
      return new Real(...args);
    }) as never);
    vi.spyOn(Date.prototype, 'toLocaleDateString').mockImplementation(function (this: Date, ...args) { built++; return Real.prototype.format.call(new Real(...args), this); });
    vi.spyOn(Date.prototype, 'toLocaleTimeString').mockImplementation(function (this: Date, ...args) { built++; return Real.prototype.format.call(new Real(...args), this); });
    vi.spyOn(Date.prototype, 'toLocaleString').mockImplementation(function (this: Date, ...args) { built++; return Real.prototype.format.call(new Real(...args), this); });

    for (let i = 0; i < 50; i++) formatDate(new Date(old.getTime() - i * 60_000));

    expect(built).toBe(0);
  });

  it.each([
    ['smart', '24h', 'auto'],
    ['smart', '12h', 'en-GB'],
    ['smart', '24h', 'iso'],
    ['full', '12h', 'auto'],
    ['full', '24h', 'en-US'],
    ['relative', '24h', 'auto'],
  ] as const)('formats as the toLocale* calls did (%s, %s, %s)', (dateFormat, timeFormat, dateLocale) => {
    useSettingsStore.setState({ dateFormat, timeFormat, dateLocale, timeZone: 'America/New_York' });
    const now = Date.now();
    const zone = 'America/New_York';
    const hour12 = timeFormat === '12h';
    const numeric = dateLocale === 'auto' ? 'en-US' : dateLocale === 'iso' ? 'en-CA' : dateLocale;
    for (const ago of [5 * 60_000, 3 * 86_400_000, 40 * 86_400_000, 400 * 86_400_000]) {
      const d = new Date(now - ago);
      const got = formatDate(d);
      if (dateFormat === 'full') {
        expect(got).toBe(d.toLocaleString(numeric, { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12 }));
      } else if (dateFormat === 'smart' && ago > 7 * 86_400_000 && dateLocale === 'auto'
        && d.toLocaleDateString('en-US', { timeZone: zone, year: 'numeric' }) === new Date(now).toLocaleDateString('en-US', { timeZone: zone, year: 'numeric' })) {
        // Earlier this year: day and month (mail-16).
        expect(got).toBe(d.toLocaleDateString('en-US', { timeZone: zone, month: 'short', day: 'numeric' }));
      } else if (dateFormat === 'smart' && ago > 7 * 86_400_000) {
        expect(got).toBe(d.toLocaleDateString(numeric, { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }));
      } else if (dateFormat === 'smart' && ago > 86_400_000) {
        const weekday = d.toLocaleDateString('en-US', { timeZone: zone, weekday: 'short' });
        expect(got).toBe(`${weekday} ${d.toLocaleTimeString('en-US', { timeZone: zone, hour: '2-digit', minute: '2-digit', hour12 })}`);
      } else {
        expect(got.length).toBeGreaterThan(0);
      }
    }
  });

  it("works out a row's date once, not on every render, and again when a setting changes", () => {
    useSettingsStore.setState({ dateFormat: 'smart', timeFormat: '24h', dateLocale: 'auto', timeZone: 'Europe/Berlin' });
    const date = new Date(Date.now() - 3 * 86_400_000);
    const parts = vi.spyOn(Intl.DateTimeFormat.prototype, 'formatToParts');
    const first = formatDate(date);
    const worked = parts.mock.calls.length;
    expect(worked).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) expect(formatDate(date)).toBe(first);
    expect(parts.mock.calls.length).toBe(worked);
    useSettingsStore.setState({ timeFormat: '12h' });
    formatDate(date);
    expect(parts.mock.calls.length).toBeGreaterThan(worked);
  });
});
