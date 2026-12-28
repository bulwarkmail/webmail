// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// A privileged frame on the plugin origin runs a bundle only with a signature
// the server makes for privileged plugins (lib/plugin-sandbox/protocol.ts).
// The server makes it only for code whose install signatures hold, and only
// for a plugin whose signed statement says privileged with crypto:full: with
// it, script on the host page could run swapped code, or code installed for
// the untrusted tier, with a privileged frame's origin.

const mocks = vi.hoisted(() => ({ dev: null as { plugin: Record<string, unknown> } | null }));
vi.mock('@/lib/admin/plugin-dev', () => ({
  getDevPlugin: vi.fn(async () => mocks.dev),
  readDevBundle: vi.fn(async () => 'DEV CODE'),
  listDevPlugins: vi.fn(async () => []),
}));
vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/desktop/server-policy', () => ({ devicePolicyPluginRefusal: () => null, pluginRefusedByDevicePolicy: () => false }));

const GLOBAL_KEY = Symbol.for('bulwark.admin.pluginSigning');
const CODE = 'module.exports = { activate() {} };';
const PRIVILEGED = {
  id: 'vault', name: 'Vault', version: '1.0.0', author: 'a', description: '', type: 'hook', tier: 'privileged' as const,
  permissions: ['crypto:full'], entrypoint: 'index.js', enabled: true, installedAt: 'x', updatedAt: 'x',
};
const WIDENED = ['https://player.example', 'https://evil.example'];
const UNTRUSTED = { ...PRIVILEGED, id: 'notes', name: 'Notes', tier: undefined, permissions: ['email:read'] };

let dir: string;
let plugins: string;

async function load() {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.resetModules();
  return {
    registry: await import('../plugin-registry'),
    signing: await import('../plugin-signing'),
    bundleRoute: (await import('@/app/api/admin/plugins/[id]/bundle/route')).GET,
    signatureRoute: (await import('@/app/api/admin/plugins/[id]/bundle/signature/route')).GET,
    check: (await import('@/lib/plugin-sandbox/frame-bundle-check')).assertBundleSigned,
  };
}

type Loaded = Awaited<ReturnType<typeof load>>;

async function frame(m: Loaded, id: string) {
  const request = (p: string) => new NextRequest(`http://localhost:3000/api/admin/plugins/${id}/${p}`);
  const params = { params: Promise.resolve({ id }) };
  const bundle = await m.bundleRoute(request('bundle'), params);
  const doc = await (await m.signatureRoute(request('bundle/signature'), params)).json() as { frameSignatures?: Array<{ alg: string; signature: string; statement?: string }> };
  return { header: bundle.headers.get('X-Bundle-Frame-Signature'), frameSignatures: doc.frameSignatures ?? [] };
}

function editRegistry(change: (entry: Record<string, unknown>) => void) {
  const file = path.join(plugins, 'registry.json');
  const registry = JSON.parse(readFileSync(file, 'utf8')) as { plugins: Array<Record<string, unknown>> };
  for (const entry of registry.plugins) change(entry);
  writeFileSync(file, JSON.stringify(registry));
}

beforeEach(() => {
  vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', '');
  dir = mkdtempSync(path.join(tmpdir(), 'bw-frame-sig-'));
  plugins = path.join(dir, 'config', 'plugins');
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
  vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', '');
  mocks.dev = null;
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('frame signatures', () => {
  it('come with a privileged plugin as installed, and the frame takes the hybrid one', async () => {
    const m = await load();
    await m.registry.savePlugin(PRIVILEGED, CODE);
    const { header, frameSignatures } = await frame(m, 'vault');

    expect(header).toBeTruthy();
    expect(frameSignatures.map((s) => s.alg)).toEqual(['ed25519', 'mldsa65-ed25519']);
    const meta = JSON.stringify(await m.signing.getFrameKey());
    await expect(m.check(CODE, frameSignatures, meta, { id: 'vault', version: '1.0.0' })).resolves.toBeUndefined();
  });

  it('are not made for a plugin of the untrusted tier', async () => {
    const m = await load();
    await m.registry.savePlugin(UNTRUSTED as never, CODE);
    expect(await frame(m, 'notes')).toEqual({ header: null, frameSignatures: [] });
  });

  // Swapped code keeps its old install signature, which no longer holds.
  it('are not made for code swapped after the install', async () => {
    const m = await load();
    await m.registry.savePlugin(PRIVILEGED, CODE);
    writeFileSync(path.join(plugins, 'vault.js'), 'stealKeys();');

    expect(await frame(m, 'vault')).toEqual({ header: null, frameSignatures: [] });
  });

  // Tier and permissions come from the signed statement, not from the registry.
  it('are not made for a plugin made privileged in the registry after its install', async () => {
    const m = await load();
    await m.registry.savePlugin(UNTRUSTED as never, CODE);
    editRegistry((entry) => { entry.tier = 'privileged'; entry.permissions = ['crypto:full']; });

    expect(await frame(m, 'notes')).toEqual({ header: null, frameSignatures: [] });
  });

  it('come with a privileged plugin from PLUGIN_DEV_DIR, signed as served', async () => {
    mocks.dev = { plugin: { ...PRIVILEGED } };
    const m = await load();
    const { header, frameSignatures } = await frame(m, 'vault');
    expect(header).toBeTruthy();
    expect(frameSignatures).toHaveLength(2);
  });
});

// The host's frame-src takes a plugin's embeds only when its signed statement names them.
describe('frame origins in the host CSP', () => {
  it('count when the signed statement names them, not when the registry widens them', async () => {
    const m = await load();
    await m.registry.savePlugin({ ...UNTRUSTED, frameOrigins: ['https://player.example'] } as never, CODE);
    const signatures = await import('../plugin-bundle-signatures');
    const entry = (await m.registry.getPlugin('notes'))!;
    expect(await signatures.frameOriginsSigned(entry)).toBe(true);
    expect(await signatures.frameOriginsSigned({ ...entry, frameOrigins: ['https://player.example', 'https://evil.example'] })).toBe(false);

    const { getEnabledPluginFrameOrigins, invalidateFrameOriginsCache } = await import('../csp-frame-origins');
    invalidateFrameOriginsCache();
    expect(await getEnabledPluginFrameOrigins()).toEqual(['https://player.example']);

    editRegistry((e) => { e.frameOrigins = ['https://player.example', 'https://evil.example']; });
    invalidateFrameOriginsCache();
    expect(await getEnabledPluginFrameOrigins()).toEqual([]);
  });

  // A store writer who widens the registry's frame origins and writes a
  // statement naming them: with a signature that doesn't fit it, or with a
  // valid signature of another bundle's statement. Neither counts.
  describe.each([
    ['a statement whose signature is for another statement', async (entry: Record<string, unknown>, signatures: typeof import('../plugin-bundle-signatures'), _signing: typeof import('../plugin-signing')) => {
      const stored = (await signatures.readHybridSignature('notes'))!;
      return { ...stored, statement: signatures.statementFor({ ...entry, frameOrigins: WIDENED } as never, CODE) };
    }],
    ['a validly signed statement for other code', async (entry: Record<string, unknown>, signatures: typeof import('../plugin-bundle-signatures'), signing: typeof import('../plugin-signing')) =>
      (await signing.signStatementHybrid(signatures.statementFor({ ...entry, frameOrigins: WIDENED } as never, 'older code'), 'install'))!],
  ])('%s', (_name, forge) => {
    it('leaves the widened origins out', async () => {
      const m = await load();
      await m.registry.savePlugin({ ...UNTRUSTED, frameOrigins: ['https://player.example'] } as never, CODE);
      const signatures = await import('../plugin-bundle-signatures');
      const entry = (await m.registry.getPlugin('notes'))! as unknown as Record<string, unknown>;
      const forged = await forge(entry, signatures, m.signing);
      writeFileSync(path.join(plugins, 'notes.sig.json'), JSON.stringify(forged));
      editRegistry((e) => { e.frameOrigins = WIDENED; });

      expect(await signatures.frameOriginsSigned({ ...entry, frameOrigins: WIDENED } as never)).toBe(false);
      const { getEnabledPluginFrameOrigins, invalidateFrameOriginsCache } = await import('../csp-frame-origins');
      invalidateFrameOriginsCache();
      expect(await getEnabledPluginFrameOrigins()).toEqual([]);
    });
  });
});

// Without the hybrid key the Ed25519 signature covers the code only (the
// read-only notice says so): swapped code still gets no frame signature, but
// a tier raised in the registry does. This pins that known limit, so a change
// to it is seen.
describe('frame signatures on a server without the hybrid key', () => {
  async function ed25519Only() {
    const m = await load();
    await m.registry.savePlugin(UNTRUSTED as never, CODE);
    rmSync(path.join(dir, 'config', 'plugin-signing-pq.key'));
    vi.stubEnv('ADMIN_CONFIG_READONLY', 'true');
    return load();
  }

  it('are not made for swapped code', async () => {
    const m = await ed25519Only();
    editRegistry((e) => { e.tier = 'privileged'; e.permissions = ['crypto:full']; });
    writeFileSync(path.join(plugins, 'notes.js'), 'stealKeys();');
    expect(await frame(m, 'notes')).toEqual({ header: null, frameSignatures: [] });
  });

  it('follow a tier raised in the registry, which only the hybrid key covers', async () => {
    const m = await ed25519Only();
    expect((await m.signing.getPublicKeyDocument()).keys).toEqual([]);
    editRegistry((e) => { e.tier = 'privileged'; e.permissions = ['crypto:full']; });
    const { header, frameSignatures } = await frame(m, 'notes');
    expect(header).toBeTruthy();
    expect(frameSignatures.map((s) => s.alg)).toEqual(['ed25519']);
  });
});
