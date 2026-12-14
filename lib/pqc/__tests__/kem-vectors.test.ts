/**
 * Known answers for the key agreement: X-Wing from its draft, and ML-KEM-768
 * (its post-quantum half) from NIST's ACVP vectors, against every X-Wing
 * implementation this runtime has. Sources are in each fixture's `source`.
 */

import { describe, expect, it } from 'vitest';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import xwingVectors from './fixtures/xwing.draft-11.json';
import mlkemVectors from './fixtures/ml-kem-768.acvp.json';
import { hex, KEMS, nativeRequirement, REQUIRE_NATIVE, toHex } from './implementations';

nativeRequirement();

describe.each(KEMS.map((kem) => [kem.implementation, kem] as const))('X-Wing draft-11 vectors, %s', (_name, kem) => {
  it.each(xwingVectors.vectors.map((vector, index) => [index, vector] as const))('vector %i: the seed gives the public key and opens the ciphertext', async (_index, vector) => {
    const pair = await kem.fromSeed(hex(vector.seed));
    expect(toHex(pair.publicKey)).toBe(vector.pk);
    expect(toHex(await kem.decapsulate(pair.privateKey, hex(vector.ct)))).toBe(vector.ss);
    expect(toHex(await kem.decapsulate(hex(vector.sk), hex(vector.ct)))).toBe(vector.ss);
  });
});

describe('X-Wing draft-11 vectors, noble with the draft\'s encapsulation randomness', () => {
  it.each(xwingVectors.vectors.map((vector, index) => [index, vector] as const))('vector %i', (_index, vector) => {
    const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(hex(vector.pk), hex(vector.eseed));
    expect(toHex(cipherText)).toBe(vector.ct);
    expect(toHex(sharedSecret)).toBe(vector.ss);
  });
});

describe('ML-KEM-768 ACVP vectors (FIPS 203), noble', () => {
  it.each(mlkemVectors.keyGen.map((vector) => [vector.tcId, vector] as const))('keyGen %i', (_id, vector) => {
    const keys = ml_kem768.keygen(hex(vector.d + vector.z));
    expect(toHex(keys.publicKey)).toBe(vector.ek.toLowerCase());
    expect(toHex(keys.secretKey)).toBe(vector.dk.toLowerCase());
  });

  it.each(mlkemVectors.encapsulation.map((vector) => [vector.tcId, vector] as const))('encapsulation and decapsulation %i', (_id, vector) => {
    const sent = ml_kem768.encapsulate(hex(vector.ek), hex(vector.m));
    expect(toHex(sent.cipherText)).toBe(vector.c.toLowerCase());
    expect(toHex(sent.sharedSecret)).toBe(vector.k.toLowerCase());
    expect(toHex(ml_kem768.decapsulate(hex(vector.c), hex(vector.dk)))).toBe(vector.k.toLowerCase());
  });
});

interface KemSubtle {
  importKey(format: string, data: BufferSource, algorithm: AlgorithmIdentifier, extractable: boolean, usages: string[]): Promise<CryptoKey>;
  exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: string[]): Promise<CryptoKey>;
}

const kemSubtle = crypto.subtle as unknown as KemSubtle;
const nativeMlKem = await kemSubtle.importKey('raw-seed', new Uint8Array(64), { name: 'ML-KEM-768' }, false, ['decapsulateBits']).then(() => true, () => false);

// WebCrypto imports ML-KEM keys by seed only, and ACVP's decapsulation groups give expanded keys:
// native ML-KEM-768 decapsulation is checked through the X-Wing vectors above.
describe.runIf(nativeMlKem || REQUIRE_NATIVE)('ML-KEM-768 ACVP vectors (FIPS 203), WebCrypto', () => {
  it.each(mlkemVectors.keyGen.map((vector) => [vector.tcId, vector] as const))('keyGen %i', async (_id, vector) => {
    const key = await kemSubtle.importKey('raw-seed', hex(vector.d + vector.z) as Uint8Array<ArrayBuffer>, { name: 'ML-KEM-768' }, false, ['decapsulateBits']);
    const publicKey = await kemSubtle.getPublicKey(key, ['encapsulateBits']);
    expect(toHex(new Uint8Array(await kemSubtle.exportKey('raw-public', publicKey)))).toBe(vector.ek.toLowerCase());
  });
});
