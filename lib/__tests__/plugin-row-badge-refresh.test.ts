import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { refreshRowBadges, resetRowBadgeRefresh, rowBadgeGeneration, ROW_BADGE_REFRESH_INTERVAL_MS } from '../plugin-sandbox/row-badges';

// api.ui.refreshRowBadges: calls that come within a second of the last
// refresh come together into one refresh after it, instead of being dropped
// (team-inbox waited 1.1 s itself to be sure its call counted).

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(100_000);
  resetRowBadgeRefresh();
});
afterEach(() => {
  resetRowBadgeRefresh();
  vi.useRealTimers();
});

describe('refreshRowBadges', () => {
  it('refreshes at once, then once more for the calls within the second', () => {
    expect(refreshRowBadges()).toBe(true);
    expect(rowBadgeGeneration()).toBe(1);
    vi.advanceTimersByTime(200);
    expect(refreshRowBadges()).toBe(false);
    expect(refreshRowBadges()).toBe(false);
    expect(rowBadgeGeneration()).toBe(1);
    vi.advanceTimersByTime(ROW_BADGE_REFRESH_INTERVAL_MS - 200);
    expect(rowBadgeGeneration()).toBe(2);
    vi.advanceTimersByTime(5000);
    expect(rowBadgeGeneration()).toBe(2);
  });
});
