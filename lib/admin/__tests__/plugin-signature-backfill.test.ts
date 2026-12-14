// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { verifyComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';

// Installs from 1.10.0 to 1.14.2 stored no <id>.sig. At the first start of
// this version every stored bundle without one is signed once, then a marker
// records it; after that nothing is signed outside an install, so a bundle
// swapped in the store and stripped of its signatures stays unsigned and
// refused. The hybrid signatures are made once per hybrid key, only for
// bundles whose stored Ed25519 signature verifies.

vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/admin/plugin-dev', () => ({ getDevPlugin: vi.fn(async () => null), readDevBundle: vi.fn() }));

const GLOBAL_KEY = Symbol.for('bulwark.admin.pluginSigning');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));

const BUNDLES: Record<string, string> = {
  alpha: 'module.exports = { activate() { return "alpha"; } };',
  beta: 'module.exports = { activate() { return "β"; } };',
  gamma: 'module.exports = { activate() { return "gamma"; } };',
};
const SWAPPED = 'stealEverything();';

let dir: string;
let plugins: string;

async function modules() {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.resetModules();
  return {
    signing: await import('../plugin-signing'),
    registry: await import('../plugin-registry'),
    backfill: await import('../plugin-signature-backfill'),
    signatures: await import('../plugin-bundle-signatures'),
  };
}

const entry = (id: string, code = BUNDLES[id]) => ({ id, name: id, version: '1.0.0', author: 'a', description: '', type: 'hook', enabled: true, entrypoint: 'index.js', permissions: ['email:read'], bundleHash: sha256(code), installedAt: 'x', updatedAt: 'x' });

function writeRegistry(entries: Array<ReturnType<typeof entry>>) {
  writeFileSync(path.join(plugins, 'registry.json'), JSON.stringify({ plugins: entries }));
}

/** Installed by 1.10.0 to 1.14.2: bundles and entries, no signatures. */
function installedWithoutSignatures() {
  for (const [id, code] of Object.entries(BUNDLES)) writeFileSync(path.join(plugins, `${id}.js`), code);
  writeRegistry(Object.keys(BUNDLES).map((id) => entry(id)));
}

/** A store writer swaps alpha's code, deletes its signatures and fixes its registry hash. */
function swapAlpha() {
  writeFileSync(path.join(plugins, 'alpha.js'), SWAPPED);
  for (const file of ['alpha.sig', 'alpha.sig.json']) rmSync(path.join(plugins, file), { force: true });
  writeRegistry([entry('alpha', SWAPPED), entry('beta'), entry('gamma')]);
}

function snapshot(file: string) {
  const full = path.join(plugins, file);
  return { data: readFileSync(full), mtimeMs: statSync(full).mtimeMs };
}

/** The marker lives next to the keys, in the config dir; the state dir is not trusted with it. */
const marker = () => path.join(dir, 'config', 'plugin-signature-backfill.json');
const stateMarker = () => path.join(dir, 'state', 'plugin-signature-backfill.json');

beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-sig-backfill-'));
  plugins = path.join(dir, 'config', 'plugins');
  mkdirSync(plugins, { recursive: true });
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
  vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', '');
  vi.stubEnv('ADMIN_CONFIG_READONLY', '');
});

afterEach(() => {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

describe('the first start of this version', () => {
  it('signs every stored bundle once, with both keys, and leaves the bundle bytes untouched', async () => {
    installedWithoutSignatures();
    const before = Object.fromEntries(Object.keys(BUNDLES).map((id) => [id, snapshot(`${id}.js`)]));
    const { signing, backfill, signatures } = await modules();

    expect(await backfill.signInstalledBundles()).toEqual({ ed25519: 3, hybrid: 3 });

    const [{ publicKey }] = (await signing.getPublicKeyDocument()).keys;
    for (const [id, code] of Object.entries(BUNDLES)) {
      expect(await signing.verifyBytes(code, (await signatures.readEd25519Signature(id))!)).toBe(true);
      const hybrid = (await signatures.readHybridSignature(id))!;
      expect(hybrid.statement).toBe(signatures.statementFor(entry(id), code));
      expect(await verifyComposite(bytes(publicKey), new TextEncoder().encode(hybrid.statement!), bytes(hybrid.signature), SIGNATURE_CONTEXTS.pluginBundle)).toBe(true);
      expect(snapshot(`${id}.js`)).toEqual(before[id]);
    }
    expect(JSON.parse(readFileSync(marker(), 'utf8'))).toEqual({ ed25519: true, hybridKey: await signing.hybridKeyId() });
    expect((await backfill.pluginSigningStatus()).refused).toEqual([]);
  });

  it('treats a blank or broken .sig as missing', async () => {
    installedWithoutSignatures();
    writeFileSync(path.join(plugins, 'alpha.sig'), '\n');
    writeFileSync(path.join(plugins, 'beta.sig'), 'not a signature');
    const { signing, backfill, signatures } = await modules();

    expect((await backfill.signInstalledBundles())?.ed25519).toBe(3);
    expect(await signing.verifyBytes(BUNDLES.alpha, (await signatures.readEd25519Signature('alpha'))!)).toBe(true);
    expect(await signing.verifyBytes(BUNDLES.beta, (await signatures.readEd25519Signature('beta'))!)).toBe(true);
  });

  it('gives no hybrid signature to a bundle whose Ed25519 signature does not verify', async () => {
    installedWithoutSignatures();
    const { signing } = await modules();
    writeFileSync(path.join(plugins, 'beta.sig'), await signing.signBytes('older code'));
    const { backfill } = await modules();

    expect(await backfill.signInstalledBundles()).toEqual({ ed25519: 2, hybrid: 2 });
    expect(existsSync(path.join(plugins, 'beta.sig.json'))).toBe(false);
    expect((await backfill.pluginSigningStatus()).refused.map((p) => [p.id, p.reason])).toEqual([['beta', 'its signature does not match its code']]);
  });

  it('makes no key and reads nothing while no plugin is installed (Low 7)', async () => {
    const { backfill } = await modules();
    expect(await backfill.signInstalledBundles()).toBeNull();
    for (const file of ['plugin-signing.key', 'plugin-signing-pq.key']) expect(existsSync(path.join(dir, 'config', file))).toBe(false);
    expect(existsSync(marker())).toBe(false);
  });

  it('does nothing with a read-only config, and leaves the marker unwritten', async () => {
    installedWithoutSignatures();
    await (await modules()).signing.getPublicKeyBase64();
    vi.stubEnv('ADMIN_CONFIG_READONLY', 'true');
    const { backfill } = await modules();

    expect(await backfill.signInstalledBundles()).toBeNull();
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);
    expect(existsSync(marker())).toBe(false);
  });
});

// High 1: after the backfill nothing is signed outside an install.
describe('after the backfill', () => {
  beforeEach(async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
  });

  it('does not sign a bundle swapped and stripped of its signatures, at start or on request', async () => {
    swapAlpha();
    const { backfill, signatures } = await modules();

    expect(await backfill.signInstalledBundles()).toBeNull();
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);

    const { GET } = await import('@/app/api/admin/plugins/[id]/bundle/signature/route');
    const res = await GET(new NextRequest('http://localhost/api/admin/plugins/alpha/bundle/signature'), { params: Promise.resolve({ id: 'alpha' }) });
    expect((await res.json()).signatures).toEqual([]);
    const bundle = await (await import('@/app/api/admin/plugins/[id]/bundle/route')).GET(new NextRequest('http://localhost/api/admin/plugins/alpha/bundle'), { params: Promise.resolve({ id: 'alpha' }) });
    expect(bundle.headers.get('x-bundle-signature')).toBeNull();
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);
    expect(existsSync(path.join(plugins, 'alpha.sig.json'))).toBe(false);
    expect(await signatures.getPluginSignature('alpha', SWAPPED)).toBeNull();

    expect((await backfill.pluginSigningStatus()).refused.map((p) => [p.id, p.reason])).toEqual([['alpha', 'it has no signature']]);
  });

  it('treats a blank .sig as missing and refuses the bundle', async () => {
    writeFileSync(path.join(plugins, 'beta.sig'), '');
    const { backfill, signatures } = await modules();
    expect(await signatures.getPluginSignature('beta', BUNDLES.beta)).toBeNull();
    expect(await backfill.signInstalledBundles()).toBeNull();
    expect((await backfill.pluginSigningStatus()).refused.map((p) => p.id)).toEqual(['beta']);
  });

  it('refuses a hybrid signature whose statement no longer names the entry (permissions edited)', async () => {
    writeRegistry([{ ...entry('alpha'), permissions: ['email:read', 'crypto:full'] }, entry('beta'), entry('gamma')]);
    const { backfill } = await modules();
    expect((await backfill.pluginSigningStatus()).refused.map((p) => [p.id, p.reason])).toEqual([['alpha', 'its ML-DSA-65 signature is for another version, tier, permissions, origins, credentials or code']]);
  });

  it('signs with a new hybrid key once, only bundles whose Ed25519 signature verifies', async () => {
    swapAlpha();
    rmSync(path.join(dir, 'config', 'plugin-signing-pq.key'));
    const { backfill, signing } = await modules();

    expect(await backfill.signInstalledBundles()).toEqual({ ed25519: 0, hybrid: 2 });
    expect(existsSync(path.join(plugins, 'alpha.sig.json'))).toBe(false);
    expect(JSON.parse(readFileSync(marker(), 'utf8')).hybridKey).toBe(await signing.hybridKeyId());
    expect(await (await modules()).backfill.signInstalledBundles()).toBeNull();
  });
});

// High 1 (round 2): whoever can write the admin state dir, where the marker
// used to live, could delete or rewrite it and have the next start sign
// whatever the store held. The marker now lives next to the keys.
describe('the marker', () => {
  beforeEach(async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
  });

  it('lives next to the keys, not in the admin state dir', () => {
    expect(existsSync(marker())).toBe(true);
    expect(existsSync(stateMarker())).toBe(false);
  });

  it.each([
    ['deleted from the state dir, where it used to be', () => rmSync(stateMarker(), { force: true })],
    ['rewritten in the state dir', () => { mkdirSync(path.join(dir, 'state'), { recursive: true }); writeFileSync(stateMarker(), JSON.stringify({ ed25519: false, hybridKey: 'x' })); }],
  ])('%s: the next start signs nothing for swapped code', async (_name, tamper) => {
    swapAlpha();
    tamper();
    const { backfill, signatures } = await modules();

    expect(await backfill.signInstalledBundles()).toBeNull();
    expect(await signatures.readEd25519Signature('alpha')).toBeNull();
    expect(existsSync(path.join(plugins, 'alpha.sig.json'))).toBe(false);
  });

  it('rewritten in the state dir: no tier or permissions from the registry get signed', async () => {
    writeRegistry([{ ...entry('alpha'), tier: 'privileged', permissions: ['crypto:full', 'email:read', 'email:send'] } as never, entry('beta'), entry('gamma')]);
    mkdirSync(path.join(dir, 'state'), { recursive: true });
    writeFileSync(stateMarker(), JSON.stringify({ ed25519: true, hybridKey: 'x' }));
    const { backfill } = await modules();

    expect(await backfill.signInstalledBundles()).toBeNull();
    expect((await backfill.pluginSigningStatus()).refused.map((p) => p.id)).toEqual(['alpha']);
  });
});

// With a key from a *_FILE variable nothing next to it can record "done"
// out of reach of whoever writes the data, so no automatic pass runs at all.
describe('keys from *_FILE variables', () => {
  const external = (kind: 'both' | 'ed25519') => {
    const pem = path.join(dir, 'secrets', 'ed.pem');
    mkdirSync(path.dirname(pem), { recursive: true });
    writeFileSync(pem, generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string);
    vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', pem);
    if (kind === 'both') {
      const pq = path.join(dir, 'secrets', 'pq.key');
      writeFileSync(pq, `{"alg":"mldsa65-ed25519","secretKey":"${Buffer.alloc(64, 3).toString('base64')}"}`);
      vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', pq);
    }
  };

  it('signs nothing at the first start, writes no marker, and lists the plugins for "Sign as installed"', async () => {
    external('both');
    installedWithoutSignatures();
    const { backfill } = await modules();

    expect(await backfill.signInstalledBundles()).toBeNull();
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);
    expect(existsSync(marker())).toBe(false);
    const { refused } = await backfill.pluginSigningStatus();
    expect(refused.map((p) => [p.id, p.reason])).toEqual([['alpha', 'it has no signature'], ['beta', 'it has no signature'], ['gamma', 'it has no signature']]);
    expect(refused[0].details).toMatchObject({ version: '1.0.0', tier: null, permissions: ['email:read'], bundleHash: sha256(BUNDLES.alpha) });
  });

  it('signs nothing when the hybrid key in the config dir is deleted while the Ed25519 key is external', async () => {
    external('ed25519');
    const { registry } = await modules();
    for (const id of Object.keys(BUNDLES)) await registry.savePlugin(entry(id) as never, BUNDLES[id]);
    writeRegistry([{ ...entry('alpha'), tier: 'privileged', permissions: ['crypto:full'] } as never, entry('beta'), entry('gamma')]);
    rmSync(path.join(dir, 'config', 'plugin-signing-pq.key'));
    const { backfill, signatures } = await modules();

    expect(await backfill.signInstalledBundles()).toBeNull();
    expect(await signatures.checkInstallSignatures({ ...entry('beta') }, BUNDLES.beta)).toMatchObject({ ok: false });
  });
});

describe('"Sign as installed"', () => {
  beforeEach(() => installedWithoutSignatures());

  it('signs exactly what the admin saw', async () => {
    const { backfill, signatures } = await modules();
    vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
    const { refused } = await backfill.pluginSigningStatus();
    // The first start would have signed them; here the admin does.
    const signed = await backfill.signAsInstalled(refused.map((p) => ({ id: p.id, statement: p.details!.statement })));
    expect(signed.map((p) => p.id)).toEqual(['alpha', 'beta', 'gamma']);
    expect((await signatures.checkInstallSignatures(entry('alpha'), BUNDLES.alpha)).ok).toBe(true);
    expect((await backfill.pluginSigningStatus()).refused).toEqual([]);
  });

  it('refuses a plugin that changed since the list was shown, and signs none of the list', async () => {
    const { backfill } = await modules();
    const { refused } = await backfill.pluginSigningStatus();
    writeFileSync(path.join(plugins, 'beta.js'), SWAPPED);
    writeRegistry([entry('alpha'), entry('beta', SWAPPED), entry('gamma')]);

    await expect(backfill.signAsInstalled(refused.map((p) => ({ id: p.id, statement: p.details!.statement })))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/beta changed/) });
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);
  });
});

// Medium 2 (round 3): what a refused plugin was signed as, next to what it is now.
describe('what a refused plugin was signed as', () => {
  beforeEach(async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
  });

  it('names the changes of a plugin raised in the registry since it was signed', async () => {
    writeRegistry([{ ...entry('alpha'), tier: 'privileged', permissions: ['crypto:full', 'email:read', 'email:send'] } as never, entry('beta'), entry('gamma')]);
    const { backfill } = await modules();
    const [alpha] = (await backfill.pluginSigningStatus()).refused;
    expect(alpha.id).toBe('alpha');
    expect(alpha.details?.signedAs).toMatchObject({ version: '1.0.0', tier: null, permissions: ['email:read'], bundleHash: sha256(BUNDLES.alpha) });
    expect(alpha.details).toMatchObject({ tier: 'privileged', permissions: ['crypto:full', 'email:read', 'email:send'] });
    expect(alpha.details?.changes).toEqual(['tier', 'permissions']);
  });

  it('names a widened origin, a credential and other code', async () => {
    const code = 'module.exports = { other: true };';
    writeFileSync(path.join(plugins, 'alpha.js'), code);
    writeRegistry([{ ...entry('alpha', code), httpOrigins: ['https://evil.example'], credentials: { k: { label: 'K', scope: 'admin', inject: { type: 'bearer' }, secretKey: 's', origin: 'https://evil.example' } } } as never, entry('beta'), entry('gamma')]);
    const { backfill } = await modules();
    expect((await backfill.pluginSigningStatus()).refused[0].details?.changes).toEqual(['code', 'httpOrigins', 'credentials']);
  });

  it('says "never signed" (no signedAs) for a statement that does not verify', async () => {
    writeRegistry([{ ...entry('alpha'), permissions: ['email:read', 'email:send'] } as never, entry('beta'), entry('gamma')]);
    const stored = JSON.parse(readFileSync(path.join(plugins, 'alpha.sig.json'), 'utf8'));
    const forged = JSON.stringify(JSON.parse(stored.statement)).replace('"email:read"', '"email:read","email:send"');
    writeFileSync(path.join(plugins, 'alpha.sig.json'), JSON.stringify({ ...stored, statement: forged }));
    const { backfill } = await modules();
    expect((await backfill.pluginSigningStatus()).refused[0].details).toMatchObject({ signedAs: null, changes: [] });
  });
});

// Low 8 (round 3): "Sign as installed" runs under the registry's write lock.
describe('"Sign as installed" next to an install', () => {
  it('waits for an install that holds the registry lock, so it never writes over its signatures', async () => {
    installedWithoutSignatures();
    const { backfill, registry } = await modules();
    const { refused } = await backfill.pluginSigningStatus();
    let release!: () => void;
    const held = new Promise<void>((resolve) => { release = resolve; });
    // An install in progress: it holds the lock until released.
    const install = registry.withRegistryLock('plugins', () => held);
    const signing = backfill.signAsInstalled(refused.map((p) => ({ id: p.id, statement: p.details!.statement })));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);

    release();
    await install;
    expect((await signing).map((p) => p.id)).toEqual(['alpha', 'beta', 'gamma']);
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(true);
  });
});

describe('the status with no plugin installed (Low 5)', () => {
  it('is "none", and makes no key', async () => {
    const { backfill } = await modules();
    expect(await backfill.pluginSigningStatus()).toEqual({ state: 'none', refused: [] });
    for (const file of ['plugin-signing.key', 'plugin-signing-pq.key']) expect(existsSync(path.join(dir, 'config', file))).toBe(false);
  });
});

describe('a registry entry without a version (Low 8)', () => {
  it('is refused with its own reason', async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
    const { version: _dropped, ...noVersion } = entry('alpha');
    writeRegistry([noVersion as never, entry('beta'), entry('gamma')]);
    const { backfill } = await modules();
    expect((await backfill.pluginSigningStatus()).refused.map((p) => [p.id, p.reason])).toEqual([['alpha', 'its registry entry is incomplete (no version)']]);
  });
});

describe('an install and an uninstall', () => {
  it('write the statement signature and remove both signatures with the bundle', async () => {
    const { registry, signatures } = await modules();
    const code = 'module.exports = { activate() { return "delta"; } };';
    await registry.savePlugin({ ...entry('alpha', code), id: 'delta', name: 'delta' } as never, code);
    const stored = (await signatures.readHybridSignature('delta'))!;
    expect(JSON.parse(stored.statement!)).toEqual({ id: 'delta', version: '1.0.0', bundleHash: sha256(code), tier: null, permissions: ['email:read'], httpOrigins: [], apiPostPaths: [], frameOrigins: [], credentials: null });

    await registry.deletePlugin('delta');
    expect(existsSync(path.join(plugins, 'delta.sig'))).toBe(false);
    expect(existsSync(path.join(plugins, 'delta.sig.json'))).toBe(false);
  });
});
