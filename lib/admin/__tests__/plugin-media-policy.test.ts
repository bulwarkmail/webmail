// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

// #2274: what opens the camera and microphone in the page's Permissions-Policy header.

vi.mock('../third-party-mode', () => ({ isNoThirdPartyTrafficOn: vi.fn(async () => false) }));
vi.mock('../plugin-dev', () => ({ listDevPlugins: vi.fn(async () => []) }));

const CALLS = {
  id: 'calls', name: 'Calls', version: '1.0.0', author: 'a', description: '', type: 'hook', tier: 'privileged' as const,
  permissions: ['crypto:full', 'media:microphone'], entrypoint: 'index.js', enabled: true, installedAt: 'x', updatedAt: 'x',
};
const CLOSED = { camera: false, microphone: false };

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-media-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
  vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', '');
  for (const key of ['bulwark.admin.pluginMedia', 'bulwark.admin.pluginSigning']) delete (globalThis as Record<symbol, unknown>)[Symbol.for(key)];
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function modules() {
  return { ...(await import('../plugin-media-policy')), ...(await import('../plugin-registry')) };
}

describe('the camera and microphone for plugin frames', () => {
  it('are open only while an enabled privileged plugin declares them', async () => {
    const m = await modules();
    expect(await m.getEnabledPluginMedia()).toEqual(CLOSED);
    await m.savePlugin(CALLS, 'code()');
    expect(await m.getEnabledPluginMedia()).toEqual({ camera: false, microphone: true });
    await m.updatePluginMeta('calls', { enabled: false });
    expect(await m.getEnabledPluginMedia()).toEqual(CLOSED);
  });

  it.each([
    ['an untrusted plugin', { tier: undefined }],
    ['a privileged one without crypto:full, whose tier is refused', { permissions: ['media:microphone', 'media:camera'] }],
    ['one that declares neither', { permissions: ['crypto:full', 'media:screen', 'ui:fullscreen'] }],
  ])('stay closed for %s', async (_, overrides) => {
    const m = await modules();
    await m.savePlugin({ ...CALLS, ...overrides } as never, 'code()');
    expect(await m.getEnabledPluginMedia()).toEqual(CLOSED);
  });

  it('stay closed for a permission written into the registry after the install', async () => {
    const m = await modules();
    await m.savePlugin({ ...CALLS, permissions: ['crypto:full'] }, 'code()');
    const file = path.join(dir, 'plugins', 'registry.json');
    const registry = JSON.parse(readFileSync(file, 'utf8')) as { plugins: Array<{ permissions: string[] }> };
    registry.plugins[0].permissions.push('media:camera');
    writeFileSync(file, JSON.stringify(registry));
    expect(await m.getEnabledPluginMedia()).toEqual(CLOSED);
  });
});
