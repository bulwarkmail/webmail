import { act, renderHook } from '@testing-library/react';
import type { TouchEvent } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { useLongPress } from '../use-long-press';

const touching = (fingers: number) => ({
  touches: Array.from({ length: fingers }, () => ({ clientX: 5, clientY: 5 })), preventDefault: vi.fn(),
}) as unknown as TouchEvent;

beforeEach(() => { vi.useFakeTimers(); });
afterEach(() => { vi.useRealTimers(); });

it('takes one finger held down for a long press, and no tap with two', () => {
  const onLongPress = vi.fn();
  const { result } = renderHook(() => useLongPress(onLongPress));

  act(() => {
    result.current.onTouchStart(touching(1));
    result.current.onTouchStart(touching(2));
    result.current.onTouchEnd(touching(1));
    result.current.onTouchEnd(touching(0));
    vi.advanceTimersByTime(1000);
  });
  expect(onLongPress).not.toHaveBeenCalled();

  act(() => {
    result.current.onTouchStart(touching(1));
    vi.advanceTimersByTime(1000);
  });
  expect(onLongPress).toHaveBeenCalledTimes(1);
});
