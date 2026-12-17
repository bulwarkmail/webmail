/**
 * An unlock in the desktop app rewraps a PIN record from before main's secret (`peppered`). A PIN
 * change that lands between that rewrap's read and its write must stay: the rewrap writes only
 * over the PIN wrap that opened.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { preloadSealing } from '../sealing-code';
import { createVault, deleteVault, openVaultWithPin, readVault, rotateVaultKey } from '../vault';

// PBKDF2 at the app's 600,000 rounds takes seconds per PIN; vault.test.ts checks that count.
vi.mock('../crypto', async (original) => ({ ...(await original<typeof import('../crypto')>()), PBKDF2_ITERATIONS: 1_000 }));

const PIN = 'correct-pin';
const NEW_PIN = 'changed-pin-77';

function shell(pinStep?: (data: Uint8Array) => Promise<unknown>) {
  let claimed = false;
  const appLock = {
    status: vi.fn(async () => ({ locked: false, enrolled: false, os: null, osEnrolled: false, wrap: true })),
    prove: vi.fn(async () => true),
    wrap: vi.fn(async (data: Uint8Array) => Uint8Array.from([9, ...data])),
    unwrap: vi.fn(async (data: Uint8Array) => (data[0] === 9 ? data.slice(1) : null)),
    claim: vi.fn(() => {
      if (claimed) return null;
      claimed = true;
      return {
        lock: () => {},
        osUnlock: async () => ({ ok: false }),
        wrap: async (data: Uint8Array) => Uint8Array.from([9, ...data]),
        unwrap: async (data: Uint8Array) => (data[0] === 9 ? data.slice(1) : null),
        ...(pinStep ? { pinStep } : {}),
      };
    }),
  };
  (window as unknown as { bulwarkDesktop: unknown }).bulwarkDesktop = { version: 1, platform: 'win32', appLock };
}

beforeEach(async () => {
  await deleteVault();
  await preloadSealing();
});

afterEach(() => {
  delete (window as unknown as { bulwarkDesktop?: unknown }).bulwarkDesktop;
});

it('the rewrap with main\'s secret at an unlock does not undo a PIN change made meanwhile', async () => {
  shell();
  const oldRaw = await createVault(PIN);
  expect((await readVault())!.pin.pepper).toBeUndefined();
  delete (window as unknown as { bulwarkDesktop?: unknown }).bulwarkDesktop;

  let calls = 0;
  let newRaw: Uint8Array | null = null;
  shell(async (data: Uint8Array) => {
    calls += 1;
    // The first trip through main is the rewrap's: a PIN change runs to its end before main answers.
    if (calls === 1) newRaw = await rotateVaultKey(NEW_PIN, oldRaw);
    return { ok: true, bytes: data.map((byte) => byte ^ 0x5a) };
  });
  await openVaultWithPin(PIN);
  expect(newRaw).not.toBeNull();
  expect(Array.from(await openVaultWithPin(NEW_PIN))).toEqual(Array.from(newRaw!));
});
