import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLatestRequest } from '../use-latest-request';

describe('useLatestRequest', () => {
  it('keeps a request for the key on screen until a newer one for that key begins', () => {
    const { result } = renderHook(() => useLatestRequest('a'));
    const first = result.current('a');
    expect(first()).toBe(true);
    const second = result.current('a');
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  it('drops a request for an old key even when it started last', () => {
    const { result, rerender } = renderHook(({ key }) => useLatestRequest(key), { initialProps: { key: 'a' } });
    rerender({ key: 'b' });
    const forB = result.current('b');
    // A follow-up from the old screen, started after the new screen's load.
    const forA = result.current('a');
    expect(forA()).toBe(false);
    expect(forB()).toBe(true);
  });

  it('takes the answer again when its key comes back on screen', () => {
    const { result, rerender } = renderHook(({ key }) => useLatestRequest(key), { initialProps: { key: 'a' } });
    const forA = result.current('a');
    rerender({ key: 'b' });
    expect(forA()).toBe(false);
    rerender({ key: 'a' });
    expect(forA()).toBe(true);
  });

  it('compares array keys by their parts, objects by identity', () => {
    const clientA = {};
    const clientB = {};
    const { result, rerender } = renderHook(({ key }) => useLatestRequest(key), { initialProps: { key: [clientA, 'relay'] as unknown[] } });
    const forA = result.current([clientA, 'relay']);
    expect(forA()).toBe(true);
    rerender({ key: [clientB, 'relay'] });
    expect(forA()).toBe(false);
    expect(result.current([clientB, 'relay'])()).toBe(true);
  });

  it('returns the same begin function on every render', () => {
    const { result, rerender } = renderHook(({ key }) => useLatestRequest(key), { initialProps: { key: 1 } });
    const begin = result.current;
    rerender({ key: 2 });
    expect(result.current).toBe(begin);
  });
});
