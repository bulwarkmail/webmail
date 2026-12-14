import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useSettingsStore } from '@/stores/settings-store';

// The day and week views open an hour before now. Scrolled exactly to that
// hour's line, its label (centred on the line) was cut in half under the
// sticky day header on the phone.

vi.mock('@/lib/timezone', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/timezone')>()),
  displayNow: () => new Date(2026, 9, 28, 10, 30),
}));

const { useDisplayHours } = await import('../use-display-hours');

const initial = useSettingsStore.getState();
afterEach(() => { useSettingsStore.setState(initial, true); });

describe('useDisplayHours opening scroll', () => {
  it('opens a little above the hour before now, so its label shows whole', () => {
    useSettingsStore.setState({ calendarLimitHours: true, calendarDayStartHour: 8, calendarDayEndHour: 20 } as never);
    // A pane much shorter than the hours: rows keep the minimum height.
    const pane = { scrollTop: 0, clientHeight: 300 } as unknown as HTMLElement;
    renderHook(() => useDisplayHours({ scrollRef: { current: pane }, minHourHeight: 64 }));

    const nineOClockLine = (9 - 8) * 64;
    expect(pane.scrollTop).toBeGreaterThan(0);
    // The label's top half reaches about 6px above the line.
    expect(pane.scrollTop).toBeLessThanOrEqual(nineOClockLine - 6);
    expect(pane.scrollTop).toBeGreaterThan(nineOClockLine - 32);
  });
});

// After saving an event at 07:00 the day view stood at 13:00, an hour
// before now. Closing the editor moves the grid again right after, so the
// saved event is brought into view once more after that.
describe('useDisplayHours after saving an event', () => {
  const nextFrames = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 0))));

  it('shows the saved event, also when the grid is moved once the editor closes', async () => {
    useSettingsStore.setState({ calendarLimitHours: false } as never);
    const pane = { scrollTop: 0, clientHeight: 600 } as unknown as HTMLElement;
    const { rerender } = renderHook(
      ({ revealAt }) => useDisplayHours({ scrollRef: { current: pane }, minHourHeight: 64, revealAt }),
      { initialProps: { revealAt: null as { minutes: number; nonce: number } | null } },
    );
    // Opened an hour before now (10:30, see the mock above).
    expect(pane.scrollTop).toBeGreaterThan(8 * 64);
    rerender({ revealAt: { minutes: 7 * 60, nonce: 1 } });
    expect(pane.scrollTop).toBeLessThanOrEqual(7 * 64);
    expect(pane.scrollTop).toBeGreaterThan(6 * 64);
    // The editor closing scrolls the grid back to where it was.
    pane.scrollTop = 9 * 64;
    await nextFrames();
    expect(pane.scrollTop).toBeLessThanOrEqual(7 * 64);
    expect(pane.scrollTop).toBeGreaterThan(6 * 64);
  });

  it('shows a saved event outside the shown hours, also when the grid is moved once the editor closes', async () => {
    useSettingsStore.setState({ calendarLimitHours: true, calendarDayStartHour: 8, calendarDayEndHour: 20 } as never);
    const pane = { scrollTop: 0, clientHeight: 600 } as unknown as HTMLElement;
    const { rerender } = renderHook(
      ({ revealAt }) => useDisplayHours({ scrollRef: { current: pane }, minHourHeight: 64, revealAt }),
      { initialProps: { revealAt: null as { minutes: number; nonce: number } | null } },
    );
    rerender({ revealAt: { minutes: 7 * 60, nonce: 1 } });
    // The whole day opens, its rows now start at midnight. The editor
    // closing scrolls the grid away again.
    pane.scrollTop = 13 * 64;
    await nextFrames();
    expect(pane.scrollTop).toBeLessThanOrEqual(7 * 64);
    expect(pane.scrollTop).toBeGreaterThan(6 * 64);
  });

  it('leaves the grid alone once the user scrolls', async () => {
    useSettingsStore.setState({ calendarLimitHours: false } as never);
    const listeners: Record<string, () => void> = {};
    const pane = {
      scrollTop: 0,
      clientHeight: 600,
      addEventListener: (type: string, fn: () => void) => { listeners[type] = fn; },
      removeEventListener: () => {},
    } as unknown as HTMLElement;
    const { rerender } = renderHook(
      ({ revealAt }) => useDisplayHours({ scrollRef: { current: pane }, minHourHeight: 64, revealAt }),
      { initialProps: { revealAt: null as { minutes: number; nonce: number } | null } },
    );
    rerender({ revealAt: { minutes: 7 * 60, nonce: 1 } });
    listeners.wheel?.();
    pane.scrollTop = 15 * 64;
    await nextFrames();
    expect(pane.scrollTop).toBe(15 * 64);
  });
});
