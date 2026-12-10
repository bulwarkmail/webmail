/**
 * Composite signatures, `mldsa65-ed25519`: id-MLDSA65-Ed25519-SHA512 from
 * RFC 10073 (Composite ML-DSA, November 2026), byte for byte, so its test
 * vectors apply.
 *
 *   M'        = "CompositeAlgorithmSignatures2025" || "COMPSIG-MLDSA65-Ed25519-SHA512"
 *               || len(ctx) || ctx || SHA-512(M)
 *   signature = ML-DSA-65.Sign(sk, M', ctx = label) || Ed25519.Sign(sk, M')     3309 + 64 bytes
 *   publicKey = ML-DSA-65 public key || Ed25519 public key                       1952 + 32 bytes
 *   secretKey = ML-DSA-65 seed || Ed25519 private key                            32 + 32 bytes
 *
 * A signature is valid only when both halves verify. ML-DSA signs hedged
 * (fresh randomness with every signature), pure, as BSI TR-02102-1 prefers.
 *
 * WebCrypto first (Node 24.7+, Chromium 155+ for ML-DSA; Ed25519 nearly
 * everywhere), `@noble/post-quantum` and `@noble/curves` for whichever half the
 * runtime lacks. Node's WebCrypto is OpenSSL, the same code `node:crypto`
 * runs, so the server needs no separate path and this module imports no
 * `node:*`. Load it with `import()`.
 */

import { buffer, concatBytes, subtle, utf8 } from './bytes';
import { ALG_MLDSA65_ED25519 } from './ids';

export const COMPOSITE_ALG = ALG_MLDSA65_ED25519;
const MLDSA_PUBLIC_KEY_BYTES = 1952;
const MLDSA_SIGNATURE_BYTES = 3309;
const ED25519_BYTES = 32;
const ED25519_SIGNATURE_BYTES = 64;
export const COMPOSITE_PUBLIC_KEY_BYTES = MLDSA_PUBLIC_KEY_BYTES + ED25519_BYTES;
export const COMPOSITE_SECRET_KEY_BYTES = 32 + ED25519_BYTES;
export const COMPOSITE_SIGNATURE_BYTES = MLDSA_SIGNATURE_BYTES + ED25519_SIGNATURE_BYTES;

const PREFIX = utf8('CompositeAlgorithmSignatures2025');
const LABEL = utf8('COMPSIG-MLDSA65-Ed25519-SHA512');

/** One half of the composite, as WebCrypto or noble provides it. */
export interface SignatureHalf {
  readonly implementation: 'native' | 'noble';
  publicKey(secret: Uint8Array): Promise<Uint8Array>;
  sign(secret: Uint8Array, message: Uint8Array, context: Uint8Array): Promise<Uint8Array>;
  verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array): Promise<boolean>;
}

/** The ML-DSA-65 and Ed25519 halves. Exported for the tests that mix native and noble. */
export interface CompositeHalves {
  mldsa: SignatureHalf;
  ed25519: SignatureHalf;
}

/** The WebCrypto parts TypeScript's DOM types lack: `raw-seed`, `getPublicKey`, ML-DSA's context. */
interface ModernSubtle {
  importKey(format: string, data: BufferSource | JsonWebKey, algorithm: AlgorithmIdentifier, extractable: boolean, usages: string[]): Promise<CryptoKey>;
  exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: string[]): Promise<CryptoKey>;
  sign(algorithm: AlgorithmIdentifier | { name: string; context?: BufferSource }, key: CryptoKey, data: BufferSource): Promise<ArrayBuffer>;
  verify(algorithm: AlgorithmIdentifier | { name: string; context?: BufferSource }, key: CryptoKey, signature: BufferSource, data: BufferSource): Promise<boolean>;
}

function modern(): ModernSubtle {
  return subtle() as unknown as ModernSubtle;
}

const MLDSA = 'ML-DSA-65';

export const nativeMlDsa65: SignatureHalf = {
  implementation: 'native',
  async publicKey(seed) {
    const s = modern();
    const key = await s.importKey('raw-seed', buffer(seed), { name: MLDSA }, false, ['sign']);
    return new Uint8Array(await s.exportKey('raw-public', await s.getPublicKey(key, ['verify'])));
  },
  async sign(seed, message, context) {
    const s = modern();
    const key = await s.importKey('raw-seed', buffer(seed), { name: MLDSA }, false, ['sign']);
    return new Uint8Array(await s.sign({ name: MLDSA, context: buffer(context) }, key, buffer(message)));
  },
  async verify(publicKey, message, signature, context) {
    const s = modern();
    const key = await s.importKey('raw-public', buffer(publicKey), { name: MLDSA }, false, ['verify']);
    return s.verify({ name: MLDSA, context: buffer(context) }, key, buffer(signature), buffer(message));
  },
};

/** RFC 8410 PKCS#8 wrapping of a raw Ed25519 private key: WebCrypto has no raw private import. */
const ED25519_PKCS8_PREFIX = new Uint8Array([0x30, 0x2e, 0x02, 0x01, 0x00, 0x30, 0x05, 0x06, 0x03, 0x2b, 0x65, 0x70, 0x04, 0x22, 0x04, 0x20]);

async function ed25519PrivateKey(secret: Uint8Array, extractable: boolean): Promise<CryptoKey> {
  return modern().importKey('pkcs8', concatBytes(ED25519_PKCS8_PREFIX, secret), { name: 'Ed25519' }, extractable, ['sign']);
}

function fromBase64Url(text: string): Uint8Array {
  const base64 = text.replace(/-/g, '+').replace(/_/g, '/');
  const binary = atob(base64 + '='.repeat((4 - (base64.length % 4)) % 4));
  return Uint8Array.from(binary, (char) => char.charCodeAt(0));
}

export const nativeEd25519: SignatureHalf = {
  implementation: 'native',
  async publicKey(secret) {
    const jwk = await modern().exportKey('jwk', await ed25519PrivateKey(secret, true)) as unknown as JsonWebKey;
    return fromBase64Url(jwk.x ?? '');
  },
  async sign(secret, message) {
    return new Uint8Array(await modern().sign({ name: 'Ed25519' }, await ed25519PrivateKey(secret, false), buffer(message)));
  },
  async verify(publicKey, message, signature) {
    const key = await modern().importKey('raw', buffer(publicKey), { name: 'Ed25519' }, false, ['verify']);
    return modern().verify({ name: 'Ed25519' }, key, buffer(signature), buffer(message));
  },
};

let nobleMlDsaModule: Promise<typeof import('@noble/post-quantum/ml-dsa.js')> | null = null;
let nobleEdModule: Promise<typeof import('@noble/curves/ed25519.js')> | null = null;

function retrying<T>(load: () => Promise<T>, reset: () => void): Promise<T> {
  return load().catch((error: unknown) => {
    reset();
    throw error;
  });
}

function nobleMlDsa() {
  nobleMlDsaModule ??= retrying(() => import('@noble/post-quantum/ml-dsa.js'), () => { nobleMlDsaModule = null; });
  return nobleMlDsaModule.then((module) => module.ml_dsa65);
}

function nobleEd() {
  nobleEdModule ??= retrying(() => import('@noble/curves/ed25519.js'), () => { nobleEdModule = null; });
  return nobleEdModule.then((module) => module.ed25519);
}

export const nobleMlDsa65: SignatureHalf = {
  implementation: 'noble',
  async publicKey(seed) {
    return (await nobleMlDsa()).keygen(seed).publicKey;
  },
  async sign(seed, message, context) {
    const mldsa = await nobleMlDsa();
    const { secretKey } = mldsa.keygen(seed);
    try {
      // Hedged: noble draws fresh randomness when no extraEntropy is given.
      return mldsa.sign(message, secretKey, { context });
    } finally {
      secretKey.fill(0);
    }
  },
  async verify(publicKey, message, signature, context) {
    return (await nobleMlDsa()).verify(signature, message, publicKey, { context });
  },
};

export const nobleEd25519: SignatureHalf = {
  implementation: 'noble',
  async publicKey(secret) {
    return (await nobleEd()).getPublicKey(secret);
  },
  async sign(secret, message) {
    return (await nobleEd()).sign(message, secret);
  },
  async verify(publicKey, message, signature) {
    try {
      return (await nobleEd()).verify(signature, message, publicKey);
    } catch {
      return false;
    }
  },
};

/** M' of RFC 10073 §3.2. */
async function messageRepresentative(message: Uint8Array, context: Uint8Array): Promise<Uint8Array> {
  if (context.length > 255) throw new Error('The signature context is longer than 255 bytes');
  const digest = new Uint8Array(await subtle().digest('SHA-512', buffer(message)));
  return concatBytes(PREFIX, LABEL, new Uint8Array([context.length]), context, digest);
}

function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && (value as Uint8Array).BYTES_PER_ELEMENT === 1 && !(value instanceof DataView);
}

/** The composite scheme over given halves. Exported for the tests; callers use the functions below. */
export function compositeWith(halves: CompositeHalves) {
  return {
    async publicKey(secretKey: Uint8Array): Promise<Uint8Array> {
      if (!isBytes(secretKey) || secretKey.length !== COMPOSITE_SECRET_KEY_BYTES) throw new Error('A composite secret key is 64 bytes');
      const [mldsa, ed] = await Promise.all([halves.mldsa.publicKey(secretKey.subarray(0, 32)), halves.ed25519.publicKey(secretKey.subarray(32))]);
      return concatBytes(mldsa, ed);
    },
    async sign(secretKey: Uint8Array, message: Uint8Array, context: Uint8Array = new Uint8Array(0)): Promise<Uint8Array> {
      if (!isBytes(secretKey) || secretKey.length !== COMPOSITE_SECRET_KEY_BYTES) throw new Error('A composite secret key is 64 bytes');
      const m = await messageRepresentative(message, context);
      const [mldsa, ed] = await Promise.all([
        halves.mldsa.sign(secretKey.subarray(0, 32), m, LABEL),
        halves.ed25519.sign(secretKey.subarray(32), m, new Uint8Array(0)),
      ]);
      if (mldsa.length !== MLDSA_SIGNATURE_BYTES || ed.length !== ED25519_SIGNATURE_BYTES) throw new Error('A signature half has the wrong length');
      return concatBytes(mldsa, ed);
    },
    /** True only when both halves verify. Wrong lengths, a long context or any error: false. */
    async verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array = new Uint8Array(0)): Promise<boolean> {
      if (!isBytes(publicKey) || publicKey.length !== COMPOSITE_PUBLIC_KEY_BYTES) return false;
      if (!isBytes(signature) || signature.length !== COMPOSITE_SIGNATURE_BYTES) return false;
      if (!isBytes(context) || context.length > 255) return false;
      try {
        const m = await messageRepresentative(message, context);
        const mldsaOk = await halves.mldsa.verify(publicKey.subarray(0, MLDSA_PUBLIC_KEY_BYTES), m, signature.subarray(0, MLDSA_SIGNATURE_BYTES), LABEL);
        if (mldsaOk !== true) return false;
        const edOk = await halves.ed25519.verify(publicKey.subarray(MLDSA_PUBLIC_KEY_BYTES), m, signature.subarray(MLDSA_SIGNATURE_BYTES), new Uint8Array(0));
        return edOk === true;
      } catch {
        return false;
      }
    },
  };
}

/** A fixed message and context, so a probe can't be fooled by a half that verifies nothing. */
async function probe(half: SignatureHalf, context: Uint8Array): Promise<boolean> {
  try {
    const secret = crypto.getRandomValues(new Uint8Array(32));
    const message = utf8('bulwark-pqc-probe');
    const publicKey = await half.publicKey(secret);
    const signature = await half.sign(secret, message, context);
    const good = await half.verify(publicKey, message, signature, context);
    const tampered = new Uint8Array(signature);
    tampered[0] ^= 1;
    const bad = await half.verify(publicKey, message, tampered, context);
    return good === true && bad === false;
  } catch {
    return false;
  }
}

let halves: Promise<CompositeHalves> | null = null;

/** Each half native where the runtime has it, noble otherwise. Decided once per process or page. */
export function loadCompositeHalves(): Promise<CompositeHalves> {
  halves ??= Promise.all([probe(nativeMlDsa65, LABEL), probe(nativeEd25519, new Uint8Array(0))]).then(([mldsa, ed]) => ({
    mldsa: mldsa ? nativeMlDsa65 : nobleMlDsa65,
    ed25519: ed ? nativeEd25519 : nobleEd25519,
  }));
  return halves;
}

/** A new key pair. Both halves come from fresh randomness, never from another key (RFC 10073 §3.1). */
export async function generateCompositeKeyPair(): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array }> {
  const secretKey = crypto.getRandomValues(new Uint8Array(COMPOSITE_SECRET_KEY_BYTES));
  return { publicKey: await compositePublicKey(secretKey), secretKey };
}

export async function compositePublicKey(secretKey: Uint8Array): Promise<Uint8Array> {
  return compositeWith(await loadCompositeHalves()).publicKey(secretKey);
}

export async function signComposite(secretKey: Uint8Array, message: Uint8Array, context?: Uint8Array): Promise<Uint8Array> {
  return compositeWith(await loadCompositeHalves()).sign(secretKey, message, context);
}

export async function verifyComposite(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context?: Uint8Array): Promise<boolean> {
  return compositeWith(await loadCompositeHalves()).verify(publicKey, message, signature, context);
}
