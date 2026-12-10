// Writes bulwark-seal.vectors.json and mldsa65-ed25519.bulwark.json next to this file:
// known answers for lib/pqc's own formats, with fixed randomness and every intermediate value,
// for other implementations (Rust, Kotlin, Node) to check against byte for byte.
//
//   node lib/pqc/__tests__/fixtures/make-bulwark-vectors.mjs
//
// Built from noble's X-Wing (checked against draft-connolly-cfrg-xwing-kem-11), noble's ML-DSA-65
// and Ed25519, and WebCrypto's SHA-256, SHA-512, HKDF and AES-GCM, following the construction
// lib/pqc/seal.ts and lib/pqc/signature.ts document, not calling them: the tests then hold
// lib/pqc to these files. Rerunning gives the same seal vectors; the composite signature is
// hedged, so its bytes change on every run (the file keeps the run it was made with).

import { Buffer } from 'node:buffer';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { stdout } from 'node:process';
import { fileURLToPath } from 'node:url';
import { TextEncoder } from 'node:util';
import { ml_kem768_x25519 } from '@noble/post-quantum/hybrid.js';
import { ml_dsa65 } from '@noble/post-quantum/ml-dsa.js';
import { ed25519 } from '@noble/curves/ed25519.js';
import { sha512 } from '@noble/hashes/sha2.js';

const here = dirname(fileURLToPath(import.meta.url));
const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const hex = (bytes) => Buffer.from(bytes).toString('hex');
const b64 = (bytes) => Buffer.from(bytes).toString('base64');
/** Deterministic filler: byte i of the output is (start + i) mod 256. */
const counting = (length, start) => Uint8Array.from({ length }, (_, i) => (start + i) & 0xff);
const concat = (...parts) => Uint8Array.from(parts.flatMap((part) => [...part]));

async function sealVector(name, seed, eseed, iv, purpose, plaintext) {
  const { publicKey } = ml_kem768_x25519.keygen(seed);
  const { cipherText, sharedSecret } = ml_kem768_x25519.encapsulate(publicKey, eseed);
  const publicKeyHash = new Uint8Array(await subtle.digest('SHA-256', publicKey));
  const info = concat(enc.encode(purpose), [0], enc.encode('xwing'), [0], publicKeyHash);
  const hkdf = await subtle.importKey('raw', sharedSecret, 'HKDF', false, ['deriveBits']);
  const aesKey = new Uint8Array(await subtle.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, hkdf, 256));
  const aad = concat([2, 5], enc.encode('xwing'), cipherText);
  const key = await subtle.importKey('raw', aesKey, 'AES-GCM', false, ['encrypt']);
  const data = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad }, key, plaintext));
  return {
    name,
    purpose,
    seed: hex(seed),
    publicKey: hex(publicKey),
    eseed: hex(eseed),
    iv: hex(iv),
    plaintext: hex(plaintext),
    cipherText: hex(cipherText),
    sharedSecret: hex(sharedSecret),
    publicKeyHash: hex(publicKeyHash),
    info: hex(info),
    aesKey: hex(aesKey),
    aad: hex(aad),
    data: hex(data),
    box: { v: 2, alg: 'xwing', ct: b64(cipherText), iv: b64(iv), data: b64(data) },
  };
}

const seal = {
  source: 'Bulwark lib/pqc/seal.ts format, made by make-bulwark-vectors.mjs with fixed randomness',
  format: {
    kem: 'X-Wing, draft-connolly-cfrg-xwing-kem-11 (= WebCrypto MLKEM768-X25519); seed 32, public key 1216, ciphertext 1120, shared secret 32 bytes. eseed is EncapsulateDerand randomness: ML-KEM half first 32 bytes, X25519 ephemeral secret last 32',
    info: 'UTF-8(purpose) || 0x00 || UTF-8("xwing") || 0x00 || SHA-256(publicKey)',
    aesKey: 'HKDF-SHA-256(ikm = sharedSecret, salt = empty, info), 32 bytes',
    aad: '0x02 || 0x05 || UTF-8("xwing") || cipherText',
    data: 'AES-256-GCM(aesKey, iv 12 bytes, aad, plaintext): ciphertext || 16-byte tag',
    box: 'JSON { "v": 2, "alg": "xwing", "ct": base64(cipherText), "iv": base64(iv), "data": base64(data) }, standard base64 with padding',
  },
  vectors: [
    await sealVector('app lock, JSON draft', counting(32, 0x00), counting(64, 0x40), counting(12, 0x80), 'bulwark-app-lock-seal-v2', enc.encode('{"subject":"Quarterly plan","body":"Draft"}')),
    await sealVector('pop-out, credentials', counting(32, 0x20), counting(64, 0xa0), counting(12, 0xf0), 'bulwark-popout-seal-v2', enc.encode('{"activeAccountId":"a","sessions":[{"accountId":"a","authHeader":"Bearer x"}]}')),
    await sealVector('empty plaintext', new Uint8Array(32).fill(0xff), new Uint8Array(64).fill(0x01), new Uint8Array(12), 'bulwark-app-lock-seal-v2', new Uint8Array(0)),
  ],
};
writeFileSync(join(here, 'bulwark-seal.vectors.json'), JSON.stringify(seal, null, 1) + '\n');

// Composite: a key from fixed seeds, M' spelled out, one hedged signature without and one with context.
const prefix = enc.encode('CompositeAlgorithmSignatures2025');
const label = enc.encode('COMPSIG-MLDSA65-Ed25519-SHA512');
const secretKey = concat(counting(32, 0x10), counting(32, 0x30));
const publicKey = concat(ml_dsa65.keygen(secretKey.subarray(0, 32)).publicKey, ed25519.getPublicKey(secretKey.subarray(32)));
const message = enc.encode('Bulwark composite signature test message');
const context = enc.encode('bulwark-test-context');
const representative = (ctx) => concat(prefix, label, [ctx.length], ctx, sha512(message));
const sign = (ctx) => {
  const m = representative(ctx);
  const { secretKey: expanded } = ml_dsa65.keygen(secretKey.subarray(0, 32));
  return concat(ml_dsa65.sign(m, expanded, { context: label }), ed25519.sign(m, secretKey.subarray(32)));
};
const composite = {
  source: 'Bulwark lib/pqc/signature.ts (RFC 10073 id-MLDSA65-Ed25519-SHA512), made by make-bulwark-vectors.mjs; signatures are hedged, so verify them, don\'t expect to reproduce them',
  format: {
    secretKey: 'ML-DSA-65 seed (32) || Ed25519 private key (32)',
    publicKey: 'ML-DSA-65 public key (1952) || Ed25519 public key (32)',
    representative: 'UTF-8("CompositeAlgorithmSignatures2025") || UTF-8("COMPSIG-MLDSA65-Ed25519-SHA512") || len(ctx) as one byte || ctx || SHA-512(message)',
    signature: 'ML-DSA-65.Sign(representative, context = UTF-8("COMPSIG-MLDSA65-Ed25519-SHA512")) (3309) || Ed25519.Sign(representative) (64); valid only when both verify',
  },
  secretKey: hex(secretKey),
  publicKey: hex(publicKey),
  message: hex(message),
  context: hex(context),
  representative: hex(representative(new Uint8Array(0))),
  representativeWithContext: hex(representative(context)),
  signature: hex(sign(new Uint8Array(0))),
  signatureWithContext: hex(sign(context)),
};
writeFileSync(join(here, 'mldsa65-ed25519.bulwark.json'), JSON.stringify(composite, null, 1) + '\n');
stdout.write('written\n');
