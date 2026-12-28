import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';
import { statementText } from '../plugin-sandbox/bundle-statement';

// A build with NEXT_PUBLIC_PLUGIN_SIGNING_KEYS uses the server's key document
// only while the keys it gives are pinned (lib/plugin-sandbox/pinned-signing-keys.ts).

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));

import { parsePinnedSigningKeys, pinnedSigningKeys } from '../plugin-sandbox/pinned-signing-keys';
import { getPluginSigningKeys, invalidatePluginSigningKeyCache, signatureProblem } from '../plugin-sandbox/bundle-signing';
import { checkManagedShape, downloadManagedBundle } from '../plugin-sandbox/bundle-fetch';
import { assertBundleSigned } from '../plugin-sandbox/frame-bundle-check';

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');

function edKey() {
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  return { privateKey, publicKey: spki.subarray(spki.length - 32).toString('base64') };
}

const CODE = 'export default { activate() {} }';
const PLUGIN = { id: 'smime', version: '1.0.0', tier: 'privileged', permissions: ['crypto:full'], bundleHash: sha256(CODE) };
const STATEMENT = statementText(PLUGIN);

const operatorEd = edKey();
const intruderEd = edKey();
const operator = await generateCompositeKeyPair();
const next = await generateCompositeKeyPair();
const intruder = await generateCompositeKeyPair();
async function hybridSignature(secretKey: Uint8Array, context: SignatureContext = SIGNATURE_CONTEXTS.pluginBundle) {
  return { alg: 'mldsa65-ed25519', statement: STATEMENT, signature: b64(await signComposite(secretKey, new TextEncoder().encode(STATEMENT), context)) };
}
const edSignature = (key: ReturnType<typeof edKey>) => [{ alg: 'ed25519', signature: nodeSign(null, Buffer.from(CODE), key.privateKey).toString('base64') }];

/** Whether the page would run CODE with these signatures. */
const verifySignature = (...args: Parameters<typeof signatureProblem>) => signatureProblem(...args).then((problem) => problem === null);

/** The key document the server hands out; null for a server that signs nothing (404). */
function serveKeys(doc: unknown) {
  invalidatePluginSigningKeyCache();
  mocks.apiFetch.mockImplementation(async (url: string) => {
    if (url === '/api/plugin-signing-pubkey') {
      return doc ? { ok: true, status: 200, json: async () => doc } : { ok: false, status: 404, json: async () => ({}) };
    }
    if (url.includes('/bundle/signature')) return { ok: false, status: 404, headers: { get: () => null }, json: async () => ({}) };
    return { ok: true, status: 200, headers: { get: () => null }, text: async () => CODE };
  });
}
const hybridDoc = (key: Uint8Array, ed = operatorEd) => ({ algorithm: 'ed25519', publicKey: ed.publicKey, keys: [{ alg: 'mldsa65-ed25519', publicKey: b64(key) }] });
const edDoc = (ed: ReturnType<typeof edKey>) => ({ algorithm: 'ed25519', publicKey: ed.publicKey });
const pin = (...keys: string[]) => vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', keys.join(','));

beforeEach(() => {
  // What the sandbox build inlines without a pin.
  vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', '');
  mocks.apiFetch.mockReset();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('parsePinnedSigningKeys', () => {
  it('pins nothing when unset or blank', () => {
    expect(parsePinnedSigningKeys(undefined)).toBeNull();
    expect(parsePinnedSigningKeys(' \n ')).toBeNull();
  });

  it('sorts Ed25519 and hybrid keys, separated by commas or whitespace', () => {
    const keys = parsePinnedSigningKeys(` ${operatorEd.publicKey},${b64(operator.publicKey)}\n${b64(next.publicKey)} `);
    expect(keys?.ed25519.map(b64)).toEqual([operatorEd.publicKey]);
    expect(keys?.hybrid.map(b64)).toEqual([b64(operator.publicKey), b64(next.publicKey)]);
  });

  it('drops what is not a key, so a pin of nothing else pins no key at all', () => {
    expect(parsePinnedSigningKeys('not-a-key AAAA')).toEqual({ ed25519: [], hybrid: [] });
  });

  it('follows the build value', () => {
    expect(pinnedSigningKeys()).toBeNull();
    pin(operatorEd.publicKey);
    expect(pinnedSigningKeys()?.ed25519).toHaveLength(1);
  });
});

describe('a server with the hybrid key', () => {
  it('without a pin, verifies under whatever key the server gives (unchanged)', async () => {
    serveKeys(hybridDoc(intruder.publicKey));
    await expect(verifySignature(CODE, [await hybridSignature(intruder.secretKey)], PLUGIN)).resolves.toBe(true);
  });

  it('with its key pinned, verifies', async () => {
    pin(b64(operator.publicKey));
    serveKeys(hybridDoc(operator.publicKey));
    await expect(verifySignature(CODE, [await hybridSignature(operator.secretKey)], PLUGIN)).resolves.toBe(true);
  });

  it('with a key swapped in that is not pinned, verifies nothing', async () => {
    pin(b64(operator.publicKey));
    serveKeys(hybridDoc(intruder.publicKey));
    await expect(verifySignature(CODE, [await hybridSignature(intruder.secretKey)], PLUGIN)).resolves.toBe(false);
    await expect(getPluginSigningKeys()).rejects.toMatchObject({ name: 'SigningKeyNotPinnedError' });
  });

  it('takes every key of the pin while rotating', async () => {
    pin(b64(operator.publicKey), b64(next.publicKey));
    serveKeys(hybridDoc(next.publicKey));
    await expect(verifySignature(CODE, [await hybridSignature(next.secretKey)], PLUGIN)).resolves.toBe(true);
  });

  it('holds the plugin with the key-not-pinned state', async () => {
    pin(b64(operator.publicKey));
    serveKeys(hybridDoc(intruder.publicKey));
    await expect(checkManagedShape(PLUGIN)).rejects.toMatchObject({ name: 'ShapeUncheckedError', state: 'key-not-pinned' });
  });
});

describe('a server without the hybrid key', () => {
  it('with its Ed25519 key pinned, verifies', async () => {
    pin(operatorEd.publicKey);
    serveKeys(edDoc(operatorEd));
    await expect(verifySignature(CODE, edSignature(operatorEd), PLUGIN)).resolves.toBe(true);
  });

  it('with another Ed25519 key, verifies nothing', async () => {
    pin(operatorEd.publicKey);
    serveKeys(edDoc(intruderEd));
    await expect(verifySignature(CODE, edSignature(intruderEd), PLUGIN)).resolves.toBe(false);
  });

  it('is refused when the pin holds a hybrid key, even with its Ed25519 key pinned too', async () => {
    pin(operatorEd.publicKey, b64(operator.publicKey));
    serveKeys(edDoc(operatorEd));
    await expect(verifySignature(CODE, edSignature(operatorEd), PLUGIN)).resolves.toBe(false);
  });
});

describe('a server that signs nothing', () => {
  it('without a pin, still gets an unsigned bundle of a plugin that is not privileged loaded (unchanged)', async () => {
    serveKeys(null);
    await expect(downloadManagedBundle({ ...PLUGIN, tier: null })).resolves.toBe(CODE);
  });

  it('with a pin, gets nothing loaded', async () => {
    pin(operatorEd.publicKey);
    serveKeys(null);
    await expect(downloadManagedBundle({ ...PLUGIN, tier: null })).rejects.toThrow(/signs nothing/);
  });
});

const frameSignature = await hybridSignature(intruder.secretKey, SIGNATURE_CONTEXTS.privilegedFrameBundle);
const operatorFrameSignature = await hybridSignature(operator.secretKey, SIGNATURE_CONTEXTS.privilegedFrameBundle);

describe('a frame on the plugin origin', () => {
  const meta = (key: Uint8Array) => JSON.stringify({ alg: 'mldsa65-ed25519', publicKey: b64(key) });
  const check = (key: Uint8Array, signature = frameSignature) =>
    assertBundleSigned(CODE, [signature], meta(key), { id: PLUGIN.id, version: PLUGIN.version });

  it('without a pin, runs what the key in its document verifies (unchanged)', async () => {
    await expect(check(intruder.publicKey)).resolves.toBeUndefined();
  });

  it('with a pin, refuses a key in its document that is not pinned', async () => {
    pin(b64(operator.publicKey));
    await expect(check(intruder.publicKey)).rejects.toThrow(/does not pin/);
  });

  it('with a pin, runs what a pinned key verifies', async () => {
    pin(b64(operator.publicKey));
    await expect(check(operator.publicKey, operatorFrameSignature)).resolves.toBeUndefined();
  });

  it('refuses everything when its script was built without a value for the pin', async () => {
    vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', undefined);
    await expect(check(operator.publicKey, operatorFrameSignature)).rejects.toThrow(/built without the setting/);
    // As in the browser, where there is no `process` at all.
    vi.stubGlobal('process', undefined);
    try {
      await expect(check(operator.publicKey, operatorFrameSignature)).rejects.toThrow(/built without the setting/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('refuses everything when the page pins keys and its script does not', async () => {
    const run = assertBundleSigned(CODE, [operatorFrameSignature], meta(operator.publicKey), { id: PLUGIN.id, version: PLUGIN.version, signingKeysPinned: true });
    await expect(run).rejects.toThrow(/frames were built without them/);
  });

  it('with a hybrid key pinned, refuses an Ed25519 key in its document', async () => {
    pin(operatorEd.publicKey, b64(operator.publicKey));
    const edMeta = JSON.stringify({ alg: 'ed25519', publicKey: operatorEd.publicKey });
    await expect(assertBundleSigned(CODE, [{ alg: 'ed25519', signature: 'x' }], edMeta, PLUGIN)).rejects.toThrow(/does not pin/);
  });
});
