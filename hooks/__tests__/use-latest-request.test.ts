import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { useLatestRequest } from '../use-latest-request';

describe('useLatestRequest', () => {
  it('keeps a request current until the next one begins', () => {
    const { result } = renderHook(() => useLatestRequest());
    const first = result.current();
    expect(first()).toBe(true);
    const second = result.current();
    expect(first()).toBe(false);
    expect(second()).toBe(true);
  });

  it('returns the same begin function on every render', () => {
    const { result, rerender } = renderHook(() => useLatestRequest());
    const begin = result.current;
    rerender();
    expect(result.current).toBe(begin);
  });

  it('keeps counting across renders', () => {
    const { result, rerender } = renderHook(() => useLatestRequest());
    const first = result.current();
    rerender();
    result.current();
    expect(first()).toBe(false);
  });
});
