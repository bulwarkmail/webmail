import { expect } from 'vitest';

// Wall time includes waits for a busy runner. Count CPU time on this thread
// (the worker process on older Node versions), in milliseconds.
function cpuMs(): number {
  const { user, system } = process.threadCpuUsage?.() ?? process.cpuUsage();
  return (user + system) / 1000;
}

function timed(run: () => void): number {
  const started = cpuMs();
  run();
  return cpuMs() - started;
}

/**
 * Asserts that `run(n)` grows linearly: four times the input may take at
 * most `limit` times as long (linear is about 4, quadratic about 16). Each
 * size counts its fastest of three runs, and both times count as at least
 * `floorMs`, so a step too fast to measure can't make the ratio noise.
 */
export function expectLinear(label: string, run: (n: number) => void, small: number, { limit = 8, floorMs = 10 } = {}): void {
  run(small); // warm up
  const base = Math.max(floorMs, Math.min(timed(() => run(small)), timed(() => run(small)), timed(() => run(small))));
  // The fastest big run decides, so the first one under the limit settles it.
  let big = Infinity;
  for (let i = 0; i < 3 && Math.max(floorMs, big) / base >= limit; i++) big = Math.min(big, timed(() => run(small * 4)));
  big = Math.max(floorMs, big);
  expect(big / base, `${label}: ${base.toFixed(1)} ms CPU for ${small}, ${big.toFixed(1)} ms CPU for ${small * 4}`).toBeLessThan(limit);
}
