import { vi } from 'vitest';

/** The desktop app's side of the app lock, put on `window.bulwarkDesktop`. */

function install(appLock: object): void {
  (window as unknown as { bulwarkDesktop: unknown }).bulwarkDesktop = { version: 1, platform: 'win32', appLock };
}

/** A shell from before the calls were handed out once: anyone on the page can wrap and unwrap. */
export function shell(overrides: Record<string, unknown> = {}) {
  const appLock = {
    status: vi.fn(async () => ({ locked: false, enrolled: false, os: null, osEnrolled: false, wrap: true })),
    wrap: vi.fn(async (data: Uint8Array) => Uint8Array.from([9, ...data])),
    unwrap: vi.fn(async (data: Uint8Array) => (data[0] === 9 ? data.slice(1) : null)),
    ...overrides,
  };
  install(appLock);
  return appLock;
}

type PinAnswer = { ok: true; bytes: Uint8Array } | { ok: false; blockedUntil?: number };

/** Main's secret mixed in: the same guess gives the same bytes, and only main can make them. */
export function stepWithSecret(data: Uint8Array): PinAnswer {
  return { ok: true, bytes: data.map((byte) => byte ^ 0x5a) };
}

/** What the real preload does: wrap, unwrap and a PIN step only for whoever claims first. */
export function realShell(answer: (data: Uint8Array) => PinAnswer | Promise<PinAnswer> = stepWithSecret) {
  let claimed = false;
  const step = vi.fn(async (data: Uint8Array) => answer(data));
  const appLock = {
    status: vi.fn(async () => ({ locked: false, enrolled: false, os: null, osEnrolled: false, wrap: true })),
    prove: vi.fn(async () => true),
    claim: vi.fn(() => {
      if (claimed) return null;
      claimed = true;
      return {
        lock: () => {},
        osUnlock: async () => ({ ok: false }),
        wrap: async (data: Uint8Array) => Uint8Array.from([9, ...data]),
        unwrap: async (data: Uint8Array) => (data[0] === 9 ? data.slice(1) : null),
        pinStep: step,
      };
    }),
  };
  install(appLock);
  return { appLock, step };
}
