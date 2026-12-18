/**
 * The composite signature: every implementation verifies what every other
 * signed, and nothing short of both halves over the right message, key and
 * context verifies.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { ed25519 } from '@noble/curves/ed25519.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { COMPOSITE_PUBLIC_KEY_BYTES, COMPOSITE_SIGNATURE_BYTES, compositeForKnownAnswers, compositeWith, generateCompositeKeyPair, nativeEd25519, nobleEd25519, nobleMlDsa65, signComposite, verifyComposite, verifyEd25519Strict } from '../signature';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '../ids';
import { HALVES, NATIVE_ED25519, hex, nativeRequirement } from './implementations';
import vectors from './fixtures/mldsa65-ed25519.bulwark.json';

nativeRequirement();

const MESSAGE = new TextEncoder().encode('bundle bytes');
const CTX = SIGNATURE_CONTEXTS.pluginBundle;
const CTX_BYTES = new TextEncoder().encode(CTX);
const SPLIT_KEY = 1952;
const SPLIT_SIGNATURE = 3309;

function flipped(bytes: Uint8Array, index: number): Uint8Array {
  const copy = new Uint8Array(bytes);
  copy[index] ^= 0x01;
  return copy;
}

describe('across implementations', () => {
  for (const signer of HALVES) {
    for (const verifier of HALVES) {
      it(`${signer.name} signs, ${verifier.name} verifies`, async () => {
        const secretKey = crypto.getRandomValues(new Uint8Array(64));
        const publicKey = await compositeWith(signer.halves).publicKey(secretKey);
        expect(publicKey).toEqual(await compositeWith(verifier.halves).publicKey(secretKey));
        const signature = await compositeWith(signer.halves).sign(secretKey, MESSAGE, CTX);
        expect(await compositeWith(verifier.halves).verify(publicKey, MESSAGE, signature, CTX)).toBe(true);
      });
    }
  }
});

describe.each(HALVES.map(({ name, halves }) => [name, halves] as const))('refused, %s', (_name, halves) => {
  const scheme = compositeWith(halves);
  const keys = (async () => {
    const secretKey = crypto.getRandomValues(new Uint8Array(64));
    const publicKey = await scheme.publicKey(secretKey);
    return { secretKey, publicKey, signature: await scheme.sign(secretKey, MESSAGE, CTX) };
  })();

  it('a good signature verifies (so the refusals below are about the change)', async () => {
    const { publicKey, signature } = await keys;
    expect(await scheme.verify(publicKey, MESSAGE, signature, CTX)).toBe(true);
  });

  it('a byte flipped in the ML-DSA half', async () => {
    const { publicKey, signature } = await keys;
    for (const index of [0, 1000, SPLIT_SIGNATURE - 1]) expect(await scheme.verify(publicKey, MESSAGE, flipped(signature, index), CTX)).toBe(false);
  });

  it('a byte flipped in the Ed25519 half', async () => {
    const { publicKey, signature } = await keys;
    for (const index of [SPLIT_SIGNATURE, SPLIT_SIGNATURE + 40, COMPOSITE_SIGNATURE_BYTES - 1]) expect(await scheme.verify(publicKey, MESSAGE, flipped(signature, index), CTX)).toBe(false);
  });

  it('a byte flipped in either half of the public key', async () => {
    const { publicKey, signature } = await keys;
    expect(await scheme.verify(flipped(publicKey, 5), MESSAGE, signature, CTX)).toBe(false);
    expect(await scheme.verify(flipped(publicKey, SPLIT_KEY + 5), MESSAGE, signature, CTX)).toBe(false);
  });

  it('either half alone, zeroed or cut off', async () => {
    const { publicKey, signature } = await keys;
    const noMlDsa = new Uint8Array(signature);
    noMlDsa.fill(0, 0, SPLIT_SIGNATURE);
    const noEd = new Uint8Array(signature);
    noEd.fill(0, SPLIT_SIGNATURE);
    expect(await scheme.verify(publicKey, MESSAGE, noMlDsa, CTX)).toBe(false);
    expect(await scheme.verify(publicKey, MESSAGE, noEd, CTX)).toBe(false);
    expect(await scheme.verify(publicKey, MESSAGE, signature.subarray(SPLIT_SIGNATURE), CTX)).toBe(false);
    expect(await scheme.verify(publicKey, MESSAGE, signature.subarray(0, SPLIT_SIGNATURE), CTX)).toBe(false);
    expect(await scheme.verify(publicKey.subarray(SPLIT_KEY), MESSAGE, signature, CTX)).toBe(false);
  });

  it('the Ed25519 half stripped out and presented as a plain `ed25519` signature', async () => {
    const { publicKey, signature } = await keys;
    // The half signs M' (prefix, label, SHA-512 of the message), never the message itself.
    expect(ed25519.verify(signature.subarray(SPLIT_SIGNATURE), MESSAGE, publicKey.subarray(SPLIT_KEY))).toBe(false);
  });

  it('the ML-DSA half stripped out and presented as a plain ML-DSA-65 signature', async () => {
    const { publicKey, signature } = await keys;
    expect(ml_dsa65.verify(signature.subarray(0, SPLIT_SIGNATURE), MESSAGE, publicKey.subarray(0, SPLIT_KEY))).toBe(false);
  });

  it('halves made for another composite label', async () => {
    const { secretKey, publicKey } = await keys;
    // A signature over M' with the label of another composite algorithm, made with the same keys.
    const label = new TextEncoder().encode('COMPSIG-MLDSA65-ECDSA-P256-SHA512');
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-512', MESSAGE));
    const m = new Uint8Array([...new TextEncoder().encode('CompositeAlgorithmSignatures2025'), ...label, CTX_BYTES.length, ...CTX_BYTES, ...digest]);
    const forged = new Uint8Array([
      ...(await halves.mldsa.sign(secretKey.subarray(0, 32), m, label)),
      ...(await halves.ed25519.sign(secretKey.subarray(32), m, new Uint8Array(0))),
    ]);
    expect(await scheme.verify(publicKey, MESSAGE, forged, CTX)).toBe(false);
  });

  it('another message, another context, another key', async () => {
    const { publicKey, signature } = await keys;
    expect(await scheme.verify(publicKey, new TextEncoder().encode('bundle bytes!'), signature, CTX)).toBe(false);
    expect(await scheme.verify(publicKey, MESSAGE, signature, SIGNATURE_CONTEXTS.licence)).toBe(false);
    const other = await scheme.publicKey(crypto.getRandomValues(new Uint8Array(64)));
    expect(await scheme.verify(other, MESSAGE, signature, CTX)).toBe(false);
  });

  it('wrong lengths and a context over 255 bytes, without throwing', async () => {
    const { publicKey, signature } = await keys;
    expect(await scheme.verify(publicKey, MESSAGE, new Uint8Array([...signature, 0]), CTX)).toBe(false);
    expect(await scheme.verify(new Uint8Array([...publicKey, 0]), MESSAGE, signature, CTX)).toBe(false);
    expect(await compositeForKnownAnswers(halves).verify(publicKey, MESSAGE, signature, new Uint8Array(256))).toBe(false);
  });
});

describe.runIf(NATIVE_ED25519)('signatures from the runtime\'s own Ed25519 signer', () => {
  // A wrong torsion or small-order check refuses a large share of honest points, so a few dozen find it.
  it('all pass the strict rule (40 random keys and messages)', async () => {
    for (let i = 0; i < 40; i += 1) {
      const secret = crypto.getRandomValues(new Uint8Array(32));
      const message = crypto.getRandomValues(new Uint8Array((i * 7) % 97));
      const signature = await nativeEd25519.sign(secret, message, new Uint8Array(0));
      expect(await verifyEd25519Strict(await nativeEd25519.publicKey(secret), message, signature)).toBe(true);
    }
  });
});

describe('the loaded implementation', () => {
  it('makes, signs and verifies with the sizes RFC 10073 gives', async () => {
    const { publicKey, secretKey } = await generateCompositeKeyPair();
    expect(publicKey.length).toBe(COMPOSITE_PUBLIC_KEY_BYTES);
    expect(secretKey.length).toBe(64);
    const signature = await signComposite(secretKey, MESSAGE, SIGNATURE_CONTEXTS.pluginBundle);
    expect(signature.length).toBe(COMPOSITE_SIGNATURE_BYTES);
    expect(await verifyComposite(publicKey, MESSAGE, signature, SIGNATURE_CONTEXTS.pluginBundle)).toBe(true);
    expect(await verifyComposite(publicKey, MESSAGE, flipped(signature, 10), SIGNATURE_CONTEXTS.pluginBundle)).toBe(false);
  });

  it('names its use: a signature for one context fails under every other, and no context is refused', async () => {
    const { publicKey, secretKey } = await generateCompositeKeyPair();
    const signature = await signComposite(secretKey, MESSAGE, SIGNATURE_CONTEXTS.licence);
    for (const context of Object.values(SIGNATURE_CONTEXTS)) {
      expect(await verifyComposite(publicKey, MESSAGE, signature, context)).toBe(context === SIGNATURE_CONTEXTS.licence);
    }
    for (const context of ['', 'bulwark-licence-v2', 'licence'] as unknown as SignatureContext[]) {
      await expect(signComposite(secretKey, MESSAGE, context)).rejects.toBeInstanceOf(TypeError);
      expect(await verifyComposite(publicKey, MESSAGE, signature, context)).toBe(false);
    }
    // The RFC 10073 layer below with an empty ctx: a valid signature, which no Bulwark caller can ask for.
    const halves = await import('../signature').then((m) => m.loadCompositeHalves());
    const empty = await compositeForKnownAnswers(halves).sign(secretKey, MESSAGE, new Uint8Array(0));
    expect(await compositeForKnownAnswers(halves).verify(publicKey, MESSAGE, empty, new Uint8Array(0))).toBe(true);
    // compositeWith takes the listed contexts only, as the public functions do.
    const scheme = compositeWith(halves);
    expect(await scheme.verify(publicKey, MESSAGE, empty, '' as SignatureContext)).toBe(false);
    expect(await scheme.verify(publicKey, MESSAGE, empty, new Uint8Array(0) as unknown as SignatureContext)).toBe(false);
    for (const context of ['', 'bulwark-licence-v2', new Uint8Array([7])] as unknown as SignatureContext[]) {
      await expect(scheme.sign(secretKey, MESSAGE, context)).rejects.toBeInstanceOf(TypeError);
    }
    expect(await verifyComposite(publicKey, MESSAGE, empty, '' as SignatureContext)).toBe(false);
    for (const context of Object.values(SIGNATURE_CONTEXTS)) expect(await verifyComposite(publicKey, MESSAGE, empty, context)).toBe(false);
  });

  it('signs hedged: two signatures of the same message differ', async () => {
    const { secretKey } = await generateCompositeKeyPair();
    const first = await signComposite(secretKey, MESSAGE, SIGNATURE_CONTEXTS.pluginBundle);
    const second = await signComposite(secretKey, MESSAGE, SIGNATURE_CONTEXTS.pluginBundle);
    expect(first.subarray(0, SPLIT_SIGNATURE)).not.toEqual(second.subarray(0, SPLIT_SIGNATURE));
  });
});

describe('a page without crypto.subtle (plain http on a LAN host, #636)', () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  it('still verifies a composite signature with noble, and still refuses a broken one', async () => {
    const real = globalThis.crypto;
    vi.stubGlobal('crypto', { getRandomValues: (array: Uint8Array) => real.getRandomValues(array) });
    expect(globalThis.crypto.subtle).toBeUndefined();
    const scheme = compositeWith({ mldsa: nobleMlDsa65, ed25519: nobleEd25519 });
    const publicKey = new Uint8Array(hex(vectors.publicKey));
    const message = new Uint8Array(hex(vectors.message));
    const signature = new Uint8Array(hex(vectors.signature));
    const context = vectors.context as SignatureContext;
    expect(await scheme.verify(publicKey, message, signature, context)).toBe(true);
    expect(await scheme.verify(publicKey, message, flipped(signature, SPLIT_SIGNATURE + 1), context)).toBe(false);
  });
});
