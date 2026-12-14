import { expect } from 'vitest';

/** The fastest of three runs, in ms. */
function fastest(run: () => void): number {
  let best = Infinity;
  for (let i = 0; i < 3; i++) {
    const started = performance.now();
    run();
    best = Math.min(best, performance.now() - started);
  }
  return best;
}

/**
 * Asserts that `run(n)` grows linearly: four times the input may take at
 * most `limit` times as long (linear is about 4, quadratic about 16). Both
 * times count as at least `floorMs`, so a step too fast to measure can't
 * make the ratio noise. A ratio holds on a slow machine as on a fast one.
 */
export function expectLinear(label: string, run: (n: number) => void, small: number, { limit = 8, floorMs = 10 } = {}): void {
  run(small); // warm up
  const base = Math.max(floorMs, fastest(() => run(small)));
  const big = Math.max(floorMs, fastest(() => run(small * 4)));
  expect(big / base, `${label}: ${base.toFixed(1)} ms for ${small}, ${big.toFixed(1)} ms for ${small * 4}`).toBeLessThan(limit);
}
