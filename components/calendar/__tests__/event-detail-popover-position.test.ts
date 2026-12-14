import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { computePosition } from '../event-detail-popover';

// Where the event popover goes when the event leaves no room beside it: a
// day-view event is as wide as the grid. It used to be pushed to the top of
// the window, over the toolbar and the event's own title.

const rect = (left: number, top: number, right: number, bottom: number): DOMRect =>
  ({ left, top, right, bottom, width: right - left, height: bottom - top, x: left, y: top, toJSON: () => ({}) }) as DOMRect;

describe('event popover position', () => {
  const size = { w: window.innerWidth, h: window.innerHeight };
  beforeEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: 1280, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: 800, configurable: true });
    document.documentElement.dir = 'ltr';
  });
  afterEach(() => {
    Object.defineProperty(window, 'innerWidth', { value: size.w, configurable: true });
    Object.defineProperty(window, 'innerHeight', { value: size.h, configurable: true });
    document.documentElement.dir = '';
  });

  it('lies over the far end of a full-width event, clear of the toolbar', () => {
    const { top, left } = computePosition(rect(376, 318, 1278, 384), 460);
    expect(top).toBeGreaterThanOrEqual(318);
    expect(top + 460).toBeLessThanOrEqual(800 - 12);
    expect(left).toBe(1280 - 360 - 12);
  });

  it('keeps to the near end in a right-to-left window', () => {
    document.documentElement.dir = 'rtl';
    expect(computePosition(rect(2, 318, 904, 384), 460).left).toBe(12);
  });

  it('still goes above a full-width event near the bottom when that fits', () => {
    expect(computePosition(rect(376, 620, 1278, 680), 300)).toEqual({ top: 620 - 8 - 300, left: 376 });
  });

  it('still goes beside an event that leaves room', () => {
    expect(computePosition(rect(400, 200, 560, 260), 300)).toEqual({ top: 200, left: 568 });
  });
});
