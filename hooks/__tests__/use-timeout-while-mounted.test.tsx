import { describe, it, expect, afterEach, vi } from 'vitest';
import { StrictMode } from 'react';
import { renderHook } from '@testing-library/react';
import { useTimeoutWhileMounted } from '@/hooks/use-timeout-while-mounted';

describe('useTimeoutWhileMounted', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('runs the callback after the delay while the component is mounted', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const { result } = renderHook(() => useTimeoutWhileMounted());

    result.current(callback, 500);
    vi.advanceTimersByTime(499);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledTimes(1);
  });

  it('drops every pending callback when the component unmounts', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const { result, unmount } = renderHook(() => useTimeoutWhileMounted());

    result.current(callback, 500);
    result.current(callback, 800);
    unmount();
    vi.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  // An action still running when the component goes asks for its timer in
  // a `finally`, after the unmount.
  it('starts no timer once the component is gone', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const { result, unmount } = renderHook(() => useTimeoutWhileMounted());

    unmount();
    result.current(callback, 400);
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(1000);
    expect(callback).not.toHaveBeenCalled();
  });

  it('keeps working when React mounts the component twice', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    const { result } = renderHook(() => useTimeoutWhileMounted(), { wrapper: StrictMode });

    result.current(callback, 100);
    vi.advanceTimersByTime(100);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
