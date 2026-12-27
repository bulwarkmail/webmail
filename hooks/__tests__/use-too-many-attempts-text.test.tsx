import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { renderHook } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import de from '@/locales/de/common.json';
import en from '@/locales/en/common.json';
import { TooManyAttemptsError } from '@/stores/auth/login-errors';
import { useTooManyAttemptsText } from '../use-too-many-attempts-text';

vi.unmock('next-intl');

/** The line the sign-in page shows for a 429 with this Retry-After. */
function lineFor(retryAfter: string | null, locale: 'en' | 'de' = 'en'): string {
  const messages = locale === 'de' ? de : en;
  const { result } = renderHook(() => useTooManyAttemptsText(), {
    wrapper: ({ children }) => <NextIntlClientProvider locale={locale} timeZone="UTC" messages={messages as never}>{children}</NextIntlClientProvider>,
  });
  return result.current(new TooManyAttemptsError(retryAfter).retryAt);
}

describe('a sign-in refused with 429', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 11, 27, 10, 0, 0));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    ['seconds', '900', 'Too many sign-in attempts. Try again in 15 minutes.'],
    ['a few seconds', '20', 'Too many sign-in attempts. Try again in 1 minute.'],
    ['a date', () => new Date(2026, 11, 27, 10, 5, 0).toUTCString(), 'Too many sign-in attempts. Try again in 5 minutes.'],
    ['no header', null, 'Too many sign-in attempts. Try again later.'],
    ['a header that says nothing', 'soon', 'Too many sign-in attempts. Try again later.'],
    ['more than a year', '99999999999999', 'Too many sign-in attempts. Try again later.'],
  ])('names the wait from %s', (_name, retryAfter, line) => {
    expect(lineFor(typeof retryAfter === 'function' ? retryAfter() : retryAfter)).toBe(line);
  });

  it('names the time for a wait of hours, and the day when it is another one', () => {
    expect(lineFor('10800').replace(/\s/g, ' ')).toBe('Too many sign-in attempts. Try again after 1:00 PM.');
    expect(lineFor('86400')).toMatch(/Try again after Dec 28, 2026, 10:00/);
  });

  it('says it in German', () => {
    expect(lineFor('900', 'de')).toBe('Zu viele Anmeldeversuche. Versuchen Sie es in 15 Minuten erneut.');
  });
});
