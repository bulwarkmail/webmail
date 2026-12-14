// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { verifyComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';

// Bundles installed before the hybrid key existed carry only the Ed25519
// signature of their install. At start the server signs each of them with
// the hybrid key too, reading the bundle and writing only <id>.sig.json, and
// only where the Ed25519 signature still vouches for the stored bytes.

const GLOBAL_KEY = Symbol.for('bulwark.admin.pluginSigning');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

const BUNDLES: Record<string, string> = {
  alpha: 'module.exports = { activate() { return "alpha"; } };',
  beta: 'module.exports = { activate() { return "β"; } };',
  gamma: 'module.exports = { activate() { return "gamma"; } };',
};

let dir: string;
let plugins: string;

async function modules() {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.resetModules();
  return { signing: await import('../plugin-signing'), registry: await import('../plugin-registry') };
}

const entry = (id: string) => ({ id, name: id, version: '1.0.0', author: 'a', description: '', type: 'hook', enabled: true, entrypoint: 'index.js', permissions: [], bundleHash: sha256(BUNDLES[id]) });

beforeEach(async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-hybrid-resign-'));
  plugins = path.join(dir, 'config', 'plugins');
  mkdirSync(plugins, { recursive: true });
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
  vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', '');
  vi.stubEnv('ADMIN_CONFIG_READONLY', '');

  // Installed by a version without the hybrid key: bundle, Ed25519 signature, entry.
  const { signing } = await modules();
  for (const [id, code] of Object.entries(BUNDLES)) {
    writeFileSync(path.join(plugins, `${id}.js`), code);
    writeFileSync(path.join(plugins, `${id}.sig`), await signing.signBytes(code));
  }
  writeFileSync(path.join(plugins, 'registry.json'), JSON.stringify({ plugins: Object.keys(BUNDLES).map(entry) }));
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

function snapshot(file: string) {
  const full = path.join(plugins, file);
  return { data: readFileSync(full), mtimeMs: statSync(full).mtimeMs };
}

describe('signing the installed bundles with the hybrid key at start', () => {
  it('signs every stored bundle and leaves the bundle bytes untouched', async () => {
    const before = Object.fromEntries(Object.keys(BUNDLES).flatMap((id) => [[`${id}.js`, snapshot(`${id}.js`)], [`${id}.sig`, snapshot(`${id}.sig`)]]));
    const { signing, registry } = await modules();

    expect(await registry.signInstalledBundlesHybrid()).toBe(3);

    const [{ publicKey }] = (await signing.getPublicKeyDocument()).keys;
    for (const [id, code] of Object.entries(BUNDLES)) {
      const stored = JSON.parse(readFileSync(path.join(plugins, `${id}.sig.json`), 'utf8')) as { alg: string; signature: string; bundleHash: string };
      expect(stored.alg).toBe('mldsa65-ed25519');
      expect(stored.bundleHash).toBe(sha256(code));
      expect(await verifyComposite(bytes(publicKey), new TextEncoder().encode(code), bytes(stored.signature), SIGNATURE_CONTEXTS.pluginBundle)).toBe(true);
      expect(await registry.getPluginHybridSignature(id, code)).toEqual({ alg: stored.alg, signature: stored.signature });
    }
    for (const [file, was] of Object.entries(before)) expect(snapshot(file)).toEqual(was);
  });

  it('signs nothing twice', async () => {
    const { registry } = await modules();
    await registry.signInstalledBundlesHybrid();
    const first = snapshot('alpha.sig.json');

    expect(await (await modules()).registry.signInstalledBundlesHybrid()).toBe(0);
    expect(snapshot('alpha.sig.json')).toEqual(first);
  });

  it('does not sign a bundle changed since its install', async () => {
    writeFileSync(path.join(plugins, 'beta.js'), 'stealEverything();');
    const { registry } = await modules();

    expect(await registry.signInstalledBundlesHybrid()).toBe(2);
    expect(existsSync(path.join(plugins, 'beta.sig.json'))).toBe(false);
    expect(await registry.getPluginHybridSignature('beta', 'stealEverything();')).toBeNull();
  });

  it('signs again where the stored hybrid signature is for other bytes', async () => {
    const { registry } = await modules();
    await registry.signInstalledBundlesHybrid();
    const stale = JSON.parse(readFileSync(path.join(plugins, 'alpha.sig.json'), 'utf8')) as Record<string, string>;
    writeFileSync(path.join(plugins, 'alpha.sig.json'), JSON.stringify({ ...stale, bundleHash: sha256('older bytes') }));

    const fresh = await registry.getPluginHybridSignature('alpha', BUNDLES.alpha);
    expect(fresh?.signature).not.toBe(stale.signature);
    expect(JSON.parse(readFileSync(path.join(plugins, 'alpha.sig.json'), 'utf8')).bundleHash).toBe(sha256(BUNDLES.alpha));
  });

  it('does nothing with a read-only config', async () => {
    vi.stubEnv('ADMIN_CONFIG_READONLY', 'true');
    const { registry } = await modules();

    expect(await registry.signInstalledBundlesHybrid()).toBe(0);
    expect(existsSync(path.join(plugins, 'alpha.sig.json'))).toBe(false);
  });
});

describe('an install and an uninstall', () => {
  it('write and remove the hybrid signature with the bundle', async () => {
    const { registry } = await modules();
    const code = 'module.exports = { activate() { return "delta"; } };';
    const now = new Date().toISOString();
    await registry.savePlugin({ ...entry('alpha'), id: 'delta', name: 'delta', installedAt: now, updatedAt: now } as unknown as Parameters<typeof registry.savePlugin>[0], code);
    const stored = JSON.parse(readFileSync(path.join(plugins, 'delta.sig.json'), 'utf8')) as { bundleHash: string };
    expect(stored.bundleHash).toBe(sha256(code));

    await registry.deletePlugin('delta');
    expect(existsSync(path.join(plugins, 'delta.sig.json'))).toBe(false);
  });
});
