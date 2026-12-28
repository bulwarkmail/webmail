import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AIM_REST_MS, MenuAim, aimsAt, type AimBox, type AimPoint } from '../menu-aim';

// The owner's way: from the far end of "Reading pane" down to "Table" in its submenu,
// over "Folders", "Density" and "Text size".
const LEFT: AimBox = { left: 47, top: 36, right: 271, bottom: 243 };
const FROM: AimPoint = { x: 492, y: 57 };
const TABLE: AimPoint = { x: 210, y: 230 };
const mirror = (x: number) => 600 - x;
const RIGHT: AimBox = { left: mirror(LEFT.right), top: LEFT.top, right: mirror(LEFT.left), bottom: LEFT.bottom };

/** Places from `a` to `b` in whole pixels, as a mouse reports them. */
const way = (a: AimPoint, b: AimPoint, steps: number) =>
  Array.from({ length: steps }, (_, i) => ({ x: Math.round(a.x + ((b.x - a.x) * (i + 1)) / steps), y: Math.round(a.y + ((b.y - a.y) * (i + 1)) / steps) }));

describe('aimsAt', () => {
  it.each([['a submenu on the left', LEFT, (x: number) => x], ['a submenu on the right', RIGHT, mirror]] as const)('%s: towards it, not away from it nor past its corners', (_name, panel, side) => {
    const from = { x: side(492), y: 57 };
    const at = (x: number, y: number) => aimsAt(from, { x: side(x), y }, panel);
    expect(at(460, 77)).toBe(true); // the diagonal
    expect(at(460, 55)).toBe(true); // straight across
    expect(at(492, 77)).toBe(false); // straight down
    expect(at(484, 77)).toBe(false); // too steep: it would pass below
    expect(at(460, 45)).toBe(false); // above its top corner
    expect(at(510, 60)).toBe(false); // away
  });

  it('a submenu that is above its entry, near the bottom of the window', () => {
    const above: AimBox = { left: 100, top: 100, right: 300, bottom: 320 };
    expect(aimsAt({ x: 480, y: 400 }, { x: 440, y: 370 }, above)).toBe(true);
    expect(aimsAt({ x: 480, y: 400 }, { x: 440, y: 420 }, above)).toBe(false);
  });
});

describe('MenuAim', () => {
  const onEnd = vi.fn();
  let aim: MenuAim;
  beforeEach(() => { vi.useFakeTimers(); onEnd.mockClear(); aim = new MenuAim(onEnd); });
  afterEach(() => vi.useRealTimers());

  /** Whether it was on its way at each place, one place every `ms`. */
  const go = (places: AimPoint[], ms = 16, panel: AimBox = LEFT) => places.map((at) => { aim.move(at, panel); const on = aim.active; vi.advanceTimersByTime(ms); return on; });

  it.each([[20, 16], [70, 14], [283, 4]])('stays on its way over the whole diagonal, in %i steps of %i ms', (steps, ms) => {
    aim.move(FROM, LEFT);
    const places = way(FROM, TABLE, steps);
    const on = go(places, ms);
    // From the first step that has a direction until it is inside.
    const arrived = places.findIndex((p) => p.x <= LEFT.right);
    expect(on.slice(3, arrived)).not.toContain(false);
    expect(onEnd).toHaveBeenCalledTimes(1);
    expect(onEnd).toHaveBeenCalledWith(true);
  });

  it('going straight down is never on its way, nor with a hand that drifts', () => {
    aim.move(FROM, LEFT);
    expect(go(way(FROM, { x: 492, y: 240 }, 183))).not.toContain(true);
    // One pixel aside for every four down: a few pixels at most count.
    aim.stop();
    aim.move(FROM, LEFT);
    let longest = 0; let run = 0;
    for (const on of go(way(FROM, { x: 452, y: 217 }, 160))) { run = on ? run + 1 : 0; longest = Math.max(longest, run); }
    expect(longest).toBeLessThanOrEqual(5);
  });

  it('turning back halfway ends it at once', () => {
    aim.move(FROM, LEFT);
    go(way(FROM, { x: 380, y: 126 }, 28));
    expect(aim.active).toBe(true);
    go([{ x: 384, y: 124 }, { x: 390, y: 121 }]);
    expect(aim.active).toBe(false);
    expect(onEnd).toHaveBeenCalledWith(false);
  });

  it('resting ends it, although the pointer sends nothing', () => {
    aim.move(FROM, LEFT);
    go(way(FROM, { x: 380, y: 126 }, 28), 1);
    vi.advanceTimersByTime(AIM_REST_MS - 20);
    expect(onEnd).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30);
    expect(onEnd).toHaveBeenCalledWith(false);
  });
});
