// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { NextRequest } from 'next/server';

// The signature document of a bundle: every signature the server made for it
// at install, in a body, because a hybrid signature is too large for a
// header. Frame signatures come from frameSignatures (tested with real keys
// in plugin-bundle-frame-signature.test.ts).

const mocks = vi.hoisted(() => ({
  plugin: null as Record<string, unknown> | null,
  dev: null as { plugin: Record<string, unknown> } | null,
  signedIn: true,
  hybrid: true,
  keys: async (): Promise<boolean> => true,
  frame: vi.fn(async (): Promise<unknown[]> => []),
}));
vi.mock('@/lib/admin/plugin-registry', () => ({
  getPlugin: vi.fn(async () => mocks.plugin),
  getPluginBundle: vi.fn(async () => 'CODE'),
  isBundleMismatch: () => false,
}));
vi.mock('@/lib/admin/plugin-bundle-signatures', () => ({
  getPluginSignature: vi.fn(async () => 'INSTALL-SIG'),
  getPluginHybridSignature: vi.fn(async () => (mocks.hybrid ? { alg: 'mldsa65-ed25519', statement: 'S', signature: 'INSTALL-HYBRID' } : null)),
  frameSignatures: (...args: unknown[]) => mocks.frame(...(args as [])),
  statementFor: (plugin: { id: string }, code: string) => `STATEMENT(${plugin.id},${code})`,
}));
vi.mock('@/lib/admin/plugin-dev', () => ({
  getDevPlugin: vi.fn(async () => mocks.dev),
  readDevBundle: vi.fn(async () => 'DEV CODE'),
}));
vi.mock('@/lib/admin/plugin-signing', () => ({
  hasHybridKey: () => mocks.keys(),
  isSigningKeyMismatch: (e: unknown) => (e as { code?: string } | null)?.code === 'plugin-signing-key-mismatch',
  signBytes: vi.fn(async (code: string) => `ED(${code})`),
  signStatementHybrid: vi.fn(async (statement: string) => (mocks.hybrid ? { alg: 'mldsa65-ed25519', statement, signature: `HYBRID(${statement})` } : null)),
}));
vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => mocks.signedIn) }));
vi.mock('@/lib/desktop/server-policy', () => ({ devicePolicyPluginRefusal: () => null }));

import { GET } from '@/app/api/admin/plugins/[id]/bundle/signature/route';

const PLUGIN = {
  id: 'pp', name: 'P', version: '1.0.0', author: 'a', description: '', type: 'hook',
  permissions: [], entrypoint: 'index.js', enabled: true, bundleHash: 'h1',
};

async function signatures(): Promise<{ status: number; body: Record<string, unknown> }> {
  const response = await GET(new NextRequest('http://localhost:3000/api/admin/plugins/pp/bundle/signature?v=h1'), { params: Promise.resolve({ id: 'pp' }) });
  return { status: response.status, body: await response.json() };
}

beforeEach(() => {
  mocks.plugin = null;
  mocks.dev = null;
  mocks.signedIn = true;
  mocks.hybrid = true;
  mocks.keys = async () => true;
  mocks.frame.mockReset().mockResolvedValue([]);
});

describe('the signature document of a bundle', () => {
  it('lists the signatures of the install under their algorithms', async () => {
    mocks.plugin = { ...PLUGIN };
    const { status, body } = await signatures();

    expect(status).toBe(200);
    expect(body).toEqual({
      bundleHash: createHash('sha256').update('CODE').digest('hex'),
      signatures: [{ alg: 'ed25519', signature: 'INSTALL-SIG' }, { alg: 'mldsa65-ed25519', statement: 'S', signature: 'INSTALL-HYBRID' }],
    });
  });

  it('adds the frame signatures frameSignatures gives', async () => {
    mocks.plugin = { ...PLUGIN };
    mocks.frame.mockResolvedValue([{ alg: 'ed25519', signature: 'F' }]);
    const { body } = await signatures();

    expect(body.frameSignatures).toEqual([{ alg: 'ed25519', signature: 'F' }]);
  });

  it('lists Ed25519 alone from a server without the hybrid key', async () => {
    mocks.hybrid = false;
    mocks.plugin = { ...PLUGIN };
    expect((await signatures()).body.signatures).toEqual([{ alg: 'ed25519', signature: 'INSTALL-SIG' }]);
  });

  it('signs a plugin from PLUGIN_DEV_DIR as served, and trusts it for frames', async () => {
    mocks.dev = { plugin: { ...PLUGIN } };
    const { body } = await signatures();

    expect(body.signatures).toEqual([{ alg: 'ed25519', signature: 'ED(DEV CODE)' }, { alg: 'mldsa65-ed25519', statement: 'STATEMENT(pp,DEV CODE)', signature: 'HYBRID(STATEMENT(pp,DEV CODE))' }]);
    expect(mocks.frame).toHaveBeenCalledWith(expect.objectContaining({ id: 'pp' }), 'DEV CODE', { trusted: true });
  });

  // Medium 5: a replica without the deployment's keys says so instead of serving Ed25519 alone.
  it('answers 503 on a replica whose keys are not the deployment\'s', async () => {
    mocks.plugin = { ...PLUGIN };
    mocks.keys = async () => { throw Object.assign(new Error('no ML-DSA-65 key'), { code: 'plugin-signing-key-mismatch', name: 'StoreUnavailableError' }); };
    const { status, body } = await signatures();
    expect(status).toBe(503);
    expect(body.error).toMatch(/different keys/);
  });

  it('answers 503, not a document without signatures, when signing is broken', async () => {
    mocks.plugin = { ...PLUGIN };
    mocks.keys = async () => { throw new Error('plugin-signing-pq.key is not a plugin signing key'); };
    const { status, body } = await signatures();
    expect(status).toBe(503);
    expect(body.error).toMatch(/Plugins page/);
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
