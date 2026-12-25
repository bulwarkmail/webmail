// Counters the hook buses of the data surfaces move on when a plugin's
// handler comes or goes (lib/plugin-hooks.ts), so the reader asks the
// plugins again. A leaf module: the buses import it, and the surfaces read it,
// without the two importing each other.

import { createListeners } from '../listeners';

export type SurfaceSignal = 'reader-notices' | 'detail-rows';

const versions: Record<SurfaceSignal, number> = { 'reader-notices': 0, 'detail-rows': 0 };
const listeners = createListeners();

export function surfaceSignalVersion(signal: SurfaceSignal): number {
  return versions[signal];
}

/** A handler of the surface's hook came or went (or a plugin started giving data). */
export function bumpSurfaceSignal(signal: SurfaceSignal): void {
  versions[signal] += 1;
  listeners.notify();
}

export const subscribeSurfaceSignals = listeners.subscribe;
