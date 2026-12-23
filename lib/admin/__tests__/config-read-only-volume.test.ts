// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// The config folder mounted read-only without ADMIN_CONFIG_READONLY.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const refuse = async () => { throw Object.assign(new Error('EROFS: read-only file system'), { code: 'EROFS' }); };
  const readOnly = { mkdir: refuse, writeFile: refuse, open: refuse, rename: refuse };
  return { ...actual, default: { ...actual, ...readOnly }, ...readOnly };
});

import { configManager } from '../config-manager';

let dir: string;
beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-config-read-only-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ appName: 'Mail' }));
  writeFileSync(path.join(dir, 'policy.json'), JSON.stringify({ features: { calendarEnabled: true } }));
  await configManager.load();
});
afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('a save that the volume refuses', () => {
  it('leaves the running configuration as it was', async () => {
    await expect(configManager.setAdminConfig({ appName: 'Other' })).rejects.toMatchObject({ code: 'EROFS' });
    expect(configManager.get('appName')).toBe('Mail');
    await expect(configManager.markSetupComplete()).rejects.toMatchObject({ code: 'EROFS' });
    expect(configManager.isSetupComplete()).toBe(false);
  });

  it('leaves the policy as it was', async () => {
    const policy = configManager.getPolicy();
    await expect(configManager.setPolicy({ ...policy, features: { ...policy.features, calendarEnabled: false } })).rejects.toMatchObject({ code: 'EROFS' });
    expect(configManager.getPolicy().features.calendarEnabled).toBe(true);
  });
});
