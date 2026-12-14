/**
 * lib/pqc against its own published vectors (fixtures/bulwark-seal.vectors.json,
 * fixtures/mldsa65-ed25519.bulwark.json, made by fixtures/make-bulwark-vectors.mjs
 * from the documented construction). Other Bulwark repos check their ports
 * against the same files, so a change here that still passes the round-trip
 * tests but changes the bytes or the rules fails here.
 */

import { describe, expect, it } from 'vitest';
import sealVectors from './fixtures/bulwark-seal.vectors.json';
import compositeVectors from './fixtures/mldsa65-ed25519.bulwark.json';
import { SealOpenError, sealerFor, type SealedBox, type SealPurpose } from '../seal';
import { SIGNATURE_CONTEXTS, type SignatureContext } from '../ids';
import { compositeWith, isAcceptableCompositePublicKey, verifyComposite, verifyEd25519Strict } from '../signature';
import { HALVES, hex, KEMS, nativeRequirement, toHex } from './implementations';

nativeRequirement();

const utf8 = (text: string) => new TextEncoder().encode(text);

describe('the documented seal construction', () => {
  it.each(sealVectors.vectors.map((vector) => [vector.name, vector] as const))('%s: info, key and AAD as written down', async (_name, vector) => {
    const keyHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(hex(vector.publicKey))));
    expect(toHex(keyHash)).toBe(vector.publicKeyHash);
    expect(toHex(new Uint8Array([...utf8(vector.purpose), 0, ...utf8('xwing'), 0, ...keyHash]))).toBe(vector.info);
    expect(toHex(new Uint8Array([2, 5, ...utf8('xwing'), ...hex(vector.cipherText)]))).toBe(vector.aad);
    const base = await crypto.subtle.importKey('raw', new Uint8Array(hex(vector.sharedSecret)), 'HKDF', false, ['deriveBits']);
    const key = new Uint8Array(await crypto.subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info: new Uint8Array(hex(vector.info)) }, base, 256));
    expect(toHex(key)).toBe(vector.aesKey);
  });

  it('names the purposes this build uses', () => {
    expect(sealVectors.format.purposes).toEqual(['bulwark-app-lock-seal-v2', 'bulwark-popout-seal-v2']);
  });
});

describe.each(KEMS.map((kem) => [kem.implementation, kem] as const))('Bulwark seal vectors, %s', (_name, kem) => {
  it.each(sealVectors.vectors.map((vector) => [vector.name, vector] as const))('%s: the seed gives the public key and opens the box', async (_vectorName, vector) => {
    const recipient = await sealerFor(kem).recipientFromSeed(hex(vector.seed));
    expect(toHex(recipient.publicKey)).toBe(vector.publicKey);
    expect(toHex(await recipient.open(vector.box as SealedBox, vector.purpose as SealPurpose))).toBe(vector.plaintext);
  });

  it.each(sealVectors.mustFail.map((entry) => [entry.name, entry] as const))('must fail: %s', async (_vectorName, entry) => {
    const recipient = await sealerFor(kem).recipientFromSeed(hex(entry.seed));
    const error = await recipient.open(entry.box as unknown as SealedBox, entry.purpose as SealPurpose).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(SealOpenError);
    expect((error as SealOpenError).unknownFormat).toBe(false);
  });

  it.each(sealVectors.mustOpen.map((entry) => [entry.name, entry] as const))('must open: %s', async (_vectorName, entry) => {
    const recipient = await sealerFor(kem).recipientFromSeed(hex(entry.seed));
    expect(toHex(await recipient.open(entry.box as unknown as SealedBox, entry.purpose as SealPurpose))).toBe(entry.plaintext);
  });

  it.each(sealVectors.leaveAlone.map((entry) => [entry.name, entry] as const))('left alone, not failed: %s', async (_vectorName, entry) => {
    const recipient = await sealerFor(kem).recipientFromSeed(hex(entry.seed));
    const error = await recipient.open(entry.box as unknown as SealedBox, entry.purpose as SealPurpose).then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(SealOpenError);
    expect((error as SealOpenError).unknownFormat).toBe(true);
  });
});

describe('the Bulwark signature contexts', () => {
  it('are the ones the vector file lists, in the same order', () => {
    expect(Object.values(SIGNATURE_CONTEXTS)).toEqual(compositeVectors.contexts);
  });
});

describe.each(HALVES.map(({ name, halves }) => [name, halves] as const))('Bulwark composite vector, %s', (_name, halves) => {
  const scheme = compositeWith(halves);
  const v = compositeVectors;

  it('derives the public key and verifies the signature under its context', async () => {
    expect(toHex(await scheme.publicKey(hex(v.secretKey)))).toBe(v.publicKey);
    expect(await scheme.verify(hex(v.publicKey), hex(v.message), hex(v.signature), v.context as SignatureContext)).toBe(true);
  });

  it('signs over the representative the file spells out', async () => {
    // The Ed25519 half is deterministic: lib/pqc's must equal the file's, which signs v.representative.
    const signature = await scheme.sign(hex(v.secretKey), hex(v.message), v.context as SignatureContext);
    expect(toHex(signature.subarray(3309))).toBe(v.signature.slice(3309 * 2));
  });

  it.each(v.ed25519.map((entry) => [entry.name, entry] as const))('Ed25519 half: %s', async (_caseName, entry) => {
    expect(await halves.ed25519.verify(hex(entry.publicKey), hex(entry.message), hex(entry.signature), new Uint8Array(0))).toBe(entry.valid);
  });

  it.each(v.mustFail.filter((entry) => entry.context !== '' && !entry.context.endsWith('-v2')).map((entry) => [entry.name, entry] as const))('composite must fail: %s', async (_caseName, entry) => {
    expect(await scheme.verify(hex(entry.publicKey), hex(entry.message), hex(entry.signature), entry.context as SignatureContext)).toBe(false);
  });
});

describe('the Bulwark composite vector through the public API', () => {
  const v = compositeVectors;

  it('verifies under its context', async () => {
    expect(await verifyComposite(hex(v.publicKey), hex(v.message), hex(v.signature), v.context as SignatureContext)).toBe(true);
    expect(await isAcceptableCompositePublicKey(hex(v.publicKey))).toBe(true);
  });

  it.each(v.mustFail.map((entry) => [entry.name, entry] as const))('must fail: %s', async (_caseName, entry) => {
    expect(await verifyComposite(hex(entry.publicKey), hex(entry.message), hex(entry.signature), entry.context as SignatureContext)).toBe(false);
  });

  it('refuses to load a composite key whose Ed25519 half is of small order or not canonical', async () => {
    for (const entry of v.ed25519.filter((e) => !e.valid && (e.name.includes('identity public key') || e.name.includes('torsion')))) {
      const key = new Uint8Array([...hex(v.publicKey).subarray(0, 1952), ...hex(entry.publicKey)]);
      expect(await isAcceptableCompositePublicKey(key)).toBe(false);
    }
  });

  it.each(v.ed25519.map((entry) => [entry.name, entry] as const))('strict Ed25519: %s', async (_caseName, entry) => {
    expect(await verifyEd25519Strict(hex(entry.publicKey), hex(entry.message), hex(entry.signature))).toBe(entry.valid);
  });

  it('every ed25519-speccheck case is in the file and refused, and RFC 8032 tests 1 to 3 pass', () => {
    expect(v.ed25519.filter((e) => e.name.startsWith('ed25519-speccheck case')).map((e) => e.valid)).toEqual(new Array(12).fill(false));
    expect(v.ed25519.filter((e) => e.name.startsWith('RFC 8032')).map((e) => e.valid)).toEqual([true, true, true]);
  });
});
