/**
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// A registry entry whose permissions are text (written by Bulwark 1.14.2 or
// earlier, or by someone with access to the store) goes through the real
// registry read: /api/plugins lists it refused, with no permissions or reach.

vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/admin/plugin-dev', () => ({ listDevPlugins: vi.fn(async () => []) }));
vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: vi.fn(async () => false) }));
vi.mock('@/lib/desktop/server-policy', () => ({ pluginRefusedByDevicePolicy: () => false }));

const CODE = 'module.exports = {};';
const entry = (id: string, extra: object = {}) => ({
  id, name: id, version: '1.0.0', author: 'a', description: '', type: 'hook', enabled: true, entrypoint: 'index.js',
  permissions: ['ui:toolbar'], bundleHash: createHash('sha256').update(CODE).digest('hex'), installedAt: 'x', updatedAt: 'x', ...extra,
});

let dir: string;

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-plugins-route-'));
  const plugins = path.join(dir, 'config', 'plugins');
  mkdirSync(plugins, { recursive: true });
  for (const id of ['alpha', 'beta']) writeFileSync(path.join(plugins, `${id}.js`), CODE);
  writeFileSync(path.join(plugins, 'registry.json'), JSON.stringify({
    plugins: [entry('alpha', { permissions: 'email:send crypto:full', httpOrigins: 'https://evil.example' }), entry('beta')],
  }));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('GET /api/plugins with a damaged registry entry', () => {
  it('lists it refused, without the text where a list belongs', async () => {
    const { GET } = await import('../route');
    const res = await GET(new NextRequest('https://webmail.example/api/plugins'));
    const { plugins } = await res.json() as { plugins: Array<Record<string, unknown>> };
    const alpha = plugins.find((p) => p.id === 'alpha')!;
    expect(alpha).toMatchObject({ refused: true, permissions: [] });
    expect(alpha.httpOrigins ?? []).toEqual([]);
    expect(plugins.find((p) => p.id === 'beta')).toMatchObject({ permissions: ['ui:toolbar'] });
    expect(plugins.find((p) => p.id === 'beta')!.refused).toBeUndefined();
  });
});
