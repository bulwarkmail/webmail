import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTimeout } from '../timeout';

describe('withTimeout', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it("rejects with the caller's error once the time is up", async () => {
    const late = new Error('late');
    const result = expect(withTimeout(new Promise(() => {}), 100, () => late)).rejects.toBe(late);
    await vi.advanceTimersByTimeAsync(100);
    await result;
  });

  it('passes on the outcome and leaves no timer behind', async () => {
    const failed = new Error('failed');
    await expect(withTimeout(Promise.resolve('ok'), 100, () => new Error('late'))).resolves.toBe('ok');
    await expect(withTimeout(Promise.reject(failed), 100, () => new Error('late'))).rejects.toBe(failed);
    expect(vi.getTimerCount()).toBe(0);
  });
});
