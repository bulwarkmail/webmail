// A frame on the plugin origin runs a bundle only with the server's signature
// for a privileged frame, under the key in its own document (protocol.ts,
// frame-bundle-check.ts).
import { describe, expect, it } from 'vitest';
import { generateKeyPairSync, sign as nodeSign } from 'node:crypto';
import { generateCompositeKeyPair, signComposite } from '@/lib/pqc/signature';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';
import { assertBundleSigned } from '../plugin-sandbox/frame-bundle-check';

const CODE = 'module.exports = { activate() {} };';
const PREFIX = 'bulwark-privileged-frame-bundle-v1\n';
const b64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

const hybrid = await generateCompositeKeyPair();
const hybridMeta = JSON.stringify({ alg: 'mldsa65-ed25519', publicKey: b64(hybrid.publicKey) });
const signHybrid = async (code: string, context: SignatureContext) => b64(await signComposite(hybrid.secretKey, new TextEncoder().encode(code), context));
const frameSignature = await signHybrid(CODE, SIGNATURE_CONTEXTS.privilegedFrameBundle);

const ed = generateKeyPairSync('ed25519');
const edRaw = Buffer.from(ed.publicKey.export({ format: 'jwk' }).x as string, 'base64url').toString('base64');
const edMeta = JSON.stringify({ alg: 'ed25519', publicKey: edRaw });
const edFrameSignature = nodeSign(null, Buffer.from(PREFIX + CODE), ed.privateKey).toString('base64');

function flipped(signature: string, index: number): string {
  const bytes = Buffer.from(signature, 'base64');
  bytes[index] ^= 0x01;
  return bytes.toString('base64');
}

describe('a frame whose document names the hybrid key', () => {
  it('runs a bundle with the hybrid frame signature', async () => {
    await expect(assertBundleSigned(CODE, [{ alg: 'mldsa65-ed25519', signature: frameSignature }], hybridMeta)).resolves.toBeUndefined();
  });

  it('refuses an Ed25519 frame signature alone', async () => {
    await expect(assertBundleSigned(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], hybridMeta)).rejects.toThrow(/none was given/);
  });

  it('refuses a hybrid signature with either half broken', async () => {
    for (const index of [0, 3308, 3309, 3372]) {
      await expect(assertBundleSigned(CODE, [{ alg: 'mldsa65-ed25519', signature: flipped(frameSignature, index) }], hybridMeta)).rejects.toThrow(/not the one the server signed/);
    }
  });

  it('refuses the signature of the install (the plugin-bundle context)', async () => {
    const install = await signHybrid(CODE, SIGNATURE_CONTEXTS.pluginBundle);
    await expect(assertBundleSigned(CODE, [{ alg: 'mldsa65-ed25519', signature: install }], hybridMeta)).rejects.toThrow(/not the one the server signed/);
  });

  it('refuses another bundle', async () => {
    await expect(assertBundleSigned(CODE + ';', [{ alg: 'mldsa65-ed25519', signature: frameSignature }], hybridMeta)).rejects.toThrow(/not the one the server signed/);
  });
});

describe('a frame whose document names an Ed25519 key (a server without the hybrid key)', () => {
  it('runs a bundle with the Ed25519 frame signature', async () => {
    await expect(assertBundleSigned(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], edMeta)).resolves.toBeUndefined();
  });

  it('refuses the Ed25519 signature of the install, which lacks the frame prefix', async () => {
    const install = nodeSign(null, Buffer.from(CODE), ed.privateKey).toString('base64');
    await expect(assertBundleSigned(CODE, [{ alg: 'ed25519', signature: install }], edMeta)).rejects.toThrow(/not the one the server signed/);
  });

  it('never reads a signature under another id as Ed25519', async () => {
    await expect(assertBundleSigned(CODE, [{ alg: 'ed448', signature: edFrameSignature }], edMeta)).rejects.toThrow(/none was given/);
  });
});

describe('keys and signatures it cannot use', () => {
  it('refuses everything under a key of an unknown algorithm', async () => {
    const meta = JSON.stringify({ alg: 'mldsa87-ed448', publicKey: b64(hybrid.publicKey) });
    await expect(assertBundleSigned(CODE, [{ alg: 'mldsa87-ed448', signature: frameSignature }], meta)).rejects.toThrow(/does not know/);
  });

  it.each([
    ['no key', null],
    ['a raw key without its algorithm (the format of older versions)', edRaw],
    ['a key that is not base64', JSON.stringify({ alg: 'ed25519', publicKey: '***' })],
  ])('runs nothing with %s', async (_name, meta) => {
    await expect(assertBundleSigned(CODE, [{ alg: 'ed25519', signature: edFrameSignature }], meta)).rejects.toThrow(/none was given/);
  });

  it('runs nothing without signatures', async () => {
    await expect(assertBundleSigned(CODE, undefined, hybridMeta)).rejects.toThrow(/none was given/);
    await expect(assertBundleSigned(CODE, [], hybridMeta)).rejects.toThrow(/none was given/);
  });
});
