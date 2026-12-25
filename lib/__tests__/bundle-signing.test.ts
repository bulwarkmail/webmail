import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';
import { statementText } from '../plugin-sandbox/bundle-statement';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));

import {
  signatureProblem,
  getPluginSigningKeys,
  invalidatePluginSigningKeyCache,
} from '../plugin-sandbox/bundle-signing';

// Mirror lib/admin/plugin-signing.ts: raw 32-byte public key = last 32 bytes
// of the SPKI DER; signature = base64 of the 64-byte Ed25519 signature over
// the UTF-8 bundle bytes. The hybrid signature is lib/pqc's composite over the
// bundle's statement (bundle-statement.ts) under the plugin-bundle context.
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
const publicKeyB64 = spki.subarray(spki.length - 32).toString('base64');
const CODE = 'export default { activate() {} }';
const edSignature = nodeSign(null, Buffer.from(CODE, 'utf-8'), privateKey).toString('base64');
const ed = (signature: string) => [{ alg: 'ed25519', signature }];

/** The plugin the client loads. */
const PLUGIN = {
  id: 'notes', version: '1.2.0', tier: null as string | null, permissions: ['email:read', 'ui:toolbar'],
  httpOrigins: ['https://api.notes.example'], apiPostPaths: [] as string[], credentials: { notes: { label: 'Notes', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'token', origin: 'https://api.notes.example' } } as unknown,
};
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const statementOf = (fields: Partial<typeof PLUGIN & { bundleHash: string }> = {}) =>
  statementText({ ...PLUGIN, bundleHash: sha256(CODE), ...fields });

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const hybrid = await generateCompositeKeyPair();
const hybridKeyB64 = b64(hybrid.publicKey);
async function signHybrid(statement: string, context: SignatureContext = SIGNATURE_CONTEXTS.pluginBundle, secretKey = hybrid.secretKey) {
  return { alg: 'mldsa65-ed25519', statement, signature: b64(await signComposite(secretKey, new TextEncoder().encode(statement), context)) };
}
const hybridSignature = await signHybrid(statementOf());

/** The key documents a server of each kind hands out. */
const OLD_SHAPE = { algorithm: 'ed25519', publicKey: publicKeyB64 };
const ED25519_ONLY = { ...OLD_SHAPE, keys: [] };
const WITH_HYBRID = { ...OLD_SHAPE, keys: [{ alg: 'mldsa65-ed25519', publicKey: hybridKeyB64 }] };

const realCrypto = globalThis.crypto;

function pubkeyResponse(body: unknown, status = 200) {
  return { ok: status < 300, status, json: async () => body };
}

function serve(doc: unknown, status = 200) {
  invalidatePluginSigningKeyCache();
  mocks.apiFetch.mockResolvedValue(pubkeyResponse(doc, status));
}

function flipped(signature: string, index: number): string {
  const bytes = Buffer.from(signature, 'base64');
  bytes[index] ^= 0x01;
  return bytes.toString('base64');
}

const verify = async (code: string, signatures: Array<{ alg: string; signature: string; statement?: string }>, expected = PLUGIN) =>
  (await signatureProblem(code, signatures, expected)) === null;

beforeEach(() => {
  mocks.apiFetch.mockReset();
  serve(OLD_SHAPE);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('a server without a hybrid key', () => {
  it('accepts an Ed25519 signature with the key document of older versions', async () => {
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(true);
  });

  it('accepts an Ed25519 signature when the document lists no other key', async () => {
    serve(ED25519_ONLY);
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(true);
  });

  it('rejects tampered code', async () => {
    await expect(verify(CODE + ' ', ed(edSignature))).resolves.toBe(false);
  });

  it('rejects a malformed or missing signature', async () => {
    await expect(verify(CODE, [])).resolves.toBe(false);
    await expect(verify(CODE, ed(''))).resolves.toBe(false);
    await expect(verify(CODE, ed('AAAA'))).resolves.toBe(false);
    await expect(verify(CODE, ed('!!not-base64!!'))).resolves.toBe(false);
  });

  it('never reads a signature of an algorithm it does not know as Ed25519', async () => {
    await expect(verify(CODE, [{ alg: 'ed448', signature: edSignature }])).resolves.toBe(false);
    await expect(verify(CODE, [{ alg: 'Ed25519', signature: edSignature }])).resolves.toBe(false);
  });

  it('rejects when the public key cannot be fetched, and tries again next time', async () => {
    serve({ error: 'Signing key unavailable' }, 500);
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
    mocks.apiFetch.mockResolvedValue(pubkeyResponse(OLD_SHAPE));
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(true);
  });

  it('rejects a public key of the wrong algorithm or size', async () => {
    serve({ algorithm: 'rsa', publicKey: publicKeyB64 });
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
    serve({ algorithm: 'ed25519', publicKey: 'AAAA' });
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('fetches the public keys once per page', async () => {
    await verify(CODE, ed(edSignature));
    await verify(CODE, ed(edSignature));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    const keys = await getPluginSigningKeys();
    expect(keys?.ed25519).toHaveLength(32);
    expect(keys?.hybridRequired).toBe(false);
  });

  it('tells a server with no key document (404) from one whose keys failed', async () => {
    serve({}, 404);
    await expect(getPluginSigningKeys()).resolves.toBeNull();
    serve({ error: 'This instance signs plugins with a different key' }, 503);
    await expect(getPluginSigningKeys()).rejects.toThrow(/different key/);
  });
});

describe('a server with the hybrid key', () => {
  beforeEach(() => serve(WITH_HYBRID));

  it('accepts its hybrid signature of the statement for this plugin and code', async () => {
    await expect(verify(CODE, [...ed(edSignature), hybridSignature])).resolves.toBe(true);
  });

  it('refuses a bundle with only the Ed25519 signature', async () => {
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('refuses a hybrid signature with either half broken', async () => {
    for (const index of [0, 3308, 3309, 3372]) {
      await expect(verify(CODE, [{ ...hybridSignature, signature: flipped(hybridSignature.signature, index) }])).resolves.toBe(false);
    }
  });

  it('refuses tampered code', async () => {
    await expect(verify(CODE + ' ', [hybridSignature])).resolves.toBe(false);
  });

  // The signature names the plugin, so a bundle and its signature
  // files copied to another plugin, or served under another version, tier or
  // permissions, no longer pass.
  it.each([
    ['another plugin', { id: 'other' }],
    ['another version', { version: '1.1.0' }],
    ['a privileged tier', { tier: 'privileged' }],
    ['more permissions', { permissions: ['email:read', 'ui:toolbar', 'crypto:full'] }],
    // What it may reach on the network is signed too.
    ['another web origin', { httpOrigins: ['https://api.notes.example', 'https://evil.example'] }],
    ['an API path', { apiPostPaths: ['/api/admin/plugins'] }],
    ['a credential for another server', { credentials: { notes: { label: 'Notes', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'token', origin: 'https://evil.example' } } }],
    ['no credentials', { credentials: undefined }],
  ])('refuses a signature when the client loads %s', async (_name, change) => {
    await expect(verify(CODE, [hybridSignature], { ...PLUGIN, ...change } as typeof PLUGIN)).resolves.toBe(false);
  });

  // A registry entry with a string where a list belongs: read as none, it would match a statement
  // signed with none, while `.includes` on the string grants every substring.
  it.each([
    ['permissions', { permissions: [] as string[] }, { permissions: 'email:read' }],
    ['web origins', { httpOrigins: [] as string[] }, { httpOrigins: 'https://evil.example' }],
    ['API paths', { apiPostPaths: [] as string[] }, { apiPostPaths: '/api/admin/plugins' }],
    ['embeds', { frameOrigins: [] as string[] }, { frameOrigins: [{}] }],
  ])('refuses a signature for no %s when the client loads them as something other than a list', async (_name, signed, loaded) => {
    const signature = await signHybrid(statementText({ ...PLUGIN, bundleHash: sha256(CODE), ...signed }));
    await expect(verify(CODE, [signature], { ...PLUGIN, ...signed })).resolves.toBe(true);
    await expect(verify(CODE, [signature], { ...PLUGIN, ...loaded } as unknown as typeof PLUGIN)).resolves.toBe(false);
  });

  it('takes permissions in any order', async () => {
    await expect(verify(CODE, [hybridSignature], { ...PLUGIN, permissions: ['ui:toolbar', 'email:read'] })).resolves.toBe(true);
  });

  it('refuses a statement that is not canonical, even when signed', async () => {
    const loose = JSON.stringify({ version: PLUGIN.version, id: PLUGIN.id, bundleHash: sha256(CODE), tier: null, permissions: PLUGIN.permissions });
    await expect(verify(CODE, [await signHybrid(loose)])).resolves.toBe(false);
  });

  it('refuses a signature whose statement was swapped for another', async () => {
    await expect(verify(CODE, [{ ...hybridSignature, statement: statementOf({ version: '9.9.9' }) }], { ...PLUGIN, version: '9.9.9' })).resolves.toBe(false);
  });

  it('refuses a hybrid signature made for a privileged frame', async () => {
    const frame = await signHybrid(statementOf(), SIGNATURE_CONTEXTS.privilegedFrameBundle);
    await expect(verify(CODE, [frame])).resolves.toBe(false);
  });

  it('refuses a hybrid signature by another key', async () => {
    const other = await generateCompositeKeyPair();
    await expect(verify(CODE, [await signHybrid(statementOf(), SIGNATURE_CONTEXTS.pluginBundle, other.secretKey)])).resolves.toBe(false);
  });

  it('refuses a signature under an algorithm id it does not know', async () => {
    await expect(verify(CODE, [{ ...hybridSignature, alg: 'mldsa87-ed448' }])).resolves.toBe(false);
  });

  it('still verifies on a page without crypto.subtle (plain http, #636)', async () => {
    vi.stubGlobal('crypto', { getRandomValues: (array: Uint8Array) => realCrypto.getRandomValues(array) });
    expect(globalThis.crypto.subtle).toBeUndefined();
    // Such a page has no crypto.subtle from the start: fresh modules, so lib/pqc decides on
    // native or noble without it, as it would there. (It decides once per page; the modules
    // loaded above chose with WebCrypto, which has ML-DSA-65 natively from Node 24.)
    vi.resetModules();
    const fresh = await import('../plugin-sandbox/bundle-signing');
    expect((await (await import('@/lib/pqc/signature')).loadCompositeHalves()).mldsa.implementation).toBe('noble');
    await expect(fresh.signatureProblem(CODE, [hybridSignature], PLUGIN)).resolves.toBeNull();
    await expect(fresh.signatureProblem(CODE, ed(edSignature), PLUGIN)).resolves.not.toBeNull();
  });
});

describe('a key document with keys this version cannot use', () => {
  it('takes no Ed25519 signature when the listed key is of an unknown algorithm', async () => {
    serve({ ...OLD_SHAPE, keys: [{ alg: 'mldsa87-ed448', publicKey: hybridKeyB64 }] });
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('takes nothing when the listed hybrid key is broken', async () => {
    serve({ ...OLD_SHAPE, keys: [{ alg: 'mldsa65-ed25519', publicKey: 'AAAA' }] });
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
    await expect(verify(CODE, [hybridSignature])).resolves.toBe(false);
  });

  // `keys` that is there but not a list counts as a broken key, not as none.
  it.each([[{}], ['x'], [7]])('takes no Ed25519 signature when keys is %j', async (keys) => {
    serve({ ...OLD_SHAPE, keys });
    await expect(verify(CODE, ed(edSignature))).resolves.toBe(false);
  });
});
