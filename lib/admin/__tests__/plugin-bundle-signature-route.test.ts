// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';

// The signature document of a bundle: every signature the server makes for
// it, in a body, because a hybrid signature is too large for a header. The
// frame signatures come for privileged plugins only, as on the bundle route.

const mocks = vi.hoisted(() => ({
  plugin: null as Record<string, unknown> | null,
  dev: null as { plugin: Record<string, unknown> } | null,
  signedIn: true,
  hybrid: true,
}));
vi.mock('@/lib/admin/plugin-registry', () => ({
  getPlugin: vi.fn(async () => mocks.plugin),
  getPluginBundle: vi.fn(async () => 'CODE'),
  getPluginSignature: vi.fn(async () => 'INSTALL-SIG'),
  getPluginHybridSignature: vi.fn(async () => (mocks.hybrid ? { alg: 'mldsa65-ed25519', signature: 'INSTALL-HYBRID' } : null)),
  isBundleMismatch: () => false,
}));
vi.mock('@/lib/admin/plugin-dev', () => ({
  getDevPlugin: vi.fn(async () => mocks.dev),
  readDevBundle: vi.fn(async () => 'DEV CODE'),
}));
vi.mock('@/lib/admin/plugin-signing', () => ({
  signBytes: vi.fn(async (code: string) => `ED(${code})`),
  signBundleHybrid: vi.fn(async (code: string) => (mocks.hybrid ? { alg: 'mldsa65-ed25519', signature: `HYBRID(${code})` } : null)),
  signPrivilegedFrameBundle: vi.fn(async (code: string) => `FRAME(${code})`),
  signPrivilegedFrameBundleHybrid: vi.fn(async (code: string) => (mocks.hybrid ? { alg: 'mldsa65-ed25519', signature: `FRAME-HYBRID(${code})` } : null)),
}));
vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => mocks.signedIn) }));
vi.mock('@/lib/desktop/server-policy', () => ({ devicePolicyPluginRefusal: () => null }));

import { GET } from '@/app/api/admin/plugins/[id]/bundle/signature/route';

const PLUGIN = {
  id: 'pp', name: 'P', version: '1.0.0', author: 'a', description: '', type: 'hook',
  permissions: [], entrypoint: 'index.js', enabled: true, bundleHash: 'h1',
};
const PRIVILEGED = { ...PLUGIN, tier: 'privileged', permissions: ['crypto:full'] };

async function signatures(): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await GET(new NextRequest('http://localhost:3000/api/admin/plugins/pp/bundle/signature?v=h1'), { params: Promise.resolve({ id: 'pp' }) });
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  mocks.plugin = null;
  mocks.dev = null;
  mocks.signedIn = true;
  mocks.hybrid = true;
});

describe('the signature document of a bundle', () => {
  it('lists the signatures of the install under their algorithms', async () => {
    mocks.plugin = { ...PLUGIN };
    const { status, body } = await signatures();

    expect(status).toBe(200);
    expect(body).toEqual({
      bundleHash: createHash('sha256').update('CODE').digest('hex'),
      signatures: [{ alg: 'ed25519', signature: 'INSTALL-SIG' }, { alg: 'mldsa65-ed25519', signature: 'INSTALL-HYBRID' }],
    });
  });

  it('adds the frame signatures for a privileged plugin', async () => {
    mocks.plugin = { ...PRIVILEGED };
    const { body } = await signatures();

    expect(body.frameSignatures).toEqual([{ alg: 'ed25519', signature: 'FRAME(CODE)' }, { alg: 'mldsa65-ed25519', signature: 'FRAME-HYBRID(CODE)' }]);
  });

  it('lists Ed25519 alone from a server without the hybrid key', async () => {
    mocks.hybrid = false;
    mocks.plugin = { ...PRIVILEGED };
    const { body } = await signatures();

    expect(body.signatures).toEqual([{ alg: 'ed25519', signature: 'INSTALL-SIG' }]);
    expect(body.frameSignatures).toEqual([{ alg: 'ed25519', signature: 'FRAME(CODE)' }]);
  });

  it('signs a plugin from PLUGIN_DEV_DIR as served', async () => {
    mocks.dev = { plugin: { ...PRIVILEGED } };
    const { body } = await signatures();

    expect(body.signatures).toEqual([{ alg: 'ed25519', signature: 'ED(DEV CODE)' }, { alg: 'mldsa65-ed25519', signature: 'HYBRID(DEV CODE)' }]);
    expect(body.frameSignatures).toEqual([{ alg: 'ed25519', signature: 'FRAME(DEV CODE)' }, { alg: 'mldsa65-ed25519', signature: 'FRAME-HYBRID(DEV CODE)' }]);
  });

  it('has the bundle route\'s access rules', async () => {
    mocks.plugin = { ...PLUGIN };
    mocks.signedIn = false;
    expect((await signatures()).status).toBe(401);

    mocks.signedIn = true;
    mocks.plugin = { ...PLUGIN, enabled: false };
    expect((await signatures()).status).toBe(403);
    mocks.plugin = null;
    expect((await signatures()).status).toBe(404);
  });
});
