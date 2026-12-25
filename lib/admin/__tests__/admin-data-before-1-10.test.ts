// @vitest-environment node
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';

// Upgrades start at 1.10.0, whose first boot had already split the admin
// data (1.7.0) and carried the unified mailbox gate over (1.7.8). Data left
// in the older shapes is read as it is: nothing converts it, and the app
// still starts.

const dir = await vi.hoisted(async () => {
  const { mkdtempSync, mkdirSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const root = mkdtempSync(join(tmpdir(), 'bw-admin-before-1-10-'));
  mkdirSync(join(root, 'config'));
  process.env.ADMIN_CONFIG_DIR = join(root, 'config');
  process.env.ADMIN_STATE_DIR = join(root, 'state');
  process.env.ADMIN_PASSWORD = 'admin-password';
  return root;
});

import { initAdminPassword, resetAdminCacheForTests, verifyAdminPassword } from '../password';
import { configManager } from '../config-manager';

const configFile = (name: string) => path.join(dir, 'config', name);

afterEach(() => {
  resetAdminCacheForTests();
});

afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
});

describe('admin data from before 1.10.0', () => {
  it('an admin.json that still holds its timestamps (layout before 1.7.0) signs the admin in', async () => {
    await expect(initAdminPassword()).resolves.toBe(true);
    const { passwordHash } = JSON.parse(readFileSync(configFile('admin.json'), 'utf-8'));
    writeFileSync(configFile('admin.json'), JSON.stringify({
      passwordHash, createdAt: '2026-01-01T00:00:00.000Z', lastLogin: '2026-02-01T00:00:00.000Z',
    }));
    writeFileSync(configFile('audit.log'), '{"ts":"2026-01-01T00:00:00.000Z","action":"login"}\n');
    delete process.env.ADMIN_PASSWORD;
    resetAdminCacheForTests();

    await expect(initAdminPassword()).resolves.toBe(true);
    expect(await verifyAdminPassword('admin-password')).toBe(true);
    expect(await verifyAdminPassword('wrong')).toBe(false);
  });

  it('a policy with cross views on and no cross-account gate (before 1.7.8) uses the current default, while an explicit false stays off', async () => {
    writeFileSync(configFile('policy.json'), JSON.stringify({ features: { crossUnreadViewEnabled: true }, restrictions: {} }));
    await configManager.reload();
    const policy = configManager.getPolicy();
    expect(policy.features.crossUnreadViewEnabled).toBe(true);
    expect(policy.features.unifiedCrossAccountEnabled).toBe(true);
    expect(policy.features.crossStarredViewEnabled).toBe(false);

    writeFileSync(configFile('policy.json'), JSON.stringify({ features: { unifiedCrossAccountEnabled: false }, restrictions: {} }));
    await configManager.reload();
    expect(configManager.getPolicy().features.unifiedCrossAccountEnabled).toBe(false);
  });

  it('the old All mail gate turns the current one on until the admin turns that off', async () => {
    writeFileSync(configFile('policy.json'), JSON.stringify({ features: { allMailViewEnabled: true }, restrictions: {} }));
    await configManager.reload();
    const policy = configManager.getPolicy();
    expect(policy.features.crossAllViewEnabled).toBe(true);

    await configManager.setPolicy({ ...policy, features: { ...policy.features, crossAllViewEnabled: false } });
    await configManager.reload();
    expect(configManager.getPolicy().features.crossAllViewEnabled).toBe(false);
  });
});
