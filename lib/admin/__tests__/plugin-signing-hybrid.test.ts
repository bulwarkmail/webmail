// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { generateKeyPairSync } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { getStore, setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { compositePublicKey, verifyComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { separateFakeStore } from './shared-store-fake';

// The hybrid plugin signing key (ML-DSA-65 + Ed25519, lib/pqc) next to the
// Ed25519 one: made on first start, listed in the key document, covered by
// the fingerprint check in shared mode, and left out (with Ed25519 alone)
// only where a read-only config has none.

const GLOBAL_KEY = Symbol.for('bulwark.admin.pluginSigning');
const utf8 = (text: string) => new TextEncoder().encode(text);
const bytes = (b64: string) => new Uint8Array(Buffer.from(b64, 'base64'));
const keyText = (secret: Uint8Array) => `{"alg":"mldsa65-ed25519","secretKey":"${Buffer.from(secret).toString('base64')}"}\n`;

let dir: string;

/** A fresh module, as a separate process would have (also a fresh ADMIN_CONFIG_READONLY reading). */
async function replica() {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  vi.resetModules();
  return import('../plugin-signing');
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-signing-hybrid-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('PLUGIN_SIGNING_KEY_FILE', '');
  vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', '');
  vi.stubEnv('ADMIN_CONFIG_READONLY', '');
});

afterEach(async () => {
  delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
  setStoreForTests(null);
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe('the hybrid key of a single instance', () => {
  it('is made on first use next to the Ed25519 key, owner-only, and listed in the key document', async () => {
    const signing = await replica();
    const doc = await signing.getPublicKeyDocument();

    const file = path.join(dir, 'config', 'plugin-signing-pq.key');
    const stored = JSON.parse(await readFile(file, 'utf8')) as { alg: string; secretKey: string };
    expect(stored.alg).toBe('mldsa65-ed25519');
    expect(bytes(stored.secretKey)).toHaveLength(64);
    if (process.platform !== 'win32') expect((await stat(file)).mode & 0o777).toBe(0o600);

    expect(doc.algorithm).toBe('ed25519');
    expect(doc.publicKey).toBe(await signing.getPublicKeyBase64());
    expect(doc.keys).toEqual([{ alg: 'mldsa65-ed25519', publicKey: Buffer.from(await compositePublicKey(bytes(stored.secretKey))).toString('base64') }]);
    // The private key goes nowhere but its file.
    expect(JSON.stringify(doc)).not.toContain(stored.secretKey);
    expect(JSON.stringify(await signing.getFrameKey())).not.toContain(stored.secretKey);
  });

  it('is read back, not made again, on the next start', async () => {
    const first = await (await replica()).getPublicKeyDocument();
    const second = await (await replica()).getPublicKeyDocument();
    expect(second.keys).toEqual(first.keys);
  });

  it('signs a bundle for one use only: the install and the privileged frame', async () => {
    const signing = await replica();
    const [{ publicKey }] = (await signing.getPublicKeyDocument()).keys;
    const install = (await signing.signStatementHybrid('CODE', 'install'))!;
    const frame = (await signing.signStatementHybrid('CODE', 'frame'))!;

    expect(install.alg).toBe('mldsa65-ed25519');
    expect(bytes(install.signature)).toHaveLength(3373);
    expect(await verifyComposite(bytes(publicKey), utf8('CODE'), bytes(install.signature), SIGNATURE_CONTEXTS.pluginBundle)).toBe(true);
    expect(await verifyComposite(bytes(publicKey), utf8('CODE'), bytes(install.signature), SIGNATURE_CONTEXTS.privilegedFrameBundle)).toBe(false);
    expect(await verifyComposite(bytes(publicKey), utf8('CODE'), bytes(frame.signature), SIGNATURE_CONTEXTS.privilegedFrameBundle)).toBe(true);
    expect(await verifyComposite(bytes(publicKey), utf8('CODE'), bytes(frame.signature), SIGNATURE_CONTEXTS.pluginBundle)).toBe(false);
    expect(install.statement).toBe('CODE');
    expect(await signing.verifyStatementHybrid(install, 'install')).toBe(true);
    expect(await signing.verifyStatementHybrid(install, 'frame')).toBe(false);
    expect(await signing.verifyStatementHybrid({ ...install, statement: 'OTHER' }, 'install')).toBe(false);
  });

  it('gives a privileged frame the hybrid key', async () => {
    const signing = await replica();
    const [{ publicKey }] = (await signing.getPublicKeyDocument()).keys;
    expect(await signing.getFrameKey()).toEqual({ alg: 'mldsa65-ed25519', publicKey });
  });
});

describe('PLUGIN_SIGNING_PQ_KEY_FILE', () => {
  it('is used as given, and nothing is made in the config dir', async () => {
    const secret = crypto.getRandomValues(new Uint8Array(64));
    const file = path.join(dir, 'pq.key');
    await writeFile(file, keyText(secret));
    vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', file);

    const doc = await (await replica()).getPublicKeyDocument();
    expect(doc.keys[0].publicKey).toBe(Buffer.from(await compositePublicKey(secret)).toString('base64'));
    await expect(access(path.join(dir, 'config', 'plugin-signing-pq.key'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    ['another algorithm', (secret: string) => `{"alg":"ed25519","secretKey":"${secret}"}`, /algorithm "ed25519"; expected "mldsa65-ed25519"/],
    ['no algorithm', (secret: string) => `{"secretKey":"${secret}"}`, /algorithm none/],
    ['a key of the wrong size', () => `{"alg":"mldsa65-ed25519","secretKey":"${Buffer.alloc(32, 1).toString('base64')}"}`, /must be 64 bytes/],
    ['base64 that is not canonical', (secret: string) => `{"alg":"mldsa65-ed25519","secretKey":"${secret.replace(/Q==$/, 'R==')}"}`, /not canonical base64/],
    ['a PEM file', () => '-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----\n', /not a plugin signing key/],
  ])('refuses a file with %s, without its contents in the error', async (_name, text, message) => {
    const secret = Buffer.alloc(64, 9).toString('base64');
    const file = path.join(dir, 'pq.key');
    await writeFile(file, text(secret));
    vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', file);

    const error = await (await replica()).signStatementHybrid('CODE', 'install').then(() => null, (e: unknown) => e as Error);
    expect(error?.message).toMatch(message);
    expect(error?.message).toContain(`PLUGIN_SIGNING_PQ_KEY_FILE (${file})`);
    // What to do, not only what is wrong.
    expect(error?.message).toContain('node scripts/plugin-signing-pq-key.mjs');
    expect(error?.message).not.toContain(secret.slice(0, 20));
  });

  it('reports a file it cannot read', async () => {
    vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', path.join(dir, 'missing.key'));
    await expect((await replica()).signStatementHybrid('CODE', 'install')).rejects.toThrow('Cannot read plugin signing key from PLUGIN_SIGNING_PQ_KEY_FILE');
  });
});

describe('a read-only config without a hybrid key', () => {
  beforeEach(async () => {
    // Set up before it was locked: the Ed25519 key is there.
    await (await replica()).getPublicKeyBase64();
    await rm(path.join(dir, 'config', 'plugin-signing-pq.key'));
    vi.stubEnv('ADMIN_CONFIG_READONLY', 'true');
  });

  it('signs with Ed25519 alone and lists no hybrid key', async () => {
    const signing = await replica();
    expect(await signing.getPublicKeyDocument()).toEqual({ algorithm: 'ed25519', publicKey: await signing.getPublicKeyBase64(), keys: [] });
    expect(await signing.hasHybridKey()).toBe(false);
    expect(await signing.signStatementHybrid('CODE', 'install')).toBeNull();
    expect(await signing.signBytes('CODE')).toMatch(/^[A-Za-z0-9+/]{86}==$/);
    expect(await signing.getFrameKey()).toEqual({ alg: 'ed25519', publicKey: await signing.getPublicKeyBase64() });
    await expect(access(path.join(dir, 'config', 'plugin-signing-pq.key'))).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('reads a hybrid key file mounted into the config dir', async () => {
    const secret = crypto.getRandomValues(new Uint8Array(64));
    await writeFile(path.join(dir, 'config', 'plugin-signing-pq.key'), keyText(secret));
    expect((await (await replica()).getPublicKeyDocument()).keys).toHaveLength(1);
  });
});

describe('the hybrid key with a shared store', () => {
  beforeEach(() => {
    resetLocalStoreForTests();
    setStoreForTests(separateFakeStore(path.join(dir, 'store')));
  });

  it('is the same on every replica, kept in the store, and in no file', async () => {
    const replicas = [await replica(), await replica(), await replica()];
    const docs = await Promise.all(replicas.map(async (r) => {
      delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
      return r.getPublicKeyDocument();
    }));

    const stored = JSON.parse((await getStore().kv.get('plugin-signing-key-pq'))!) as { alg: string; secretKey: string };
    expect(stored.alg).toBe('mldsa65-ed25519');
    for (const doc of docs) expect(doc.keys).toEqual(docs[0].keys);
    expect(docs[0].keys[0].publicKey).toBe(Buffer.from(await compositePublicKey(bytes(stored.secretKey))).toString('base64'));
    await expect(access(path.join(dir, 'config', 'plugin-signing-pq.key'))).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await getStore().kv.get('plugin-signing-key-set-fingerprint')).toMatch(/^[0-9a-f]{32}$/);
  });

  it('is caught by the fingerprint check when a replica has another hybrid key', async () => {
    await (await replica()).signStatementHybrid('CODE', 'install');

    const file = path.join(dir, 'other-pq.key');
    await writeFile(file, keyText(crypto.getRandomValues(new Uint8Array(64))));
    vi.stubEnv('PLUGIN_SIGNING_PQ_KEY_FILE', file);
    const other = await replica();
    const refused = await other.signStatementHybrid('CODE', 'install').catch((e: unknown) => e as Error & { code?: string });
    expect(refused).toMatchObject({ name: 'StoreUnavailableError', code: 'plugin-signing-key-mismatch' });
    expect((refused as Error).message).toContain('PLUGIN_SIGNING_PQ_KEY_FILE');
    // Its Ed25519 key is the deployment's, and it still refuses: it would hand out the other key.
    await expect(other.signBytes('CODE')).rejects.toMatchObject({ code: 'plugin-signing-key-mismatch' });

    const { GET } = await import('@/app/api/plugin-signing-pubkey/route');
    expect((await GET()).status).toBe(503);
  });

  it('is caught by the fingerprint check when a replica has none while the others have one', async () => {
    await (await replica()).signStatementHybrid('CODE', 'install');

    // A replica with a read-only config and no hybrid key file. Its Ed25519
    // key comes from the same place as the others'.
    const edPem = (await getStore().kv.get('plugin-signing-key'))!;
    await mkdir(path.join(dir, 'ro'), { recursive: true });
    await writeFile(path.join(dir, 'ro', 'plugin-signing.key'), edPem);
    vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'ro'));
    vi.stubEnv('ADMIN_CONFIG_READONLY', 'true');
    const lagging = await replica();
    await expect(lagging.getPublicKeyDocument()).rejects.toMatchObject({ code: 'plugin-signing-key-mismatch' });
  });

  // Medium 5: the check holds whatever the start order, not only at load.
  it('is caught when the replica without a hybrid key started first', async () => {
    // Both replicas have the same Ed25519 key: the store's, and the lagging one's mounted file.
    const edPem = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    await getStore().kv.set('plugin-signing-key', edPem);
    await mkdir(path.join(dir, 'ro'), { recursive: true });
    await writeFile(path.join(dir, 'ro', 'plugin-signing.key'), edPem);

    // The lagging replica loads first: no set fingerprint yet, so it passes.
    vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'ro'));
    vi.stubEnv('ADMIN_CONFIG_READONLY', 'true');
    const lagging = await replica();
    expect((await lagging.getPublicKeyDocument()).keys).toEqual([]);

    // Another replica then makes the hybrid key, from another module copy.
    vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
    vi.stubEnv('ADMIN_CONFIG_READONLY', '');
    const lagged = (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
    await (await replica()).signStatementHybrid('CODE', 'install');
    (globalThis as Record<symbol, unknown>)[GLOBAL_KEY] = lagged;

    // The lagging replica now refuses, without a restart.
    await expect(lagging.getPublicKeyDocument()).rejects.toMatchObject({ code: 'plugin-signing-key-mismatch' });
    await expect(lagging.getFrameKey()).rejects.toMatchObject({ code: 'plugin-signing-key-mismatch' });
    await expect(lagging.hasHybridKey()).rejects.toMatchObject({ code: 'plugin-signing-key-mismatch' });
  });

  it('records the Ed25519 fingerprint as before, so replicas of older versions keep signing', async () => {
    const signing = await replica();
    const { createHash } = await import('node:crypto');
    const raw = bytes(await signing.getPublicKeyBase64());
    expect(await getStore().kv.get('plugin-signing-key-fingerprint')).toBe(createHash('sha256').update(raw).digest('hex').slice(0, 32));
  });
});

// Medium 6: a broken hybrid key refuses installs with what to do, and the plugins page shows it.
describe('a hybrid key file that is broken', () => {
  beforeEach(async () => {
    await (await replica()).getPublicKeyBase64();
    await writeFile(path.join(dir, 'config', 'plugin-signing-pq.key'), '{"alg":"mldsa65-ed25519","secretKey":"AAAA');
  });

  it('refuses installs and updates, naming the file and what to do', async () => {
    delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
    vi.resetModules();
    const registry = await import('../plugin-registry');
    const plugin = { id: 'demo', name: 'Demo', version: '1.0.0', author: 'a', description: '', type: 'hook', permissions: [], entrypoint: 'index.js', enabled: true, installedAt: 'x', updatedAt: 'x' };
    const error = await registry.savePlugin(plugin, 'code()').then(() => null, (e: unknown) => e as Error & { code?: string });
    expect(error?.code).toBe('plugin-signing-failed');
    expect(error?.message).toContain('plugin-signing-pq.key');
    expect(error?.message).toMatch(/Restore plugin-signing-pq.key from a backup, or delete it and restart Bulwark/);
    // Nothing installed, nothing unsigned on disk.
    expect((await registry.getPluginRegistry()).plugins).toEqual([]);
    await expect(access(path.join(dir, 'config', 'plugins', 'demo.js'))).rejects.toMatchObject({ code: 'ENOENT' });
  }, 15_000);

  it('shows up as broken in the status for the plugins page', async () => {
    delete (globalThis as Record<symbol, unknown>)[GLOBAL_KEY];
    vi.resetModules();
    // Installed before the key broke.
    await mkdir(path.join(dir, 'config', 'plugins'), { recursive: true });
    await writeFile(path.join(dir, 'config', 'plugins', 'registry.json'), JSON.stringify({ plugins: [{ id: 'demo', name: 'Demo', version: '1.0.0', enabled: true, permissions: [] }] }));
    const { pluginSigningStatus } = await import('../plugin-signature-backfill');
    const status = await pluginSigningStatus();
    expect(status.state).toBe('broken');
    expect(status.state === 'broken' && status.message).toMatch(/plugin-signing-pq.key.*Restore/);
  }, 15_000);
});
