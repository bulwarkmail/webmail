import { act } from '@testing-library/react';
import { vi } from 'vitest';

export const MIN = 60_000;
export const ACCOUNT = 'acc';
export const START = Date.UTC(2026, 10, 10, 9);
/** When the alert of `event()` is due. */
export const FIRE = START - 15 * MIN;
const ALERT = { '@type': 'Alert', action: 'display', trigger: { '@type': 'OffsetTrigger', offset: '-PT15M' } };

/** A meeting at START with one alert, at FIRE. */
export function event(partial: Record<string, unknown> = {}) {
  return { id: 'e1', uid: 'uid-1', title: 'Standup', start: '2026-11-10T10:00:00', timeZone: 'Europe/Berlin', duration: 'PT30M', alerts: { a: ALERT }, ...partial };
}

export function setVisibility(state: 'visible' | 'hidden') {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
}

/** Moves the fake clock on. */
export async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
