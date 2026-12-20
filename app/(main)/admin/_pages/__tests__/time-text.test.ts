import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTranslator } from 'use-intl/core';
import en from '@/locales/en/common.json';
import { nextRun, timeAgo, type Translate } from '../time-text';

const t = createTranslator({ locale: 'en', messages: en, namespace: 'admin.time' }) as unknown as Translate;

const NOW = new Date('2026-12-10T12:00:00Z');
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe('timeAgo', () => {
  it('says how long ago, in minutes, hours, then days', () => {
    expect(timeAgo(null, t)).toBe('never');
    expect(timeAgo(ago(30_000), t)).toBe('just now');
    expect(timeAgo(ago(5 * 60_000), t)).toBe('5 min ago');
    expect(timeAgo(ago(3 * 3600_000), t)).toBe('3 hours ago');
    expect(timeAgo(ago(47 * 3600_000), t)).toBe('47 hours ago');
    expect(timeAgo(ago(72 * 3600_000), t)).toBe('3 days ago');
  });

  it('says one hour and one minute in the singular', () => {
    expect(timeAgo(ago(60_000), t)).toBe('1 min ago');
    expect(timeAgo(ago(90 * 60_000), t)).toBe('1 hour ago');
  });

  it('shows a time still ahead as it is', () => {
    const ahead = new Date(NOW.getTime() + 3600_000).toISOString();
    expect(timeAgo(ahead, t)).toBe(new Date(ahead).toLocaleString());
  });
});

describe('nextRun', () => {
  it('is due once the time has passed, else the time itself', () => {
    expect(nextRun(null, t)).toBe('-');
    expect(nextRun(ago(1000), t)).toBe('Due now');
    const ahead = new Date(NOW.getTime() + 3600_000).toISOString();
    expect(nextRun(ahead, t)).toBe(new Date(ahead).toLocaleString());
  });
});
