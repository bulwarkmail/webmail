// A frame on the plugin origin runs a bundle only with the server's signature
// for a privileged frame, under the key in its own document (protocol.ts,
// frame-bundle-check.ts).
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash, generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';
import { assertBundleSigned } from '../plugin-sandbox/frame-bundle-check';
import { statementText } from '../plugin-sandbox/bundle-statement';

// What the sandbox build inlines when no key is pinned (pinned-signing-keys.ts).
beforeAll(() => { vi.stubEnv('NEXT_PUBLIC_PLUGIN_SIGNING_KEYS', ''); });
afterAll(() => { vi.unstubAllEnvs(); });

const CODE = 'module.exports = { activate() {} };';
const PREFIX = 'bulwark-privileged-frame-bundle-v1\n';
const PLUGIN = { id: 'vault', version: '2.0.0' };
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');
const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const statementOf = (fields: Partial<{ id: string; version: string; bundleHash: string }> = {}) =>
  statementText({ ...PLUGIN, bundleHash: sha256(CODE), tier: 'privileged', permissions: ['crypto:full'], ...fields });

const hybrid = await generateCompositeKeyPair();
const hybridMeta = JSON.stringify({ alg: 'mldsa65-ed25519', publicKey: b64(hybrid.publicKey) });
async function signHybrid(statement: string, context: SignatureContext = SIGNATURE_CONTEXTS.privilegedFrameBundle) {
  return { alg: 'mldsa65-ed25519', statement, signature: b64(await signComposite(hybrid.secretKey, new TextEncoder().encode(statement), context)) };
}
const frameSignature = await signHybrid(statementOf());

const ed = generateKeyPairSync('ed25519');
const edRaw = Buffer.from(ed.publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64');
const edMeta = JSON.stringify({ alg: 'ed25519', publicKey: edRaw });
const edFrameSignature = nodeSign(null, Buffer.from(PREFIX + CODE), ed.privateKey).toString('base64');

function flipped(signature: string, index: number): string {
  const bytes = Buffer.from(signature, 'base64');
  bytes[index] ^= 0x01;
  return bytes.toString('base64');
}

const check = (code: string, signatures: Parameters<typeof assertBundleSigned>[1], meta: string | null, plugin = PLUGIN) =>
  assertBundleSigned(code, signatures, meta, plugin);

describe('a frame whose document names the hybrid key', () => {
  it('runs a bundle with the hybrid frame signature', async () => {
    await expect(check(CODE, [frameSignature], hybridMeta)).resolves.toBeUndefined();
  });

  it('refuses an Ed25519 frame signature alone, and says an update may be rolling out', async () => {
    await expect(check(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], hybridMeta)).rejects.toThrow(/different Bulwark versions/);
  });

  it('refuses a hybrid signature with either half broken', async () => {
    for (const index of [0, 3308, 3309, 3372]) {
      await expect(check(CODE, [{ ...frameSignature, signature: flipped(frameSignature.signature, index) }], hybridMeta)).rejects.toThrow(/not the one the server signed/);
    }
  });

  it('refuses the signature of the install (the plugin-bundle context)', async () => {
    const install = await signHybrid(statementOf(), SIGNATURE_CONTEXTS.pluginBundle);
    await expect(check(CODE, [install], hybridMeta)).rejects.toThrow(/not the one the server signed/);
  });

  it('refuses another bundle', async () => {
    await expect(check(CODE + ';', [frameSignature], hybridMeta)).rejects.toThrow(/not the one the server signed/);
  });

  // The frame signature names the plugin and version too.
  it.each([
    ['another plugin', { id: 'other', version: '2.0.0' }],
    ['another version', { id: 'vault', version: '1.0.0' }],
  ])('refuses a signature for %s', async (_name, plugin) => {
    await expect(check(CODE, [frameSignature], hybridMeta, plugin)).rejects.toThrow(/not the one the server signed/);
  });

  it('refuses a signature without its statement', async () => {
    await expect(check(CODE, [{ alg: frameSignature.alg, signature: frameSignature.signature }], hybridMeta)).rejects.toThrow(/not the one the server signed/);
  });
});

describe('a frame whose document names an Ed25519 key (a server without the hybrid key)', () => {
  it('runs a bundle with the Ed25519 frame signature', async () => {
    await expect(check(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], edMeta)).resolves.toBeUndefined();
  });

  it('refuses the Ed25519 signature of the install, which lacks the frame prefix', async () => {
    const install = nodeSign(null, Buffer.from(CODE), ed.privateKey).toString('base64');
    await expect(check(CODE, [{ alg: 'ed25519', signature: install }], edMeta)).rejects.toThrow(/not the one the server signed/);
  });

  it('never reads a signature under another id as Ed25519', async () => {
    await expect(check(CODE, [{ alg: 'ed448', signature: edFrameSignature }], edMeta)).rejects.toThrow(/none was given/);
  });
});

describe('keys and signatures it cannot use', () => {
  // A valid Ed25519 key and frame signature, both labelled with an id this
  // version doesn't know: without the rule they would be taken as Ed25519.
  it('refuses everything under a key of an unknown algorithm', async () => {
    const meta = JSON.stringify({ alg: 'ed448', publicKey: edRaw });
    await expect(check(CODE, [{ alg: 'ed448', signature: edFrameSignature }], meta)).rejects.toThrow(/does not know/);
  });

  it('says so when its document is of an older version (a raw key)', async () => {
    await expect(check(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], edRaw)).rejects.toThrow(/different Bulwark versions/);
  });

  it.each([
    ['no key', null],
    ['a key that is not base64', JSON.stringify({ alg: 'ed25519', publicKey: '***' })],
  ])('runs nothing with %s', async (_name, meta) => {
    await expect(check(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], meta)).rejects.toThrow(/none was given/);
  });

  it('runs nothing without signatures', async () => {
    await expect(check(CODE, undefined, hybridMeta)).rejects.toThrow(/none was given/);
    await expect(check(CODE, [], hybridMeta)).rejects.toThrow(/none was given/);
  });
});
