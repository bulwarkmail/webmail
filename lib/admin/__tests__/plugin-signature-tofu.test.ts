// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// A bundle without a stored signature used to be signed on its first
// request (trust on first use). Whoever could write the bundle store could
// then swap a bundle, delete its signature and have the server sign the new
// code. Requests now sign nothing: the bundle is served without a
// signature, and browsers refuse it (bundle-fetch.ts); the one-time backfill
// at start (plugin-signature-backfill.ts) covers installs older than 1.15.0.

vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/admin/plugin-dev', () => ({ getDevPlugin: vi.fn(async () => null), readDevBundle: vi.fn() }));

let dir: string;
const plugins = () => path.join(dir, 'config', 'plugins');

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-sig-tofu-'));
  const pem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  writeFileSync(path.join(dir, 'key.pem'), pem);
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', path.join(dir, 'key.pem'));
  mkdirSync(plugins(), { recursive: true });
  writeFileSync(path.join(plugins(), 'registry.json'), JSON.stringify({
    plugins: [{ id: 'demo', name: 'Demo', version: '1.0.0', enabled: true, entrypoint: 'index.js', permissions: [], tier: 'privileged' }],
  }));
  writeFileSync(path.join(plugins(), 'demo.js'), 'code()');
  vi.resetModules();
  (await import('../plugin-signing')).invalidatePluginSigningCache();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('a bundle without a stored signature', () => {
  it('is served without one, and the request signs nothing', async () => {
    const { getPluginSignature } = await import('../plugin-bundle-signatures');
    await expect(getPluginSignature('demo', 'code()')).resolves.toBeNull();

    const { GET } = await import('@/app/api/admin/plugins/[id]/bundle/route');
    const res = await GET(new NextRequest('http://localhost/api/admin/plugins/demo/bundle'), { params: Promise.resolve({ id: 'demo' }) });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe('code()');
    expect(res.headers.get('x-bundle-signature')).toBeNull();
    expect(res.headers.get('x-bundle-frame-signature')).toBeNull();

    const signature = await (await import('@/app/api/admin/plugins/[id]/bundle/signature/route')).GET(
      new NextRequest('http://localhost/api/admin/plugins/demo/bundle/signature'), { params: Promise.resolve({ id: 'demo' }) });
    expect(await signature.json()).toMatchObject({ signatures: [] });

    expect(existsSync(path.join(plugins(), 'demo.sig'))).toBe(false);
    expect(existsSync(path.join(plugins(), 'demo.sig.json'))).toBe(false);
  });
});
