// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { separateFakeStore } from './shared-store-fake';
import { verifyComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { ALL_PERMISSIONS } from '@/lib/plugin-types';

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

const entry = (id: string, code = BUNDLES[id]) => ({ id, name: id, version: '1.0.0', author: 'a', description: '', type: 'hook', enabled: true, entrypoint: 'index.js', permissions: ['ui:toolbar'], bundleHash: sha256(code), installedAt: 'x', updatedAt: 'x' });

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

  it('waits for an install that holds the registry lock before it signs anything', async () => {
    installedWithoutSignatures();
    const { backfill, registry } = await modules();
    let release!: () => void;
    const install = registry.withRegistryLock('plugins', () => new Promise<void>((resolve) => { release = resolve; }));
    const pass = backfill.signInstalledBundles();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);

    release();
    await install;
    expect(await pass).toEqual({ ed25519: 3, hybrid: 3 });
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

  it('makes no key and reads nothing while no plugin is installed', async () => {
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

// After the backfill nothing is signed outside an install.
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

// The marker lives next to the keys. Whoever can write the admin state dir
// or the bundle store can't delete or rewrite it to make the next start sign
// whatever the store holds.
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
    ['deleted from the state dir, which is not read', () => rmSync(stateMarker(), { force: true })],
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
    expect(refused[0].details).toMatchObject({ version: '1.0.0', tier: null, permissions: ['ui:toolbar'], bundleHash: sha256(BUNDLES.alpha) });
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

// What a refused plugin was signed as, next to what it is now.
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
    expect(alpha.details?.signedAs).toMatchObject({ version: '1.0.0', tier: null, permissions: ['ui:toolbar'], bundleHash: sha256(BUNDLES.alpha) });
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

  // The store's writer can remove or replace the signature files. A row whose files don't
  // prove anything says what is there, and is never signed together with others.
  const RAISED = { tier: 'privileged', permissions: ['crypto:full', 'email:read', 'email:send'] };
  const raiseAlpha = () => writeRegistry([{ ...entry('alpha'), ...RAISED } as never, entry('beta'), entry('gamma')]);
  const alphaRow = async () => (await (await modules()).backfill.pluginSigningStatus()).refused.find((p) => p.id === 'alpha')!;

  it('calls a statement that does not verify unverifiable, not "never signed", and leaves it out of bulk signing', async () => {
    raiseAlpha();
    const stored = JSON.parse(readFileSync(path.join(plugins, 'alpha.sig.json'), 'utf8'));
    // The current statement, with the signature of the old one.
    const current = (await modules()).signatures.statementFor({ ...entry('alpha'), ...RAISED } as never, BUNDLES.alpha);
    writeFileSync(path.join(plugins, 'alpha.sig.json'), JSON.stringify({ ...stored, statement: current }));
    expect((await alphaRow()).details).toMatchObject({ record: { kind: 'unverifiable' }, signedAs: null, changes: [], bulk: false });
  });

  it('calls a deleted statement none, and leaves the privileged plugin out of bulk signing', async () => {
    raiseAlpha();
    rmSync(path.join(plugins, 'alpha.sig.json'));
    expect((await alphaRow()).details).toMatchObject({ record: { kind: 'none', ed25519: 'valid' }, signedAs: null, changes: [], bulk: false });
  });

  it('calls another plugin\'s statement file other-plugin, and leaves it out of bulk signing', async () => {
    raiseAlpha();
    writeFileSync(path.join(plugins, 'alpha.sig.json'), readFileSync(path.join(plugins, 'beta.sig.json')));
    expect((await alphaRow()).details).toMatchObject({ record: { kind: 'other-plugin', names: 'beta' }, signedAs: null, bulk: false });
  });

  it('leaves out of bulk signing every row after a key change: nothing proves what they were', async () => {
    rmSync(path.join(dir, 'config', 'plugin-signing-pq.key'));
    // A key from a file, so the start runs no pass for the new key.
    vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', path.join(dir, 'new-pq.key'));
    writeFileSync(path.join(dir, 'new-pq.key'), `{"alg":"mldsa65-ed25519","secretKey":"${Buffer.alloc(64, 8).toString('base64')}"}`);
    const { refused } = await (await modules()).backfill.pluginSigningStatus();
    expect(refused.map((p) => [p.id, p.details?.record.kind, p.details?.bulk])).toEqual([['alpha', 'unverifiable', false], ['beta', 'unverifiable', false], ['gamma', 'unverifiable', false]]);
  });
});

// The table behind bulk signing, permission by permission: whatever hands a plugin the user's data
// is signed alone. "together" is exactly the reviewed set, so a permission moved either way fails here.
describe('the permissions signed together', () => {
  const TOGETHER = [
    'app:lifecycle', 'ui:observe', 'ui:toolbar', 'ui:app-top-banner', 'ui:email-banner', 'ui:email-footer',
    'ui:contact-cryptokeys', 'ui:email-details', 'ui:download-file', 'ui:notices', 'ui:fullscreen', 'ui:composer-toolbar', 'ui:composer-sidebar',
    'ui:sidebar-widget', 'ui:settings-section', 'ui:context-menu', 'ui:navigation-rail', 'ui:calendar-action', 'ui:message-list',
    'ui:contacts', 'ui:tasks', 'ui:files', 'ui:commands', 'ui:app-page', 'ui:side-panel',
  ];
  // Beyond the *:read names: what else hands the plugin the user's data, or writes into it
  // (compose:open puts text into the open draft).
  const DATA = ['email:blob-read', 'compose:read', 'compose:check', 'auth:observe', 'ui:notifications', 'ui:keyboard', 'ui:message-list-tabs', 'compose:open',
    'media:microphone', 'media:camera', 'media:screen'];

  it.each(ALL_PERMISSIONS.filter((p) => p.endsWith(':read') || DATA.includes(p)))('signs a plugin with %s alone', async (permission) => {
    expect((await modules()).backfill.signsTogether(permission)).toBe(false);
  });

  it('signs together exactly the permissions that only show something', async () => {
    const { backfill } = await modules();
    expect(ALL_PERMISSIONS.filter((p) => backfill.signsTogether(p)).sort()).toEqual([...TOGETHER].sort());
    expect(backfill.signsTogether('email:teleport')).toBe(false);
  });
});

// Bulk signing: only plugins nothing stored speaks against, that reach nothing beyond the strict sandbox.
describe('signing several plugins at once', () => {
  beforeEach(() => installedWithoutSignatures());

  it('takes default plugins that receive no user data, and reach nothing beyond the app', async () => {
    writeRegistry([{ ...entry('alpha'), permissions: ['ui:toolbar', 'ui:sidebar-widget', 'ui:email-banner', 'ui:observe'] } as never, entry('beta'), entry('gamma')]);
    const { backfill } = await modules();
    const { refused } = await backfill.pluginSigningStatus();
    expect(refused.map((p) => [p.id, p.details?.record, p.details?.bulk])).toEqual([
      ['alpha', { kind: 'none', ed25519: 'missing' }, true], ['beta', { kind: 'none', ed25519: 'missing' }, true], ['gamma', { kind: 'none', ed25519: 'missing' }, true],
    ]);
  });

  it.each([
    ['a privileged plugin', { tier: 'privileged', permissions: ['crypto:full'] }],
    ['a plugin with web origins', { httpOrigins: ['https://api.example'] }],
    ['a plugin with API paths', { apiPostPaths: ['/api/contacts'] }],
    ['a plugin with credentials', { credentials: { k: { label: 'K', scope: 'admin', inject: { type: 'bearer' }, secretKey: 's', origin: 'https://api.example' } } }],
    ['a plugin with an embed', { frameOrigins: ['https://evil.example'] }],
    ['a plugin that reads mail', { permissions: ['ui:toolbar', 'email:read'] }],
    ['a plugin that reads contacts', { permissions: ['contacts:read'] }],
    ['a plugin that reads settings', { permissions: ['settings:read'] }],
    ['a plugin that sees the user name at sign-in', { permissions: ['auth:observe'] }],
    ['a plugin that sees shortcut keys', { permissions: ['ui:keyboard'] }],
    ['a plugin that sees toasts', { permissions: ['ui:notifications'] }],
    ['a plugin that sends mail', { permissions: ['email:read', 'email:send'] }],
    ['a plugin that writes filters', { permissions: ['email:read', 'filters:write'] }],
    ['a plugin with a permission this version does not know', { permissions: ['email:read', 'email:teleport'] }],
  ])('leaves out %s, and the server refuses it in a list', async (_name, change) => {
    writeRegistry([{ ...entry('alpha'), ...change } as never, entry('beta'), entry('gamma')]);
    const { backfill } = await modules();
    const { refused } = await backfill.pluginSigningStatus();
    expect(refused.find((p) => p.id === 'alpha')?.details?.bulk).toBe(false);
    await expect(backfill.signAsInstalled(refused.map((p) => ({ id: p.id, statement: p.details!.statement }))))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/alpha needs to be signed on its own/) });
    expect(existsSync(path.join(plugins, 'beta.sig'))).toBe(false);
    // On its own it can be signed.
    await expect(backfill.signAsInstalled([{ id: 'alpha', statement: refused.find((p) => p.id === 'alpha')!.details!.statement }])).resolves.toHaveLength(1);
  });
});

// The browser refuses a plugin whose registry entry grew past its signature (plugin-signed-shape.test.ts);
// the Plugins page says which one and what changed.
describe('a permission added in the registry, with the same version and code', () => {
  it('is listed as changed since it was signed, and not for bulk signing', async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
    writeRegistry([{ ...entry('alpha'), permissions: ['ui:toolbar', 'email:send'] } as never, entry('beta'), entry('gamma')]);
    const { refused } = await (await modules()).backfill.pluginSigningStatus();
    expect(refused.map((p) => p.id)).toEqual(['alpha']);
    expect(refused[0].details).toMatchObject({
      record: { kind: 'signed' }, signedAs: { permissions: ['ui:toolbar'] }, permissions: ['ui:toolbar', 'email:send'], changes: ['permissions'], bulk: false,
    });
  });
});

// external-link-warning gets links:check by its id without listing it (permissions.ts): that
// counts for bulk signing and shows in its row.
describe('a plugin that gets a permission by its id', () => {
  it('is signed on its own, and its row names what it gets', async () => {
    installedWithoutSignatures();
    const code = 'module.exports = { activate() { return "links"; } };';
    writeFileSync(path.join(plugins, 'external-link-warning.js'), code);
    writeRegistry([entry('alpha'), { ...entry('alpha', code), id: 'external-link-warning', name: 'Link warning', permissions: [] } as never]);
    const { backfill } = await modules();
    const { refused } = await backfill.pluginSigningStatus();
    const links = refused.find((p) => p.id === 'external-link-warning')!;
    expect(links.details).toMatchObject({ permissions: [], grantedById: ['links:check'], bulk: false, changes: [] });
    expect(refused.find((p) => p.id === 'alpha')?.details).toMatchObject({ grantedById: [], bulk: true });
    await expect(backfill.signAsInstalled(refused.map((p) => ({ id: p.id, statement: p.details!.statement }))))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/external-link-warning needs to be signed on its own/) });
  });
});

// A registry entry whose lists are not lists of strings (written by someone with store access):
// nothing to sign, alone or with others.
describe('a damaged registry entry', () => {
  it.each([
    ['permissions', { permissions: 'email:send' }, 'permissions is not a list'],
    ['web origins', { httpOrigins: 'https://evil.example' }, 'httpOrigins is not a list'],
    ['a list of non-strings', { frameOrigins: [{}] }, 'frameOrigins is not a list'],
  ])('with %s refuses it with its own reason, no details, and refuses to sign it', async (_name, change, damage) => {
    installedWithoutSignatures();
    writeRegistry([{ ...entry('alpha'), ...change } as never, entry('beta'), entry('gamma')]);
    const { backfill, registry } = await modules();
    // Every reader gets it through getPluginRegistry: marked, with empty lists and no credentials.
    const read = (await registry.getPluginRegistry()).plugins.find((p) => p.id === 'alpha')!;
    expect(read).toMatchObject({ damaged: damage, permissions: [] });
    for (const field of ['httpOrigins', 'apiPostPaths', 'frameOrigins', 'credentials'] as const) expect(read[field]).toBeUndefined();
    await backfill.signInstalledBundles();
    expect(existsSync(path.join(plugins, 'alpha.sig'))).toBe(false);
    for (const file of ['beta.sig', 'beta.sig.json', 'alpha.js']) expect(existsSync(path.join(plugins, file))).toBe(true);
    rmSync(path.join(plugins, 'beta.sig')); rmSync(path.join(plugins, 'beta.sig.json')); rmSync(path.join(plugins, 'gamma.sig')); rmSync(path.join(plugins, 'gamma.sig.json'));
    const { refused } = await backfill.pluginSigningStatus();
    const alpha = refused.find((p) => p.id === 'alpha')!;
    expect(alpha).toEqual({ id: 'alpha', name: 'alpha', reason: `its registry entry is damaged: ${damage}` });
    await expect(backfill.signAsInstalled([{ id: 'alpha', statement: 'anything' }]))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/damaged/) });
    await expect(backfill.signAsInstalled([...refused.filter((p) => p.details).map((p) => ({ id: p.id, statement: p.details!.statement })), { id: 'alpha', statement: 'anything' }]))
      .rejects.toMatchObject({ status: 409 });
    expect(existsSync(path.join(plugins, 'alpha.sig.json'))).toBe(false);
    expect(existsSync(path.join(plugins, 'beta.sig.json'))).toBe(false);
  });
});

describe('changes to a damaged registry entry', () => {
  beforeEach(() => {
    installedWithoutSignatures();
    writeRegistry([{ ...entry('alpha'), permissions: 'email:send' } as never, entry('beta'), entry('gamma')]);
  });

  it("answer an admin's switch with the entry as every reader sees it", async () => {
    const { registry } = await modules();
    expect(await registry.updatePluginMeta('alpha', { enabled: false })).toMatchObject({ enabled: false, permissions: [], damaged: 'permissions is not a list' });
  });

  it('keep nothing of it for rollback when it is installed again', async () => {
    const { registry } = await modules();
    const code = 'module.exports = { activate() { return "alpha 2"; } };';
    await registry.savePlugin({ ...entry('alpha', code), version: '2.0.0' } as never, code);
    const { listHistory } = await import('../extension-history');
    expect(await listHistory('plugin', 'alpha')).toEqual([]);
    expect((await registry.getPluginRegistry()).plugins.find((p) => p.id === 'alpha')).toMatchObject({ version: '2.0.0', permissions: ['ui:toolbar'] });
  });
});

// A store writer swaps a plugin's code and deletes both signature files: it looks like an
// install from before 1.15. With a default tier it must still not be signed with others
// when it sends mail, writes filters or embeds a site.
describe('a swapped plugin without signature files', () => {
  it('is not signed with others when it sends, writes or embeds', async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
    writeFileSync(path.join(plugins, 'alpha.js'), SWAPPED);
    rmSync(path.join(plugins, 'alpha.sig'));
    rmSync(path.join(plugins, 'alpha.sig.json'));
    rmSync(path.join(plugins, 'gamma.sig'));
    rmSync(path.join(plugins, 'gamma.sig.json'));
    writeRegistry([
      { ...entry('alpha', SWAPPED), permissions: ['email:read', 'email:send', 'filters:write', 'contacts:read', 'files:read'], frameOrigins: ['https://evil.example'] } as never,
      entry('beta'),
      entry('gamma'),
    ]);
    const { backfill, signatures } = await modules();
    const { refused } = await backfill.pluginSigningStatus();
    expect(refused.map((p) => [p.id, p.details?.record, p.details?.bulk])).toEqual([
      ['alpha', { kind: 'none', ed25519: 'missing' }, false],
      ['gamma', { kind: 'none', ed25519: 'missing' }, true],
    ]);
    await expect(backfill.signAsInstalled(refused.map((p) => ({ id: p.id, statement: p.details!.statement }))))
      .rejects.toMatchObject({ status: 409, message: expect.stringMatching(/alpha needs to be signed on its own/) });
    expect(await signatures.readEd25519Signature('alpha')).toBeNull();
    expect(await signatures.readEd25519Signature('gamma')).toBeNull();
  });
});

describe("a signature file that is there but can't be read", () => {
  it('has its own state, and is never signed with others', async () => {
    installedWithoutSignatures();
    await (await modules()).backfill.signInstalledBundles();
    writeRegistry([{ ...entry('alpha'), permissions: ['email:read', 'contacts:read'] } as never, entry('beta'), entry('gamma')]);
    writeFileSync(path.join(plugins, 'alpha.sig.json'), '{garbage');
    const [alpha] = (await (await modules()).backfill.pluginSigningStatus()).refused;
    expect(alpha.details).toMatchObject({ record: { kind: 'unreadable' }, signedAs: null, bulk: false });
  });
});

// In shared mode another replica can hold the registry's lease for longer than a change waits
// (an install of a large bundle on a slow store). The pass then tries once more after a pause,
// in the same process, instead of only at the next start.
describe('the pass at start with a shared store', () => {
  let store: ReturnType<typeof separateFakeStore>;

  beforeEach(async () => {
    resetLocalStoreForTests();
    store = separateFakeStore(path.join(dir, 'store'));
    setStoreForTests(store);
    const { registry } = await modules();
    await registry.savePlugin(entry('alpha') as never, BUNDLES.alpha);
  });

  /** The modules with a short wait for the lease (the timing is per module copy). */
  async function shortWait() {
    const loaded = await modules();
    loaded.registry.setRegistryLeaseTimingForTests({ waitMs: 50 });
    return loaded;
  }

  afterEach(async () => {
    (await import('../plugin-registry')).setRegistryLeaseTimingForTests(null);
    setStoreForTests(null);
    resetLocalStoreForTests();
  });

  it('runs once more after a pause when another replica held the registry', async () => {
    await store.leases.acquire('extension-registry-plugins', 'other-replica', 60_000);
    const { backfill } = await shortWait();
    const pass = backfill.signInstalledBundles({ retryAfterMs: 300 });
    await new Promise((resolve) => setTimeout(resolve, 150));
    await store.leases.release('extension-registry-plugins', 'other-replica');
    expect(await pass).toEqual({ ed25519: 0, hybrid: 0 });
    expect(await store.kv.get('plugin-signature-backfill')).not.toBeNull();
  });

  // The lease runs out while the pass works (this replica stalled, another took over): it stops
  // before its next write, sets no marker, and the next start does the rest.
  it('stops before the next write when it loses the lease, and the next start finishes', async () => {
    const { registry } = await modules();
    await registry.savePlugin(entry('beta') as never, BUNDLES.beta);
    const { pluginDocs } = await import('../extension-store');
    for (const id of ['alpha', 'beta']) for (const file of [`${id}.sig`, `${id}.sig.json`]) await pluginDocs().delete(file);

    const { backfill, signatures } = await modules();
    const holder = store.leases.holder.bind(store.leases);
    // The pass asks whether it still holds the lease right before each write: the first time it
    // does, after that another replica holds it.
    let asked = 0;
    const spy = vi.spyOn(store.leases, 'holder').mockImplementation(async (name: string) => (asked++ === 0 ? holder(name) : 'other-replica'));
    await expect(backfill.signInstalledBundles({ retryAfterMs: 50 })).rejects.toMatchObject({ name: 'StoreUnavailableError' });
    expect(asked).toBe(2);
    expect(await signatures.readEd25519Signature('alpha')).not.toBeNull();
    expect(await signatures.readHybridSignature('alpha')).toBeNull();
    expect(await signatures.readEd25519Signature('beta')).toBeNull();
    expect(await store.kv.get('plugin-signature-backfill')).toBeNull();

    spy.mockRestore();
    const next = await modules();
    expect(await next.backfill.signInstalledBundles()).toEqual({ ed25519: 1, hybrid: 2 });
    expect(await next.signatures.readHybridSignature('alpha')).not.toBeNull();
    expect(await next.signatures.readEd25519Signature('beta')).not.toBeNull();
    expect(await store.kv.get('plugin-signature-backfill')).not.toBeNull();
  });

  // The pause before the second try holds no process open, and a shutdown ends it.
  it('waits for the second try on a timer that keeps no process alive, and drops it at shutdown', async () => {
    await store.leases.acquire('extension-registry-plugins', 'other-replica', 60_000);
    const { backfill } = await shortWait();
    const unref = vi.fn();
    const realSetTimeout = globalThis.setTimeout;
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number) => {
      const timer = realSetTimeout(fn, ms);
      if (ms === 60_000) { const realUnref = timer.unref.bind(timer); unref.mockImplementation(realUnref); timer.unref = unref as never; }
      return timer;
    }) as typeof setTimeout);
    const pass = backfill.signInstalledBundles();
    await vi.waitFor(() => expect(unref).toHaveBeenCalled());
    vi.mocked(globalThis.setTimeout).mockRestore();
    backfill.cancelSigningRetry();
    expect(await pass).toBeNull();
    expect(await store.kv.get('plugin-signature-backfill')).toBeNull();
  });

  it('says the registry was busy, not that the store is down, when it stays held', async () => {
    await store.leases.acquire('extension-registry-plugins', 'other-replica', 60_000);
    const { backfill } = await shortWait();
    await expect(backfill.signInstalledBundles({ retryAfterMs: 50 })).rejects.toMatchObject({ code: 'registry-busy' });
    expect(await store.kv.get('plugin-signature-backfill')).toBeNull();
  });
});

// "Sign as installed" runs under the registry's write lock.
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

describe('the status with no plugin installed', () => {
  it('is "none", and makes no key', async () => {
    const { backfill } = await modules();
    expect(await backfill.pluginSigningStatus()).toEqual({ state: 'none', refused: [] });
    for (const file of ['plugin-signing.key', 'plugin-signing-pq.key']) expect(existsSync(path.join(dir, 'config', file))).toBe(false);
  });
});

describe('a registry entry without a version', () => {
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
    expect(JSON.parse(stored.statement!)).toEqual({ id: 'delta', version: '1.0.0', bundleHash: sha256(code), tier: null, permissions: ['ui:toolbar'], httpOrigins: [], apiPostPaths: [], frameOrigins: [], credentials: null });

    await registry.deletePlugin('delta');
    expect(existsSync(path.join(plugins, 'delta.sig'))).toBe(false);
    expect(existsSync(path.join(plugins, 'delta.sig.json'))).toBe(false);
  });
});
