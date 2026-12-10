/**
 * lib/pqc against its own published vectors (fixtures/bulwark-seal.vectors.json,
 * fixtures/mldsa65-ed25519.bulwark.json, made by fixtures/make-bulwark-vectors.mjs
 * from the documented construction). Other Bulwark repos check their ports
 * against the same files, so a change here that still passes the round-trip
 * tests but changes the bytes fails here.
 */

import { describe, expect, it } from 'vitest';
import sealVectors from './fixtures/bulwark-seal.vectors.json';
import compositeVectors from './fixtures/mldsa65-ed25519.bulwark.json';
import { sealerFor, type SealPurpose } from '../seal';
import { compositeWith } from '../signature';
import { HALVES, hex, KEMS, nativeRequirement, toHex } from './implementations';

nativeRequirement();

const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);

describe('the documented seal construction', () => {
  it.each(sealVectors.vectors.map((vector) => [vector.name, vector] as const))('%s: info and AAD as written down', async (_name, vector) => {
    const enc = new TextEncoder();
    const keyHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(hex(vector.publicKey))));
    expect(toHex(keyHash)).toBe(vector.publicKeyHash);
    expect(toHex(new Uint8Array([...enc.encode(vector.purpose), 0, ...enc.encode('xwing'), 0, ...keyHash]))).toBe(vector.info);
    expect(toHex(new Uint8Array([2, 5, ...enc.encode('xwing'), ...hex(vector.cipherText)]))).toBe(vector.aad);
    const base = await crypto.subtle.importKey('raw', new Uint8Array(hex(vector.sharedSecret)), 'HKDF', false, ['deriveBits']);
    const key = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new Uint8Array(hex(vector.info)) }, base, 256));
    expect(toHex(key)).toBe(vector.aesKey);
  });
});

describe.each(KEMS.map((kem) => [kem.implementation, kem] as const))('Bulwark seal vectors, %s', (_name, kem) => {
  it.each(sealVectors.vectors.map((vector) => [vector.name, vector] as const))('%s: the seed gives the public key and opens the box', async (_vectorName, vector) => {
    const recipient = await sealerFor(kem).recipientFromSeed(hex(vector.seed));
    expect(toHex(recipient.publicKey)).toBe(vector.publicKey);
    const box = { ...vector.box, v: 2 as const, alg: 'xwing' as const };
    expect(toHex(await recipient.open(box, vector.purpose as SealPurpose))).toBe(vector.plaintext);
    const other: SealPurpose = vector.purpose === 'bulwark-popout-seal-v2' ? 'bulwark-app-lock-seal-v2' : 'bulwark-popout-seal-v2';
    await expect(recipient.open(box, other)).rejects.toBeDefined();
    expect(text(hex(vector.plaintext))).toBe(text(await recipient.open(box, vector.purpose as SealPurpose)));
  });
});

describe.each(HALVES.map(({ name, halves }) => [name, halves] as const))('Bulwark composite vector, %s', (_name, halves) => {
  const scheme = compositeWith(halves);
  const v = compositeVectors;

  it('derives the public key and verifies both signatures', async () => {
    expect(toHex(await scheme.publicKey(hex(v.secretKey)))).toBe(v.publicKey);
    expect(await scheme.verify(hex(v.publicKey), hex(v.message), hex(v.signature))).toBe(true);
    expect(await scheme.verify(hex(v.publicKey), hex(v.message), hex(v.signatureWithContext), hex(v.context))).toBe(true);
    expect(await scheme.verify(hex(v.publicKey), hex(v.message), hex(v.signature), hex(v.context))).toBe(false);
  });

  it('signs over the representative the file spells out', async () => {
    // The Ed25519 half is deterministic: lib/pqc's must equal the file's, which signs v.representative.
    const signature = await scheme.sign(hex(v.secretKey), hex(v.message));
    expect(toHex(signature.subarray(3309))).toBe(v.signature.slice(3309 * 2));
    const withContext = await scheme.sign(hex(v.secretKey), hex(v.message), hex(v.context));
    expect(toHex(withContext.subarray(3309))).toBe(v.signatureWithContext.slice(3309 * 2));
  });
});
