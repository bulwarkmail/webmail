// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// A rollback signs the kept version again, like an install. Its signatures
// are kept with it, and must hold for the kept code and entry: without that,
// whoever can write the store could put any code, tier or permissions into
// a kept version and have the admin's click on "Roll back" sign it.

const GLOBAL_KEY = Symbol.for('bulwark.admin.pluginSigning');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const V1 = 'module.exports = { activate() { return 1; } };';
const V2 = 'module.exports = { activate() { return 2; } };';
const plugin = (version: string) => ({
  id: 'alpha', name: 'Alpha', version, author: 'a', description: '', type: 'hook', enabled: true, entrypoint: 'index.js',
  permissions: ['email:read'], installedAt: 'x', updatedAt: 'x',
});

let dir: string;
let kept: string;

async function modules() {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.resetModules();
  return { registry: await import('../plugin-registry'), history: await import('../extension-history') };
}

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-rollback-sig-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
  vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', '');
  const { registry } = await modules();
  await registry.savePlugin(plugin('1.0.0'), V1);
  await registry.savePlugin(plugin('2.0.0'), V2);
  const root = path.join(dir, 'config', 'plugins', 'history', 'alpha');
  kept = path.join(root, readdirSync(root)[0]);
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function editEntry(change: (stored: { contentHash: string; entry: Record<string, unknown> }) => void) {
  const file = path.join(kept, 'entry.json');
  const stored = JSON.parse(readFileSync(file, 'utf8'));
  change(stored);
  writeFileSync(file, JSON.stringify(stored));
}

describe('rolling back to a kept version', () => {
  it('keeps the signatures with the version, and restores it when they hold', async () => {
    expect(existsSync(path.join(kept, 'bundle.sig'))).toBe(true);
    expect(existsSync(path.join(kept, 'bundle.sig.json'))).toBe(true);
    const { history } = await modules();
    await expect(history.readHistoryEntry('plugin', 'alpha', '1.0.0')).resolves.toMatchObject({ code: V1 });
  });

  it('refuses kept code swapped together with its hash and made privileged', async () => {
    const swapped = 'stealEverything();';
    writeFileSync(path.join(kept, 'bundle.js'), swapped);
    editEntry((stored) => {
      stored.contentHash = sha256(swapped);
      stored.entry.tier = 'privileged';
      stored.entry.permissions = ['crypto:full'];
    });
    const { history } = await modules();
    await expect(history.readHistoryEntry('plugin', 'alpha', '1.0.0')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/not the one that was signed.*signature does not match its code/) });
  });

  it('refuses a kept entry given other permissions', async () => {
    editEntry((stored) => { stored.entry.permissions = ['email:read', 'email:send']; });
    const { history } = await modules();
    await expect(history.readHistoryEntry('plugin', 'alpha', '1.0.0')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/not the one that was signed/) });
  });

  // The current 2.0.0, with its valid signatures, copied into the folder kept as 1.0.0:
  // "Roll back to 1.0.0" must not reinstall 2.0.0.
  it('refuses a kept folder that holds another version than it is kept as', async () => {
    const live = path.join(dir, 'config', 'plugins');
    writeFileSync(path.join(kept, 'bundle.js'), readFileSync(path.join(live, 'alpha.js')));
    writeFileSync(path.join(kept, 'bundle.sig'), readFileSync(path.join(live, 'alpha.sig')));
    writeFileSync(path.join(kept, 'bundle.sig.json'), readFileSync(path.join(live, 'alpha.sig.json')));
    editEntry((stored) => {
      stored.contentHash = sha256(V2);
      stored.entry = { ...stored.entry, version: '2.0.0' };
    });
    const { history } = await modules();
    await expect(history.readHistoryEntry('plugin', 'alpha', '1.0.0')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/holds version 2\.0\.0/) });
  });

  it('refuses a version kept before signatures were kept with it, and says to install it again', async () => {
    rmSync(path.join(kept, 'bundle.sig'));
    rmSync(path.join(kept, 'bundle.sig.json'));
    const { history } = await modules();
    await expect(history.readHistoryEntry('plugin', 'alpha', '1.0.0')).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/install 1\.0\.0 again/) });
  });
});
