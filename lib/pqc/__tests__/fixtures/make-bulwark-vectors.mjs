// Writes bulwark-seal.vectors.json and mldsa65-ed25519.bulwark.json next to this file:
// known answers for lib/pqc's own formats, with fixed randomness and every intermediate value,
// plus values every reader must refuse, for other implementations (Rust, Kotlin, Node) to check
// against byte for byte.
//
//   node lib/pqc/__tests__/fixtures/make-bulwark-vectors.mjs
//
// Built from noble's X-Wing (checked against draft-connolly-cfrg-xwing-kem-11), noble's ML-DSA-65
// and Ed25519, and WebCrypto's SHA-256, SHA-512, HKDF and AES-GCM, following the construction
// lib/pqc/seal.ts and lib/pqc/signature.ts document, not calling them: the tests then hold
// lib/pqc to these files. Rerunning gives the same seal vectors; ML-DSA signs hedged, so the
// signatures change on every run (the files keep the run they were made with).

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
const fromB64 = (text) => new Uint8Array(Buffer.from(text, 'base64'));
/** Deterministic filler: byte i of the output is (start + i) mod 256. */
const counting = (length, start) => Uint8Array.from({ length }, (_, i) => (start + i) & 0xff);
const concat = (...parts) => Uint8Array.from(parts.flatMap((part) => [...part]));
const fromHex = (text) => Uint8Array.from(Buffer.from(text, 'hex'));

// ---- Seal ----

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

const vectors = [
  await sealVector('app lock, JSON draft', counting(32, 0x00), counting(64, 0x40), counting(12, 0x80), 'bulwark-app-lock-seal-v2', enc.encode('{"subject":"Quarterly plan","body":"Draft"}')),
  await sealVector('pop-out, credentials', counting(32, 0x20), counting(64, 0xa0), counting(12, 0xf0), 'bulwark-popout-seal-v2', enc.encode('{"activeAccountId":"a","sessions":[{"accountId":"a","authHeader":"Bearer x"}]}')),
  await sealVector('empty plaintext', new Uint8Array(32).fill(0xff), new Uint8Array(64).fill(0x01), new Uint8Array(12), 'bulwark-app-lock-seal-v2', new Uint8Array(0)),
];

const base = vectors[0];
const withCt = (bytes) => ({ ...base.box, ct: b64(bytes) });
const flip = (bytes, index) => {
  const copy = new Uint8Array(bytes);
  copy[index] ^= 1;
  return copy;
};
/** The same bytes with the unused low bits of the last character before the padding set. */
const strayBits = (text) => {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  const pad = text.endsWith('==') ? 2 : text.endsWith('=') ? 1 : 0;
  if (pad === 0) throw new Error('needs padding');
  const at = text.length - pad - 1;
  const value = alphabet.indexOf(text[at]) | (pad === 1 ? 0b11 : 0b1111);
  return text.slice(0, at) + alphabet[value] + text.slice(at + 1);
};
const ctBytes = fromHex(base.cipherText);
const lowOrder = new Uint8Array(ctBytes);
lowOrder.fill(0, 1088);
if (!base.box.data.endsWith('=')) throw new Error('vector 0 must have padded data');
if (Buffer.compare(Buffer.from(fromB64(strayBits(base.box.data))), Buffer.from(fromB64(base.box.data))) !== 0) throw new Error('stray bits changed the bytes');

const seal = {
  source: 'Bulwark lib/pqc/seal.ts format, made by make-bulwark-vectors.mjs with fixed randomness',
  format: {
    kem: 'X-Wing, draft-connolly-cfrg-xwing-kem-11 (= WebCrypto MLKEM768-X25519); seed 32, public key 1216, ciphertext 1120, shared secret 32 bytes. eseed is EncapsulateDerand randomness: ML-KEM half first 32 bytes, X25519 ephemeral secret last 32',
    info: 'UTF-8(purpose) || 0x00 || UTF-8("xwing") || 0x00 || SHA-256(publicKey)',
    aesKey: 'HKDF-SHA-256(ikm = sharedSecret, salt = empty, info), 32 bytes',
    aad: '0x02 || 0x05 || UTF-8("xwing") || cipherText',
    data: 'AES-256-GCM(aesKey, iv 12 bytes, aad, plaintext): ciphertext || 16-byte tag',
    box: 'JSON { "v": 2, "alg": "xwing", "ct": base64(cipherText), "iv": base64(iv), "data": base64(data) }',
    base64: 'Canonical standard base64 (RFC 4648 section 4): alphabet A-Z a-z 0-9 + /, padded with =, no whitespace or line breaks, and the unused low bits of the last character before the padding are zero. A reader refuses any other text, also where a lenient decoder would give the same bytes.',
    open: 'Refuse unless v == 2, alg == "xwing", ct decodes to 1120 bytes and iv to 12. A decapsulation that fails (a low-order X25519 half makes noble and WebCrypto throw) is a failed open, the same as a failed tag. Every failure is one error with nothing about the cause.',
    unknownFormat: 'A value whose v or alg the reader does not know is not a failed open: the reader leaves it where it is (a later version may read it). Only a value of a known version that fails under a key the reader holds counts as failed and may be deleted.',
    purposes: ['bulwark-app-lock-seal-v2', 'bulwark-popout-seal-v2'],
  },
  vectors,
  mustFail: [
    { name: 'X25519 half of the ciphertext all zero (low order)', box: withCt(lowOrder) },
    { name: 'a byte flipped in the ML-KEM half of the ciphertext', box: withCt(flip(ctBytes, 0)) },
    { name: 'a byte flipped in the X25519 half of the ciphertext', box: withCt(flip(ctBytes, 1100)) },
    { name: 'a byte flipped in the tag', box: { ...base.box, data: b64(flip(fromHex(base.data), fromHex(base.data).length - 1)) } },
    { name: 'data without its padding', box: { ...base.box, data: base.box.data.replace(/=+$/, '') } },
    { name: 'data with stray bits in its last character (same bytes to a lenient decoder)', box: { ...base.box, data: strayBits(base.box.data) } },
    { name: 'ct with a line break inside', box: { ...base.box, ct: `${base.box.ct.slice(0, 76)}\n${base.box.ct.slice(76)}` } },
    { name: 'ct in the URL-safe alphabet', box: { ...base.box, ct: base.box.ct.replace(/\+/g, '-').replace(/\//g, '_') } },
    { name: 'opened for the other purpose', box: base.box, purpose: 'bulwark-popout-seal-v2' },
  ].map((entry) => ({ seed: base.seed, purpose: entry.purpose ?? base.purpose, ...entry })),
  leaveAlone: [
    { name: 'a later version', box: { ...base.box, v: 3 } },
    { name: 'an unknown algorithm', box: { ...base.box, alg: 'xwing2' } },
  ].map((entry) => ({ seed: base.seed, purpose: base.purpose, ...entry })),
};
writeFileSync(join(here, 'bulwark-seal.vectors.json'), JSON.stringify(seal, null, 1) + '\n');

// ---- Composite signature ----

const PREFIX = enc.encode('CompositeAlgorithmSignatures2025');
const LABEL = enc.encode('COMPSIG-MLDSA65-Ed25519-SHA512');
const CONTEXTS = [
  'bulwark-directory-keyring-v1',
  'bulwark-directory-release-v1',
  'bulwark-plugin-bundle-v1',
  'bulwark-privileged-frame-bundle-v1',
  'bulwark-licence-v1',
  'bulwark-desktop-update-manifest-v1',
];
const L = 2n ** 252n + 27742317777372353535851937790883648493n;
const toLE = (value) => Uint8Array.from({ length: 32 }, (_, i) => Number((value >> BigInt(8 * i)) & 0xffn));
const fromLE = (bytes) => bytes.reduceRight((acc, byte) => (acc << 8n) | BigInt(byte), 0n);

const mldsaSeed = counting(32, 0x10);
const edSecret = counting(32, 0x30);
const secretKey = concat(mldsaSeed, edSecret);
const mldsaPublic = ml_dsa65.keygen(mldsaSeed).publicKey;
const edPublic = ed25519.getPublicKey(edSecret);
const publicKey = concat(mldsaPublic, edPublic);
const message = enc.encode('Bulwark composite signature test message');
const context = 'bulwark-plugin-bundle-v1';
const representative = (ctx, msg = message) => concat(PREFIX, LABEL, [ctx.length], ctx, sha512(msg));
const mldsaSign = (m) => ml_dsa65.sign(m, ml_dsa65.keygen(mldsaSeed).secretKey, { context: LABEL });
const sign = (ctx) => {
  const m = representative(ctx);
  return concat(mldsaSign(m), ed25519.sign(m, edSecret));
};
const ctxBytes = enc.encode(context);
const mPrime = representative(ctxBytes);
const signature = sign(ctxBytes);

// Ed25519 halves that a lenient verifier takes and the strict rule refuses.
const identity = concat([1], new Uint8Array(31));
const identityNonCanonical = concat([0xee], new Uint8Array(30).fill(0xff), [0x7f]); // y = p + 1
const order8 = fromHex('c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a');
const edScalar = (() => {
  const h = sha512(edSecret).slice(0, 32);
  h[0] &= 248;
  h[31] &= 127;
  h[31] |= 64;
  return fromLE(h) % L;
})();
const challenge = (R, A, m) => fromLE(sha512(concat(R, A, m))) % L;
const edHalf = signature.subarray(3309);
const sPlusL = concat(edHalf.subarray(0, 32), toLE(fromLE(edHalf.subarray(32)) + L));
const smallOrderR = concat(order8, toLE((challenge(order8, edPublic, mPrime) * edScalar) % L));
const identityHalf = concat(identity, new Uint8Array(32));
// With A the identity, [S]B = R + [k]A holds for R = [r]B and S = r, whatever the message.
const ordinaryR = (() => {
  const r = 0x1234567890abcdefn;
  return concat(ed25519.Point.BASE.multiply(r).toBytes(), toLE(r));
})();

const lenient = (sig, m, pk) => {
  try {
    return ed25519.verify(sig, m, pk, { zip215: true });
  } catch {
    return false;
  }
};
const nobleStrict = (sig, m, pk) => {
  try {
    return ed25519.verify(sig, m, pk, { zip215: false });
  } catch {
    return false;
  }
};
const ed25519Cases = [
  { name: 'identity public key, R = identity, S = 0', publicKey: identity, message: mPrime, signature: identityHalf },
  { name: 'non-canonical identity public key (y = p + 1), R = identity, S = 0', publicKey: identityNonCanonical, message: mPrime, signature: identityHalf },
  { name: 'identity public key, R an ordinary point, S = its scalar', publicKey: identity, message: mPrime, signature: ordinaryR },
  { name: 'non-canonical identity public key (y = p + 1), R an ordinary point, S = its scalar', publicKey: identityNonCanonical, message: mPrime, signature: ordinaryR },
  { name: 'S + L (not below the group order)', publicKey: edPublic, message: mPrime, signature: sPlusL },
  { name: 'R of order 8 with S chosen so that the cofactored equation holds', publicKey: edPublic, message: mPrime, signature: smallOrderR },
];
// Each case is a real one: a lenient verifier (noble with ZIP 215) takes it, or for S + L, the
// same signature with S reduced is valid.
for (const entry of ed25519Cases) {
  const check = entry.signature === sPlusL ? nobleStrict(edHalf, entry.message, entry.publicKey) : lenient(entry.signature, entry.message, entry.publicKey);
  if (!check) throw new Error(`not a real case: ${entry.name}`);
}
if (!nobleStrict(smallOrderR, mPrime, edPublic)) throw new Error('noble strict should take the small-order R case; the extra R check is what refuses it');

const composite = {
  source: 'Bulwark lib/pqc/signature.ts (RFC 10073 id-MLDSA65-Ed25519-SHA512), made by make-bulwark-vectors.mjs; ML-DSA signs hedged, so verify the signatures, don\'t expect to reproduce them',
  format: {
    secretKey: 'ML-DSA-65 seed (32) || Ed25519 private key (32)',
    publicKey: 'ML-DSA-65 public key (1952) || Ed25519 public key (32)',
    representative: 'UTF-8("CompositeAlgorithmSignatures2025") || UTF-8("COMPSIG-MLDSA65-Ed25519-SHA512") || len(ctx) as one byte || ctx || SHA-512(message)',
    signature: 'ML-DSA-65.Sign(representative, context = UTF-8("COMPSIG-MLDSA65-Ed25519-SHA512")) (3309) || Ed25519.Sign(representative) (64); valid only when both verify',
    context: 'ctx is the UTF-8 of one of `contexts`, always: a Bulwark signer never signs and a Bulwark verifier never accepts an empty or any other ctx. A signature verifies only under the context it was made for.',
    ed25519: 'The Ed25519 half verifies strictly (RFC 8032 section 5.1.7): A and R decode with y < p, and not x = 0 with the sign bit set; neither A nor R is of small order (8 times the point is the identity); S < L; [8][S]B = [8]R + [8][k]A with k = SHA-512(R || A || representative) mod L. A composite public key whose Ed25519 half is not canonical or of small order is refused when it is loaded or pinned.',
  },
  contexts: CONTEXTS,
  secretKey: hex(secretKey),
  publicKey: hex(publicKey),
  message: hex(message),
  context,
  representative: hex(mPrime),
  signature: hex(signature),
  ed25519MustFail: ed25519Cases.map((entry) => ({ name: entry.name, publicKey: hex(entry.publicKey), message: hex(entry.message), signature: hex(entry.signature) })),
  mustFail: [
    { name: 'the signature under another context', publicKey: hex(publicKey), message: hex(message), context: 'bulwark-licence-v1', signature: hex(signature) },
    { name: 'a valid RFC 10073 signature with an empty ctx', publicKey: hex(publicKey), message: hex(message), context: '', signature: hex(concat(mldsaSign(representative(new Uint8Array(0))), ed25519.sign(representative(new Uint8Array(0)), edSecret))) },
    { name: 'a context Bulwark doesn\'t define', publicKey: hex(publicKey), message: hex(message), context: 'bulwark-plugin-bundle-v2', signature: hex(sign(enc.encode('bulwark-plugin-bundle-v2'))) },
    { name: 'Ed25519 half: identity key, R = identity, S = 0 (ML-DSA half valid)', publicKey: hex(concat(mldsaPublic, identity)), message: hex(message), context, signature: hex(concat(mldsaSign(mPrime), identityHalf)) },
    { name: 'Ed25519 half: identity key, R an ordinary point, S = its scalar (ML-DSA half valid)', publicKey: hex(concat(mldsaPublic, identity)), message: hex(message), context, signature: hex(concat(mldsaSign(mPrime), ordinaryR)) },
    { name: 'Ed25519 half: S + L (ML-DSA half valid)', publicKey: hex(publicKey), message: hex(message), context, signature: hex(concat(signature.subarray(0, 3309), sPlusL)) },
    { name: 'Ed25519 half: R of order 8, cofactored equation holds (ML-DSA half valid)', publicKey: hex(publicKey), message: hex(message), context, signature: hex(concat(signature.subarray(0, 3309), smallOrderR)) },
  ],
};
writeFileSync(join(here, 'mldsa65-ed25519.bulwark.json'), JSON.stringify(composite, null, 1) + '\n');
stdout.write('written\n');
