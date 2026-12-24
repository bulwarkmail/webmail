import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { ProTabInFrontContext } from '@/hooks/use-pane-context';
import type { Email } from '@/lib/jmap/types';
import { useSettingsStore } from '@/stores/settings-store';
import { useMarkReadWhenShown } from '../use-mark-read-when-shown';

// A message in a Pro tab behind another one is mounted, but nobody has seen it.

const email = { id: 'm1', keywords: {} } as unknown as Email;
let inFront = true;
const wrapper = ({ children }: { children: ReactNode }) => (
  <ProTabInFrontContext.Provider value={inFront}>{children}</ProTabInFrontContext.Provider>
);

beforeEach(() => {
  vi.useFakeTimers();
  useSettingsStore.setState({ markAsReadDelay: 3000 });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('marking read in a Pro tab', () => {
  it('does not happen while the tab is hidden, and starts when it comes to the front', () => {
    inFront = false;
    const mark = vi.fn();
    const { rerender } = renderHook(() => useMarkReadWhenShown(email, true, mark), { wrapper });
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(mark).not.toHaveBeenCalled();

    inFront = true;
    rerender();
    act(() => { vi.advanceTimersByTime(3000); });
    expect(mark).toHaveBeenCalledWith('m1', true, { automatic: true });
  });

  it('stops when the tab is hidden before the delay is over', () => {
    inFront = true;
    const mark = vi.fn();
    const { rerender } = renderHook(() => useMarkReadWhenShown(email, true, mark), { wrapper });
    act(() => { vi.advanceTimersByTime(2000); });
    inFront = false;
    rerender();
    act(() => { vi.advanceTimersByTime(60_000); });
    expect(mark).not.toHaveBeenCalled();
  });
});
