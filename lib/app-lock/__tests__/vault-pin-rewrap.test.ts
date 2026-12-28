/**
 * An unlock in the desktop app rewraps a PIN record from before main's secret (`peppered`). A PIN
 * change that lands between that rewrap's read and its write must stay: the rewrap writes only
 * over the PIN wrap that opened.
 */

import 'fake-indexeddb/auto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { preloadSealing } from '../sealing-code';
import { createVault, deleteVault, openVaultWithPin, readVault, rotateVaultKey } from '../vault';
import { realShell, shell, stepWithSecret } from './helpers/desktop-shell';

// PBKDF2 at the app's 600,000 rounds takes seconds per PIN; vault.test.ts checks that count.
vi.mock('../crypto', async (original) => ({ ...(await original<typeof import('../crypto')>()), PBKDF2_ITERATIONS: 1_000 }));

const PIN = 'correct-pin';
const NEW_PIN = 'changed-pin-77';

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
  realShell(async (data) => {
    calls += 1;
    // The first trip through main is the rewrap's: a PIN change runs to its end before main answers.
    if (calls === 1) newRaw = await rotateVaultKey(NEW_PIN, oldRaw);
    return stepWithSecret(data);
  });
  await openVaultWithPin(PIN);
  expect(newRaw).not.toBeNull();
  expect(Array.from(await openVaultWithPin(NEW_PIN))).toEqual(Array.from(newRaw!));
});
