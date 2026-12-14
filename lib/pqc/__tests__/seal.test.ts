/**
 * Sealing: what one implementation seals the other opens, and nothing opens
 * after a change to either KEM half, the header, the purpose or the key.
 */

import { describe, expect, it } from 'vitest';
import { x25519 } from '@noble/curves/ed25519.js';
import { sha3_256, shake256 } from '@noble/hashes/sha3.js';
import { ml_kem768 } from '@noble/post-quantum/ml-kem.js';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { createRecipient, generateSealingKey, openJson, recipientFromSeed, SealOpenError, sealerFor, sealJson, type SealedBox } from '../seal';
import { XWING_CIPHERTEXT_BYTES } from '../xwing';
import { KEMS, nativeRequirement } from './implementations';

nativeRequirement();

const TEXT = '{"authHeader":"Bearer secret"}';
const PLAIN = new TextEncoder().encode(TEXT);

// jsdom's TextEncoder hands out another realm's Uint8Array, so bytes are compared as text.
const text = (bytes: Uint8Array) => new TextDecoder().decode(bytes);
const PURPOSE = 'bulwark-popout-seal-v2' as const;

function b64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

function unb64(text: string): Uint8Array {
  return Uint8Array.from(atob(text), (char) => char.charCodeAt(0));
}

function withByteFlipped(box: SealedBox, field: 'ct' | 'iv' | 'data', index: number): SealedBox {
  const bytes = unb64(box[field]);
  bytes[index] ^= 0x01;
  return { ...box, [field]: b64(bytes) };
}

describe('across implementations', () => {
  for (const sealing of KEMS) {
    for (const opening of KEMS) {
      it(`${sealing.implementation} seals, ${opening.implementation} opens, with a stored seed`, async () => {
        const { publicKey, seed } = await sealerFor(opening).generateSealingKey();
        const box = await sealerFor(sealing).seal(publicKey, PURPOSE, PLAIN);
        expect(box.v).toBe(2);
        expect(box.alg).toBe('xwing');
        expect(unb64(box.ct).length).toBe(XWING_CIPHERTEXT_BYTES);
        const recipient = await sealerFor(opening).recipientFromSeed(seed);
        expect(Array.from(recipient.publicKey)).toEqual(Array.from(publicKey));
        expect(text(await recipient.open(box, PURPOSE))).toBe(TEXT);
      });

      it(`${sealing.implementation} seals, ${opening.implementation} opens, with a throwaway key`, async () => {
        const recipient = await sealerFor(opening).createRecipient();
        const box = await sealerFor(sealing).seal(recipient.publicKey, PURPOSE, PLAIN);
        expect(text(await recipient.open(box, PURPOSE))).toBe(TEXT);
      });
    }
  }
});

describe.each(KEMS.map((kem) => [kem.implementation, kem] as const))('refused, %s', (_name, kem) => {
  const sealer = sealerFor(kem);
  const setup = (async () => {
    const { publicKey, seed } = await sealer.generateSealingKey();
    const recipient = await sealer.recipientFromSeed(seed);
    return { publicKey, recipient, box: await sealer.seal(publicKey, PURPOSE, PLAIN) };
  })();

  it('a good box opens (so the refusals below are about the change)', async () => {
    const { recipient, box } = await setup;
    expect(text(await recipient.open(box, PURPOSE))).toBe(TEXT);
  });

  it('a byte flipped in the ML-KEM half of the ciphertext', async () => {
    const { recipient, box } = await setup;
    for (const index of [0, 500, 1087]) await expect(recipient.open(withByteFlipped(box, 'ct', index), PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });

  it('a byte flipped in the X25519 half of the ciphertext', async () => {
    const { recipient, box } = await setup;
    for (const index of [1088, 1100, 1119]) await expect(recipient.open(withByteFlipped(box, 'ct', index), PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });

  it('a byte flipped in the nonce or the AES-GCM ciphertext', async () => {
    const { recipient, box } = await setup;
    await expect(recipient.open(withByteFlipped(box, 'iv', 0), PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    await expect(recipient.open(withByteFlipped(box, 'data', 0), PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });

  it('the post-quantum half stripped, the X25519 half alone', async () => {
    const { recipient, box } = await setup;
    const x25519Only = { ...box, ct: b64(unb64(box.ct).subarray(1088)) };
    await expect(recipient.open(x25519Only, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    const zeroedMlKem = new Uint8Array(unb64(box.ct));
    zeroedMlKem.fill(0, 0, 1088);
    await expect(recipient.open({ ...box, ct: b64(zeroedMlKem) }, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });

  it('a changed version or algorithm is refused before anything is decrypted (bulwark-vectors checks that the tag covers them)', async () => {
    const { recipient, box } = await setup;
    await expect(recipient.open({ ...box, alg: 'p256-aesgcm' } as unknown as SealedBox, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    await expect(recipient.open({ ...box, v: 1 } as unknown as SealedBox, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    await expect(recipient.open({ ...box, v: 3 } as unknown as SealedBox, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });

  it('another box\'s KEM ciphertext under this box\'s data', async () => {
    const { publicKey, recipient, box } = await setup;
    const other = await sealer.seal(publicKey, PURPOSE, PLAIN);
    await expect(recipient.open({ ...box, ct: other.ct }, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });

  it('the recipient key swapped: sealed to another key', async () => {
    const { recipient } = await setup;
    const stranger = await sealer.createRecipient();
    const box = await sealer.seal(stranger.publicKey, PURPOSE, PLAIN);
    await expect(recipient.open(box, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    expect(text(await stranger.open(box, PURPOSE))).toBe(TEXT);
  });

  it('opened for another purpose', async () => {
    const { recipient, box } = await setup;
    await expect(recipient.open(box, 'bulwark-app-lock-seal-v2')).rejects.toBeInstanceOf(SealOpenError);
  });

  it('wrong lengths and junk, without anything but SealOpenError', async () => {
    const { recipient, box } = await setup;
    await expect(recipient.open({ ...box, ct: b64(new Uint8Array([...unb64(box.ct), 0])) }, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    await expect(recipient.open({ ...box, iv: b64(new Uint8Array(16)) }, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    await expect(recipient.open({ ...box, data: '***' }, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
    await expect(recipient.open(null as unknown as SealedBox, PURPOSE)).rejects.toBeInstanceOf(SealOpenError);
  });
});

/**
 * The construction as lib/pqc/seal.ts documents it, rebuilt from noble's primitives: the
 * AES-GCM key a given 32-byte secret gives for this box, and whether it opens the box.
 */
async function opensWith(secret: Uint8Array, box: SealedBox, publicKey: Uint8Array, purpose: string): Promise<boolean> {
  const enc = new TextEncoder();
  const keyHash = new Uint8Array(await crypto.subtle.digest('SHA-256', new Uint8Array(publicKey)));
  const info = new Uint8Array([...enc.encode(purpose), 0, ...enc.encode('xwing'), 0, ...keyHash]);
  const base = await crypto.subtle.importKey('raw', new Uint8Array(secret), 'HKDF', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, base, { name: 'AES-GCM', length: 256 }, false, ['decrypt']);
  const header = new Uint8Array([2, 5, ...enc.encode('xwing'), ...unb64(box.ct)]);
  try {
    await crypto.subtle.decrypt({ name: 'AES-GCM', iv: new Uint8Array(unb64(box.iv)), additionalData: header }, key, new Uint8Array(unb64(box.data)));
    return true;
  } catch {
    return false;
  }
}

describe.each(KEMS.map((kem) => [kem.implementation, kem] as const))('either half broken on its own, %s', (_name, kem) => {
  it('the X-Wing secret opens the box as documented; the ML-KEM or the X25519 secret alone does not', async () => {
    const { publicKey, seed } = await sealerFor(kem).generateSealingKey();
    const box = await sealerFor(kem).seal(publicKey, PURPOSE, PLAIN);
    const ct = unb64(box.ct);
    // X-Wing's key schedule (draft-11 §5.2): SHAKE256(seed, 96) = ML-KEM d || z || X25519 secret.
    const expanded = shake256(seed, { dkLen: 96 });
    const mlkemSecret = ml_kem768.decapsulate(ct.subarray(0, 1088), ml_kem768.keygen(expanded.subarray(0, 64)).secretKey);
    const x25519Secret = x25519.getSharedSecret(expanded.subarray(64), ct.subarray(1088));
    const zeros = new Uint8Array(32);
    const label = new Uint8Array([0x5c, 0x2e, 0x2f, 0x2f, 0x5e, 0x5c]);
    const combine = (m: Uint8Array, x: Uint8Array) => sha3_256(new Uint8Array([...m, ...x, ...ct.subarray(1088), ...publicKey.subarray(1184), ...label]));

    // Someone who breaks X25519 learns its secret; someone who breaks ML-KEM learns that one.
    for (const alone of [x25519Secret, mlkemSecret, combine(zeros, x25519Secret), combine(mlkemSecret, zeros)]) {
      expect(await opensWith(alone, box, publicKey, PURPOSE)).toBe(false);
    }
    expect(await opensWith(ml_kem768_x25519.decapsulate(ct, seed), box, publicKey, PURPOSE)).toBe(true);
    expect(await opensWith(combine(mlkemSecret, x25519Secret), box, publicKey, PURPOSE)).toBe(true);
  });
});

describe('the loaded implementation', () => {
  it('seals and opens JSON', async () => {
    const { publicKey, seed } = await generateSealingKey();
    const box = await sealJson(publicKey, 'bulwark-app-lock-seal-v2', { draft: 'hello' });
    expect(await openJson(await recipientFromSeed(seed), box, 'bulwark-app-lock-seal-v2')).toEqual({ draft: 'hello' });
    const throwaway = await createRecipient();
    expect(await openJson(throwaway, await sealJson(throwaway.publicKey, PURPOSE, [1, 2]), PURPOSE)).toEqual([1, 2]);
  });
});
