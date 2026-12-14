import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));

import {
  verifySignature,
  getPluginSigningKeys,
  invalidatePluginSigningKeyCache,
} from '../plugin-sandbox/bundle-signing';

// Mirror lib/admin/plugin-signing.ts: raw 32-byte public key = last 32 bytes
// of the SPKI DER; signature = base64 of the 64-byte Ed25519 signature over
// the UTF-8 bundle bytes. The hybrid signature is lib/pqc's composite under
// the plugin-bundle context.
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
const publicKeyB64 = spki.subarray(spki.length - 32).toString('base64');
const CODE = 'export default { activate() {} }';
const edSignature = nodeSign(null, Buffer.from(CODE, 'utf-8'), privateKey).toString('base64');
const ed = (signature: string) => [{ alg: 'ed25519', signature }];

const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const hybrid = await generateCompositeKeyPair();
const hybridKeyB64 = b64(hybrid.publicKey);
const signHybrid = async (code: string, context: SignatureContext = SIGNATURE_CONTEXTS.pluginBundle, secretKey = hybrid.secretKey) =>
  b64(await signComposite(secretKey, new TextEncoder().encode(code), context));
const hybridSignature = await signHybrid(CODE);

/** The key documents a server of each kind hands out. */
const OLD_SHAPE = { algorithm: 'ed25519', publicKey: publicKeyB64 };
const ED25519_ONLY = { ...OLD_SHAPE, keys: [] };
const WITH_HYBRID = { ...OLD_SHAPE, keys: [{ alg: 'mldsa65-ed25519', publicKey: hybridKeyB64 }] };

const realCrypto = globalThis.crypto;

function pubkeyResponse(body: unknown, ok = true) {
  return { ok, status: ok ? 200 : 500, json: async () => body };
}

function serve(doc: unknown) {
  invalidatePluginSigningKeyCache();
  mocks.apiFetch.mockResolvedValue(pubkeyResponse(doc));
}

function flipped(signature: string, index: number): string {
  const bytes = Buffer.from(signature, 'base64');
  bytes[index] ^= 0x01;
  return bytes.toString('base64');
}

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
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(true);
  });

  it('accepts an Ed25519 signature when the document lists no other key', async () => {
    serve(ED25519_ONLY);
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(true);
  });

  it('rejects tampered code', async () => {
    await expect(verifySignature(CODE + ' ', ed(edSignature))).resolves.toBe(false);
  });

  it('rejects a malformed or missing signature', async () => {
    await expect(verifySignature(CODE, [])).resolves.toBe(false);
    await expect(verifySignature(CODE, ed(''))).resolves.toBe(false);
    await expect(verifySignature(CODE, ed('AAAA'))).resolves.toBe(false);
    await expect(verifySignature(CODE, ed('!!not-base64!!'))).resolves.toBe(false);
  });

  it('never reads a signature of an algorithm it does not know as Ed25519', async () => {
    await expect(verifySignature(CODE, [{ alg: 'ed448', signature: edSignature }])).resolves.toBe(false);
    await expect(verifySignature(CODE, [{ alg: 'Ed25519', signature: edSignature }])).resolves.toBe(false);
  });

  it('rejects when the public key cannot be fetched', async () => {
    mocks.apiFetch.mockResolvedValue(pubkeyResponse({ error: 'Signing key unavailable' }, false));
    invalidatePluginSigningKeyCache();
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('rejects a public key of the wrong algorithm or size', async () => {
    serve({ algorithm: 'rsa', publicKey: publicKeyB64 });
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
    serve({ algorithm: 'ed25519', publicKey: 'AAAA' });
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('fetches the public keys once per page', async () => {
    await verifySignature(CODE, ed(edSignature));
    await verifySignature(CODE, ed(edSignature));
    expect(mocks.apiFetch).toHaveBeenCalledTimes(1);
    const keys = await getPluginSigningKeys();
    expect(keys?.ed25519).toHaveLength(32);
    expect(keys?.hybridRequired).toBe(false);
  });
});

describe('a server with the hybrid key', () => {
  beforeEach(() => serve(WITH_HYBRID));

  it('accepts its hybrid signature', async () => {
    await expect(verifySignature(CODE, [...ed(edSignature), { alg: 'mldsa65-ed25519', signature: hybridSignature }])).resolves.toBe(true);
  });

  it('refuses a bundle with only the Ed25519 signature', async () => {
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('refuses a hybrid signature with either half broken', async () => {
    for (const index of [0, 3308, 3309, 3372]) {
      await expect(verifySignature(CODE, [{ alg: 'mldsa65-ed25519', signature: flipped(hybridSignature, index) }])).resolves.toBe(false);
    }
  });

  it('refuses tampered code', async () => {
    await expect(verifySignature(CODE + ' ', [{ alg: 'mldsa65-ed25519', signature: hybridSignature }])).resolves.toBe(false);
  });

  it('refuses a hybrid signature made for a privileged frame', async () => {
    const frame = await signHybrid(CODE, SIGNATURE_CONTEXTS.privilegedFrameBundle);
    await expect(verifySignature(CODE, [{ alg: 'mldsa65-ed25519', signature: frame }])).resolves.toBe(false);
  });

  it('refuses a hybrid signature by another key', async () => {
    const other = await generateCompositeKeyPair();
    await expect(verifySignature(CODE, [{ alg: 'mldsa65-ed25519', signature: await signHybrid(CODE, SIGNATURE_CONTEXTS.pluginBundle, other.secretKey) }])).resolves.toBe(false);
  });

  it('refuses a signature under an algorithm id it does not know', async () => {
    await expect(verifySignature(CODE, [{ alg: 'mldsa87-ed448', signature: hybridSignature }])).resolves.toBe(false);
  });

  it('still verifies on a page without crypto.subtle (plain http, #636)', async () => {
    vi.stubGlobal('crypto', { getRandomValues: (array: Uint8Array) => realCrypto.getRandomValues(array) });
    expect(globalThis.crypto.subtle).toBeUndefined();
    await expect(verifySignature(CODE, [{ alg: 'mldsa65-ed25519', signature: hybridSignature }])).resolves.toBe(true);
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
  });
});

describe('a key document with keys this version cannot use', () => {
  it('takes no Ed25519 signature when the listed key is of an unknown algorithm', async () => {
    serve({ ...OLD_SHAPE, keys: [{ alg: 'mldsa87-ed448', publicKey: hybridKeyB64 }] });
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
  });

  it('takes nothing when the listed hybrid key is broken', async () => {
    serve({ ...OLD_SHAPE, keys: [{ alg: 'mldsa65-ed25519', publicKey: 'AAAA' }] });
    await expect(verifySignature(CODE, ed(edSignature))).resolves.toBe(false);
    await expect(verifySignature(CODE, [{ alg: 'mldsa65-ed25519', signature: hybridSignature }])).resolves.toBe(false);
  });
});
