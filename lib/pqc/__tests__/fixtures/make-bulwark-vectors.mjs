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
// lib/pqc to these files. Rerunning gives the same files byte for byte: the KEM and ML-DSA take
// fixed randomness here.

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
    box: 'JSON { "v": 2, "alg": "xwing", "ct": base64(cipherText), "iv": base64(iv), "data": base64(data) }. v is the JSON number 2, not the string "2"; alg is the string "xwing", in lower case.',
    base64: 'Canonical standard base64 (RFC 4648 section 4): alphabet A-Z a-z 0-9 + /, padded with =, no whitespace or line breaks, and the unused low bits of the last character before the padding are zero. A reader refuses any other text, also where a lenient decoder would give the same bytes.',
    open: 'A value with v == 2 and alg == "xwing" is a known value. It opens only when ct, iv and data are present as canonical base64 strings, ct decodes to 1120 bytes, iv to 12, and the tag checks; anything else about a known value (a member missing or of the wrong type or length) is a failed open. A decapsulation that fails (a low-order X25519 half makes noble and WebCrypto throw) is a failed open, the same as a failed tag. Every failure is one error with nothing about the cause. Readers ignore members they don\'t know.',
    unknownFormat: 'Whether a value is unknown is decided on v and alg alone: a value whose v is not the number 2 or whose alg is not exactly "xwing" (missing, another type, another case; or that is not an object) is not a failed open, and the reader leaves it where it is (a later version may read it). Only a known value that fails under a key the reader holds counts as failed and may be deleted.',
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
    { name: 'known v and alg, ct missing', box: Object.fromEntries(Object.entries(base.box).filter(([member]) => member !== 'ct')) },
    { name: 'known v and alg, iv a number', box: { ...base.box, iv: 12 } },
    { name: 'known v and alg, ct one byte short', box: withCt(ctBytes.subarray(0, 1119)) },
  ].map((entry) => ({ seed: base.seed, purpose: entry.purpose ?? base.purpose, ...entry })),
  mustOpen: [
    { name: 'a member readers don\'t know (a later key id, say) is ignored', box: { ...base.box, kid: 'k1' }, plaintext: base.plaintext },
  ].map((entry) => ({ seed: base.seed, purpose: base.purpose, ...entry })),
  leaveAlone: [
    { name: 'a later version', box: { ...base.box, v: 3 } },
    { name: 'an unknown algorithm', box: { ...base.box, alg: 'xwing2' } },
    { name: 'v as the string "2"', box: { ...base.box, v: '2' } },
    { name: 'no v', box: Object.fromEntries(Object.entries(base.box).filter(([member]) => member !== 'v')) },
    { name: 'no alg', box: Object.fromEntries(Object.entries(base.box).filter(([member]) => member !== 'alg')) },
    { name: 'alg in upper case', box: { ...base.box, alg: 'XWING' } },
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
// Hedged signing with fixed randomness (FIPS 204 rnd), so the file comes out the same on every run.
const mldsaSign = (m) => ml_dsa65.sign(m, ml_dsa65.keygen(mldsaSeed).secretKey, { context: LABEL, extraEntropy: counting(32, 0x77) });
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

// A public key with a torsion component: A' = A + T, T of order 8. With S = r + k a, the cofactored
// equation holds and the cofactorless one fails (whenever k isn't a multiple of 8).
const mixedKey = ed25519.Point.fromBytes(edPublic).add(ed25519.Point.fromBytes(order8)).toBytes();
const mixedOrderA = (() => {
  const r = 0x0fedcba987654321n;
  const R = ed25519.Point.BASE.multiply(r).toBytes();
  return concat(R, toLE((r + challenge(R, mixedKey, mPrime) * edScalar) % L));
})();
if (!nobleStrict(mixedOrderA, mPrime, mixedKey)) throw new Error('noble strict (cofactored) should take the mixed-order key case; the torsion check is what refuses it');

// An honest key and an R with a torsion component: R = rB + T, T of order 8, S = r + k a. The
// cofactored equation holds; a port that checks A for torsion but not R takes it.
const mixedOrderR = (() => {
  const r = 123456789n;
  const R = ed25519.Point.BASE.multiply(r).add(ed25519.Point.fromBytes(order8)).toBytes();
  return concat(R, toLE((r + challenge(R, edPublic, mPrime) * edScalar) % L));
})();
if (!nobleStrict(mixedOrderR, mPrime, edPublic)) throw new Error('noble strict should take the mixed-order R case; the torsion check on R is what refuses it');
// The same case as a reviewer built it, with its own key (seed 32 bytes of 07) and message.
const reviewerMixedR = {
  publicKey: 'ea4a6c63e29c520abef5507b132ec5f9954776aebebe7b92421eea691446d22c',
  message: '42756c7761726b206d697865642d6f726465722052',
  signature: 'd63c01223147541df4e170763e9e2788a8bf5971f52a93c5829dbe6f5ff6bba9b319e423eaca92440c38141c983e7db66f9cf312d1aab22fcd366647e124d80c',
};
if (!nobleStrict(fromHex(reviewerMixedR.signature), fromHex(reviewerMixedR.message), fromHex(reviewerMixedR.publicKey))) throw new Error('noble strict should take the reviewer\'s mixed-order R case');

// ed25519-speccheck (github.com/novifinancial/ed25519-speccheck, cases.json at 65519336): every
// case is refused by the Bulwark rule. RFC 8032 section 7.1 tests 1 to 3 are accepted.
const speccheck = [
  { case: 0, message: '8c93255d71dcab10e8f379c26200f3c7bd5f09d9bc3068d3ef4edeb4853022b6', publicKey: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa', signature: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac037a0000000000000000000000000000000000000000000000000000000000000000' },
  { case: 1, message: '9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79', publicKey: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa', signature: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43a5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04' },
  { case: 2, message: 'aebf3f2601a0c8c5d39cc7d8911642f740b78168218da8471772b35f9d35b9ab', publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43', signature: 'c7176a703d4dd84fba3c0b760d10670f2a2053fa2c39ccc64ec7fd7792ac03fa8c4bd45aecaca5b24fb97bc10ac27ac8751a7dfe1baff8b953ec9f5833ca260e' },
  { case: 3, message: '9bd9f44f4dcc75bd531b56b2cd280b0bb38fc1cd6d1230e14861d861de092e79', publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d', signature: '9046a64750444938de19f227bb80485e92b83fdb4b6506c160484c016cc1852f87909e14428a7a1d62e9f22f3d3ad7802db02eb2e688b6c52fcd6648a98bd009' },
  { case: 4, message: 'e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c', publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d', signature: '160a1cb0dc9c0258cd0a7d23e94d8fa878bcb1925f2c64246b2dee1796bed5125ec6bc982a269b723e0668e540911a9a6a58921d6925e434ab10aa7940551a09' },
  { case: 5, message: 'e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec4011eaccd55b53f56c', publicKey: 'cdb267ce40c5cd45306fa5d2f29731459387dbf9eb933b7bd5aed9a765b88d4d', signature: '21122a84e0b5fca4052f5b1235c80a537878b38f3142356b2c2384ebad4668b7e40bc836dac0f71076f9abe3a53f9c03c1ceeeddb658d0030494ace586687405' },
  { case: 6, message: '85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40', publicKey: '442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623', signature: 'e96f66be976d82e60150baecff9906684aebb1ef181f67a7189ac78ea23b6c0e547f7690a0e2ddcd04d87dbc3490dc19b3b3052f7ff0538cb68afb369ba3a514' },
  { case: 7, message: '85e241a07d148b41e47d62c63f830dc7a6851a0b1f33ae4bb2f507fb6cffec40', publicKey: '442aad9f089ad9e14647b1ef9099a1ff4798d78589e66f28eca69c11f582a623', signature: '8ce5b96c8f26d0ab6c47958c9e68b937104cd36e13c33566acd2fe8d38aa19427e71f98a473474f2f13f06f97c20d58cc3f54b8bd0d272f42b695dd7e89a8c22' },
  { case: 8, message: '9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41', publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43', signature: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff03be9678ac102edcd92b0210bb34d7428d12ffc5df5f37e359941266a4e35f0f' },
  { case: 9, message: '9bedc267423725d473888631ebf45988bad3db83851ee85c85e241a07d148b41', publicKey: 'f7badec5b8abeaf699583992219b7b223f1df3fbbea919844e3f7c554a43dd43', signature: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffca8c5b64cd208982aa38d4936621a4775aa233aa0505711d8fdcfdaa943d4908' },
  { case: 10, message: 'e96b7021eb39c1a163b6da4e3093dcd3f21387da4cc4572be588fafae23c155b', publicKey: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', signature: 'a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04' },
  { case: 11, message: '39a591f5321bbe07fd5a23dc2f39d025d74526615746727ceefd6e82ae65c06f', publicKey: 'ecffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff', signature: 'a9d55260f765261eb9b84e106f665e00b867287a761990d7135963ee0a7d59dca5bb704786be79fc476f91d3f3f89b03984d8068dcf1bb7dfc6637b45450ac04' },
];
const rfc8032 = [
  { test: 1, publicKey: 'd75a980182b10ab7d54bfed3c964073a0ee172f3daa62325af021a68f707511a', message: '', signature: 'e5564300c360ac729086e2cc806e828a84877f1eb8e5d974d873e065224901555fb8821590a33bacc61e39701cf9b46bd25bf5f0595bbe24655141438e7a100b' },
  { test: 2, publicKey: '3d4017c3e843895a92b70aa74d1b7ebc9c982ccf2ec4968cc0cd55f12af4660c', message: '72', signature: '92a009a9f0d4cab8720e820b5f642540a2b27b5416503f8fb3762223ebdb69da085ac1e43e15996e458f3613d0f11d8c387b2eaeb4302aeeb00d291612bb0c00' },
  { test: 3, publicKey: 'fc51cd8e6218a1a38da47ed00230f0580816ed13ba3303ac5deb911548908025', message: 'af82', signature: '6291d657deec24024827e69c3abe01a30ce548a284743a445e3680d7db5ac3ac18ff9b538d16f290ae67f760984dc6594a7c15e9716ed28dc027beceea1ec40a' },
];
for (const entry of rfc8032) {
  if (!nobleStrict(fromHex(entry.signature), fromHex(entry.message), fromHex(entry.publicKey))) throw new Error(`RFC 8032 test ${entry.test} doesn't verify`);
}

const composite = {
  source: 'Bulwark lib/pqc/signature.ts (RFC 10073 id-MLDSA65-Ed25519-SHA512), made by make-bulwark-vectors.mjs. ML-DSA signs hedged with a fixed rnd (32 bytes 77 78 79 ...) here, so the file is reproducible; a signer with fresh randomness makes other bytes that verify the same',
  format: {
    secretKey: 'ML-DSA-65 seed (32) || Ed25519 private key (32)',
    publicKey: 'ML-DSA-65 public key (1952) || Ed25519 public key (32)',
    representative: 'UTF-8("CompositeAlgorithmSignatures2025") || UTF-8("COMPSIG-MLDSA65-Ed25519-SHA512") || len(ctx) as one byte || ctx || SHA-512(message)',
    signature: 'ML-DSA-65.Sign(representative, context = UTF-8("COMPSIG-MLDSA65-Ed25519-SHA512")) (3309) || Ed25519.Sign(representative) (64); valid only when both verify',
    context: 'ctx is the UTF-8 of one of `contexts`, always: a Bulwark signer never signs and a Bulwark verifier never accepts an empty or any other ctx. A signature verifies only under the context it was made for.',
    ed25519: 'The Ed25519 half verifies with dalek\'s verify_strict (RFC 8032 section 5.1.7 with canonical encodings: A and R decode with y < p and not x = 0 with the sign bit set; S < L; neither A nor R of small order) plus a check that A and R are torsion-free (in the prime-order subgroup: L times the point is the identity; dalek\'s is_torsion_free). With both torsion-free, the cofactored check [8][S]B = [8]R + [8][k]A and the cofactorless [S]B = R + [k]A agree, k = SHA-512(R || A || representative) mod L. Every case of ed25519-speccheck is refused; RFC 8032 tests 1 to 3 pass. A composite public key whose Ed25519 half is not canonical, of small order or not torsion-free is refused when it is loaded or pinned.',
  },
  contexts: CONTEXTS,
  secretKey: hex(secretKey),
  publicKey: hex(publicKey),
  message: hex(message),
  context,
  representative: hex(mPrime),
  signature: hex(signature),
  ed25519: [
    ...rfc8032.map((entry) => ({ name: `RFC 8032 section 7.1 test ${entry.test}`, publicKey: entry.publicKey, message: entry.message, signature: entry.signature, valid: true })),
    ...speccheck.map((entry) => ({ name: `ed25519-speccheck case ${entry.case}`, publicKey: entry.publicKey, message: entry.message, signature: entry.signature, valid: false })),
    ...ed25519Cases.map((entry) => ({ name: entry.name, publicKey: hex(entry.publicKey), message: hex(entry.message), signature: hex(entry.signature), valid: false })),
    { name: 'public key with a torsion component (A plus a point of order 8), cofactored equation holds', publicKey: hex(mixedKey), message: hex(mPrime), signature: hex(mixedOrderA), valid: false },
    { name: 'honest public key, R of mixed order (rB plus a point of order 8), cofactored equation holds', publicKey: hex(edPublic), message: hex(mPrime), signature: hex(mixedOrderR), valid: false },
    { name: 'honest public key (seed 32 bytes of 07), R = 123456789 B plus a point of order 8, S = r + k a', ...reviewerMixedR, valid: false },
  ],
  mustFail: [
    { name: 'the signature under another context', publicKey: hex(publicKey), message: hex(message), context: 'bulwark-licence-v1', signature: hex(signature) },
    { name: 'a valid RFC 10073 signature with an empty ctx', publicKey: hex(publicKey), message: hex(message), context: '', signature: hex(concat(mldsaSign(representative(new Uint8Array(0))), ed25519.sign(representative(new Uint8Array(0)), edSecret))) },
    { name: 'a context Bulwark doesn\'t define', publicKey: hex(publicKey), message: hex(message), context: 'bulwark-plugin-bundle-v2', signature: hex(sign(enc.encode('bulwark-plugin-bundle-v2'))) },
    { name: 'Ed25519 half: identity key, R = identity, S = 0 (ML-DSA half valid)', publicKey: hex(concat(mldsaPublic, identity)), message: hex(message), context, signature: hex(concat(mldsaSign(mPrime), identityHalf)) },
    { name: 'Ed25519 half: identity key, R an ordinary point, S = its scalar (ML-DSA half valid)', publicKey: hex(concat(mldsaPublic, identity)), message: hex(message), context, signature: hex(concat(mldsaSign(mPrime), ordinaryR)) },
    { name: 'Ed25519 half: S + L (ML-DSA half valid)', publicKey: hex(publicKey), message: hex(message), context, signature: hex(concat(signature.subarray(0, 3309), sPlusL)) },
    { name: 'Ed25519 half: R of order 8, cofactored equation holds (ML-DSA half valid)', publicKey: hex(publicKey), message: hex(message), context, signature: hex(concat(signature.subarray(0, 3309), smallOrderR)) },
    { name: 'Ed25519 half: a public key with a torsion component, cofactored equation holds (ML-DSA half valid)', publicKey: hex(concat(mldsaPublic, mixedKey)), message: hex(message), context, signature: hex(concat(signature.subarray(0, 3309), mixedOrderA)) },
    { name: 'Ed25519 half: R with a torsion component, cofactored equation holds (ML-DSA half valid)', publicKey: hex(publicKey), message: hex(message), context, signature: hex(concat(signature.subarray(0, 3309), mixedOrderR)) },
  ],
};
writeFileSync(join(here, 'mldsa65-ed25519.bulwark.json'), JSON.stringify(composite, null, 1) + '\n');
stdout.write('written\n');
