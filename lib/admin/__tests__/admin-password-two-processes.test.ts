// @vitest-environment node
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// During an update the old and the new container run on one data volume
// for a minute or two. A password change or a sign-out in one of them has
// to count in the other, and neither may write the other's change away.
// The other process is played here by writing the files under the cache.

const dir = await vi.hoisted(async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'bw-admin-two-'));
  mkdirSync(join(root, 'config'));
  mkdirSync(join(root, 'state'));
  process.env.ADMIN_CONFIG_DIR = join(root, 'config');
  process.env.ADMIN_STATE_DIR = join(root, 'state');
  return root;
});

import {
  isAdminSessionRevoked, resetAdminCacheForTests, revokeAdminSession, setInitialAdminPassword, verifyAdminPassword,
} from '../password';

const adminJson = path.join(dir, 'config', 'admin.json');
const stateJson = path.join(dir, 'state', 'admin-state.json');

afterEach(() => resetAdminCacheForTests());
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('admin password and state with a second process on the same volume', () => {
  it('takes a password the other process set', async () => {
    await setInitialAdminPassword('first-password-1');
    const first = readFileSync(adminJson, 'utf8');
    await setInitialAdminPassword('second-password-2', { allowOverwrite: true });
    expect(await verifyAdminPassword('second-password-2')).toBe(true);

    writeFileSync(adminJson, first);
    expect(await verifyAdminPassword('first-password-1')).toBe(true);
    expect(await verifyAdminPassword('second-password-2')).toBe(false);
  });

  it('sees a sign-out of the other process and keeps it when signing out itself', async () => {
    await setInitialAdminPassword('first-password-1', { allowOverwrite: true });
    const exp = Math.floor(Date.now() / 1000) + 3600;
    expect(await isAdminSessionRevoked('other-sid')).toBe(false);

    const state = JSON.parse(readFileSync(stateJson, 'utf8'));
    writeFileSync(stateJson, JSON.stringify({ ...state, revokedSessions: { 'other-sid': exp } }));
    expect(await isAdminSessionRevoked('other-sid')).toBe(true);

    await revokeAdminSession('own-sid', exp);
    const written = JSON.parse(readFileSync(stateJson, 'utf8'));
    expect(Object.keys(written.revokedSessions).sort()).toEqual(['other-sid', 'own-sid']);
  });
});

describe('a setup whose admin.json cannot be written', () => {
  it('does not take the password it could not save', async () => {
    rmSync(adminJson, { force: true });
    // A folder where the temp file goes: the write fails, as on a full disk.
    mkdirSync(`${adminJson}.tmp`);
    try {
      await expect(setInitialAdminPassword('unsaved-password-1')).rejects.toThrow();
      expect(await verifyAdminPassword('unsaved-password-1')).toBe(false);
    } finally {
      rmSync(`${adminJson}.tmp`, { recursive: true });
    }
    // Running the setup again once there is room works.
    expect(await setInitialAdminPassword('saved-password-2')).toBe(true);
    expect(await verifyAdminPassword('saved-password-2')).toBe(true);
  });
});
