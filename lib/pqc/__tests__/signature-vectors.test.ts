/**
 * Known answers for the signatures: ML-DSA-65 from NIST's ACVP vectors and
 * the MLDSA65-Ed25519-SHA512 composite from RFC 10073 Appendix E, against every
 * mix of native and noble halves this runtime has. Sources are in each
 * fixture's `source`.
 */

import { describe, expect, it } from 'vitest';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import mldsaVectors from './fixtures/ml-dsa-65.acvp.json';
import compositeVectors from './fixtures/mldsa65-ed25519.rfc10073.json';
import { compositeForKnownAnswers, nativeMlDsa65, nobleMlDsa65 } from '../signature';
import { b64, hex, HALVES, NATIVE_MLDSA, nativeRequirement, toHex } from './implementations';

nativeRequirement();

const MLDSA_HALVES = [nobleMlDsa65, ...(NATIVE_MLDSA ? [nativeMlDsa65] : [])];

describe('ML-DSA-65 ACVP vectors (FIPS 204), noble', () => {
  it.each(mldsaVectors.sigGenDeterministic.map((vector) => [vector.tcId, vector] as const))('deterministic sigGen %i, pure, with context', (_id, vector) => {
    const signature = ml_dsa65.sign(hex(vector.message), hex(vector.sk), { context: hex(vector.context), extraEntropy: false });
    expect(toHex(signature)).toBe(vector.signature.toLowerCase());
  });

  it.each(mldsaVectors.sigGenHedged.map((vector) => [vector.tcId, vector] as const))('hedged sigGen %i with the vector\'s randomness', (_id, vector) => {
    const signature = ml_dsa65.sign(hex(vector.message), hex(vector.sk), { context: hex(vector.context), extraEntropy: hex(vector.rnd) });
    expect(toHex(signature)).toBe(vector.signature.toLowerCase());
  });
});

describe.each(MLDSA_HALVES.map((half) => [half.implementation, half] as const))('ML-DSA-65 ACVP vectors (FIPS 204), %s', (_name, half) => {
  it.each(mldsaVectors.keyGen.map((vector) => [vector.tcId, vector] as const))('keyGen %i', async (_id, vector) => {
    expect(toHex(await half.publicKey(hex(vector.seed)))).toBe(vector.pk.toLowerCase());
  });

  it.each([...mldsaVectors.sigGenDeterministic, ...mldsaVectors.sigGenHedged].map((vector) => [vector.tcId, vector] as const))('verifies sigGen %i and refuses it under another context', async (_id, vector) => {
    const context = hex(vector.context);
    expect(await half.verify(hex(vector.pk), hex(vector.message), hex(vector.signature), context)).toBe(true);
    const otherContext = new Uint8Array([...context, 0]);
    expect(await half.verify(hex(vector.pk), hex(vector.message), hex(vector.signature), otherContext)).toBe(false);
  });
});

const message = b64(compositeVectors.m);
const context = b64(compositeVectors.ctx);
const mldsaOnly = compositeVectors.tests.find((test) => test.tcId === 'id-ML-DSA-65')!;
const composite = compositeVectors.tests.find((test) => test.tcId === 'id-MLDSA65-Ed25519-SHA512')!;

describe.each(MLDSA_HALVES.map((half) => [half.implementation, half] as const))('RFC 10073 id-ML-DSA-65, %s', (_name, half) => {
  it('derives the public key from the seed and verifies both signatures', async () => {
    expect(toHex(await half.publicKey(b64(mldsaOnly.sk)))).toBe(toHex(b64(mldsaOnly.pk)));
    expect(await half.verify(b64(mldsaOnly.pk), message, b64(mldsaOnly.s), new Uint8Array(0))).toBe(true);
    expect(await half.verify(b64(mldsaOnly.pk), message, b64(mldsaOnly.sWithContext), context)).toBe(true);
  });
});

describe.each(HALVES.map(({ name, halves }) => [name, halves] as const))('RFC 10073 id-MLDSA65-Ed25519-SHA512, %s', (_name, halves) => {
  const scheme = compositeForKnownAnswers(halves);

  it('derives the composite public key from the composite secret key', async () => {
    expect(toHex(await scheme.publicKey(b64(composite.sk)))).toBe(toHex(b64(composite.pk)));
  });

  it('verifies the RFC\'s signatures without and with context', async () => {
    expect(await scheme.verify(b64(composite.pk), message, b64(composite.s), new Uint8Array(0))).toBe(true);
    expect(await scheme.verify(b64(composite.pk), message, b64(composite.sWithContext), context)).toBe(true);
  });

  it('refuses the RFC\'s signatures under the other context', async () => {
    expect(await scheme.verify(b64(composite.pk), message, b64(composite.s), context)).toBe(false);
    expect(await scheme.verify(b64(composite.pk), message, b64(composite.sWithContext), new Uint8Array(0))).toBe(false);
  });

  it('signs with the RFC\'s key so that the RFC\'s public key verifies', async () => {
    const signature = await scheme.sign(b64(composite.sk), message, context);
    expect(signature.length).toBe(3373);
    expect(await scheme.verify(b64(composite.pk), message, signature, context)).toBe(true);
  });
});
