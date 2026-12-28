// @vitest-environment node
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// EROFS: the config folder mounted read-only without ADMIN_CONFIG_READONLY.
// ENOSPC: the folder takes the lock, and then the file doesn't fit.
const volume = vi.hoisted(() => ({ refuses: 'EROFS' as 'EROFS' | 'ENOSPC' }));
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const refused = (path: unknown) => volume.refuses === 'EROFS' || !String(path).includes('.write-lock');
  const guard = <T extends (...args: never[]) => Promise<unknown>>(fn: T) => ((...args: Parameters<T>) => (refused(args[0])
    ? Promise.reject(Object.assign(new Error(volume.refuses), { code: volume.refuses }))
    : fn(...args))) as T;
  const full = { mkdir: guard(actual.mkdir as never), writeFile: guard(actual.writeFile as never), open: guard(actual.open as never), rename: guard(actual.rename as never) };
  return { ...actual, default: { ...actual, ...full }, ...full };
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

describe.each(['EROFS', 'ENOSPC'] as const)('a save that the volume refuses (%s)', (code) => {
  beforeEach(() => { volume.refuses = code; });

  it('leaves the running configuration as it was', async () => {
    await expect(configManager.setAdminConfig({ appName: 'Other' })).rejects.toMatchObject({ code });
    expect(configManager.get('appName')).toBe('Mail');
    await expect(configManager.markSetupComplete()).rejects.toMatchObject({ code });
    expect(configManager.isSetupComplete()).toBe(false);
  });

  it('leaves the policy as it was', async () => {
    const policy = configManager.getPolicy();
    await expect(configManager.setPolicy({ ...policy, features: { ...policy.features, calendarEnabled: false } })).rejects.toMatchObject({ code });
    expect(configManager.getPolicy().features.calendarEnabled).toBe(true);
  });
});
