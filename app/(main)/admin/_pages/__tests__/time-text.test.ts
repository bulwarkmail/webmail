import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextRun, timeAgo } from '../time-text';

const NOW = new Date('2026-12-10T12:00:00Z');
beforeEach(() => { vi.useFakeTimers(); vi.setSystemTime(NOW); });
afterEach(() => vi.useRealTimers());

const ago = (ms: number) => new Date(NOW.getTime() - ms).toISOString();

describe('timeAgo', () => {
  it('says how long ago, in minutes, hours, then days', () => {
    expect(timeAgo(null)).toBe('never');
    expect(timeAgo(ago(30_000))).toBe('just now');
    expect(timeAgo(ago(5 * 60_000))).toBe('5 min ago');
    expect(timeAgo(ago(3 * 3600_000))).toBe('3 hours ago');
    expect(timeAgo(ago(47 * 3600_000))).toBe('47 hours ago');
    expect(timeAgo(ago(72 * 3600_000))).toBe('3 days ago');
  });

  it('shows a time still ahead as it is', () => {
    const ahead = new Date(NOW.getTime() + 3600_000).toISOString();
    expect(timeAgo(ahead)).toBe(new Date(ahead).toLocaleString());
  });
});

describe('nextRun', () => {
  it('is due once the time has passed, else the time itself', () => {
    expect(nextRun(null)).toBe('-');
    expect(nextRun(ago(1000))).toBe('Due now');
    const ahead = new Date(NOW.getTime() + 3600_000).toISOString();
    expect(nextRun(ahead)).toBe(new Date(ahead).toLocaleString());
  });
});
