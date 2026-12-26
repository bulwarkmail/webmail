import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { whenIdle } from '../when-idle';

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('whenIdle', () => {
  it('waits for the idle callback, and a cancel holds also when the callback still comes', () => {
    let idle = () => {};
    const request = vi.fn((run: () => void) => { idle = run; return 7; });
    const cancelIdle = vi.fn();
    vi.stubGlobal('requestIdleCallback', request);
    vi.stubGlobal('cancelIdleCallback', cancelIdle);
    const run = vi.fn();
    whenIdle(run, { timeout: 500, otherwise: 0 });
    expect(request).toHaveBeenCalledWith(expect.any(Function), { timeout: 500 });
    idle();
    expect(run).toHaveBeenCalledTimes(1);

    whenIdle(run, { otherwise: 0 })();
    expect(cancelIdle).toHaveBeenCalledWith(7);
    idle();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('goes by a timer in a browser without idle callbacks', () => {
    vi.stubGlobal('requestIdleCallback', undefined);
    const run = vi.fn();
    whenIdle(run, { timeout: 5000, otherwise: 200 });
    whenIdle(run, { otherwise: 200 })();
    vi.advanceTimersByTime(199);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
