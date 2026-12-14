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
 * Every Bulwark signature names its use: `context` is one of SIGNATURE_CONTEXTS
 * (lib/pqc/ids.ts), as UTF-8, and there is no default. RFC 10073's ctx carries
 * it into M', so a signature made for one use doesn't verify for another.
 *
 * The Ed25519 half verifies strictly, the same on every runtime: dalek's
 * `verify_strict` (RFC 8032 section 5.1.7 with canonical encodings, S < L, and
 * a small-order A or R refused) plus a check that A and R lie in the
 * prime-order subgroup (torsion-free; dalek's `is_torsion_free`). With both
 * points torsion-free the cofactored and the cofactorless equations give the
 * same answer, so libsodium, OpenSSL, dalek and noble agree on everything this
 * rule accepts, and every case of ed25519-speccheck is refused. Runtimes' own
 * Ed25519 verifiers differ on exactly these inputs (Node 22's accepts the
 * identity key, Node 26's refuses it), so this half always verifies with
 * @noble/curves, and WebCrypto only signs.
 *
 * WebCrypto first (Node 24.7+, Chromium 155+ for ML-DSA; Ed25519 nearly
 * everywhere), `@noble/post-quantum` and `@noble/curves` for whichever half the
 * runtime lacks. Node's WebCrypto is OpenSSL, the same code `node:crypto`
 * runs, so the server needs no separate path and this module imports no
 * `node:*`. Load it with `import()`.
 */

import { buffer, concatBytes, subtle, utf8 } from './bytes';
import { ALG_MLDSA65_ED25519, isSignatureContext, type SignatureContext } from './ids';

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

/** Ed25519 signing is deterministic, so WebCrypto's signature is the same bytes as noble's. */
export const nativeEd25519: SignatureHalf = {
  implementation: 'native',
  async publicKey(secret) {
    return (await nobleEd()).getPublicKey(secret);
  },
  async sign(secret, message) {
    const key = await modern().importKey('pkcs8', concatBytes(ED25519_PKCS8_PREFIX, secret), { name: 'Ed25519' }, false, ['sign']);
    return new Uint8Array(await modern().sign({ name: 'Ed25519' }, key, buffer(message)));
  },
  verify: (publicKey, message, signature) => verifyEd25519Strict(publicKey, message, signature),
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
  verify: (publicKey, message, signature) => verifyEd25519Strict(publicKey, message, signature),
};

/** A point the rule takes for A or R: a canonical encoding, not of small order, in the prime-order subgroup. */
async function ed25519PointAcceptable(encoded: Uint8Array): Promise<boolean> {
  try {
    const point = (await nobleEd()).Point.fromBytes(encoded, false);
    return !point.isSmallOrder() && point.isTorsionFree();
  } catch {
    return false;
  }
}

/**
 * The rule in the comment at the top. noble with `zip215: false` refuses non-canonical A and R,
 * S >= L and a small-order A and checks the cofactored equation; small-order R and A or R with a
 * torsion component are refused here.
 */
export async function verifyEd25519Strict(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array): Promise<boolean> {
  if (publicKey.length !== ED25519_BYTES || signature.length !== ED25519_SIGNATURE_BYTES) return false;
  try {
    if (!(await ed25519PointAcceptable(publicKey)) || !(await ed25519PointAcceptable(signature.subarray(0, ED25519_BYTES)))) return false;
    return (await nobleEd()).verify(signature, message, publicKey, { zip215: false });
  } catch {
    return false;
  }
}

/**
 * SHA-512 with WebCrypto, or with @noble/hashes where the page has none: plain http on a LAN host
 * has `crypto.getRandomValues` but no `crypto.subtle` (#636), and noble verifies both halves there.
 */
async function sha512(message: Uint8Array): Promise<Uint8Array> {
  const native = typeof crypto !== 'undefined' ? crypto.subtle : undefined;
  if (native) return new Uint8Array(await native.digest('SHA-512', buffer(message)));
  return (await import('@noble/hashes/sha2.js')).sha512(message);
}

/** M' of RFC 10073 §3.2. */
async function messageRepresentative(message: Uint8Array, context: Uint8Array): Promise<Uint8Array> {
  if (context.length > 255) throw new Error('The signature context is longer than 255 bytes');
  return concatBytes(PREFIX, LABEL, new Uint8Array([context.length]), context, await sha512(message));
}

function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && (value as Uint8Array).BYTES_PER_ELEMENT === 1 && !(value instanceof DataView);
}

/** The composite scheme over given halves. Exported for the tests; callers use the functions below. */
/**
 * The RFC 10073 layer with any context bytes, for the standards' known-answer tests (their vectors
 * use contexts of their own) and nothing else. Bulwark code signs and verifies through compositeWith,
 * signComposite and verifyComposite, which take only SIGNATURE_CONTEXTS.
 */
export function compositeForKnownAnswers(halves: CompositeHalves) {
  return {
    async publicKey(secretKey: Uint8Array): Promise<Uint8Array> {
      if (!isBytes(secretKey) || secretKey.length !== COMPOSITE_SECRET_KEY_BYTES) throw new Error('A composite secret key is 64 bytes');
      const [mldsa, ed] = await Promise.all([halves.mldsa.publicKey(secretKey.subarray(0, 32)), halves.ed25519.publicKey(secretKey.subarray(32))]);
      return concatBytes(mldsa, ed);
    },
    async sign(secretKey: Uint8Array, message: Uint8Array, context: Uint8Array): Promise<Uint8Array> {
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
    async verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: Uint8Array): Promise<boolean> {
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

/**
 * The composite scheme on these halves, for one of SIGNATURE_CONTEXTS only, like signComposite and
 * verifyComposite: `sign` throws for any other context, `verify` says false.
 */
export function compositeWith(halves: CompositeHalves) {
  const scheme = compositeForKnownAnswers(halves);
  return {
    publicKey: scheme.publicKey,
    async sign(secretKey: Uint8Array, message: Uint8Array, context: SignatureContext): Promise<Uint8Array> {
      if (!isSignatureContext(context)) throw new TypeError('A signature needs one of the contexts in SIGNATURE_CONTEXTS');
      return scheme.sign(secretKey, message, utf8(context));
    },
    async verify(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: SignatureContext): Promise<boolean> {
      if (!isSignatureContext(context)) return false;
      return scheme.verify(publicKey, message, signature, utf8(context));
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

/** A new key pair. Both halves come from fresh randomness, never from another key (RFC 10073 section 3.1). */
export async function generateCompositeKeyPair(): Promise<{ publicKey: Uint8Array; secretKey: Uint8Array }> {
  const secretKey = crypto.getRandomValues(new Uint8Array(COMPOSITE_SECRET_KEY_BYTES));
  return { publicKey: await compositePublicKey(secretKey), secretKey };
}

export async function compositePublicKey(secretKey: Uint8Array): Promise<Uint8Array> {
  return compositeWith(await loadCompositeHalves()).publicKey(secretKey);
}

/**
 * Whether a composite public key may be pinned or trusted: the right length, and an Ed25519
 * half that is canonical, not of small order and torsion-free. Any 1952 bytes are an ML-DSA-65
 * public key.
 */
export async function isAcceptableCompositePublicKey(publicKey: Uint8Array): Promise<boolean> {
  if (!isBytes(publicKey) || publicKey.length !== COMPOSITE_PUBLIC_KEY_BYTES) return false;
  return ed25519PointAcceptable(publicKey.subarray(MLDSA_PUBLIC_KEY_BYTES));
}

/** Signs for one use. Throws for a context that isn't one of SIGNATURE_CONTEXTS. */
export async function signComposite(secretKey: Uint8Array, message: Uint8Array, context: SignatureContext): Promise<Uint8Array> {
  if (!isSignatureContext(context)) throw new TypeError('A signature needs one of the contexts in SIGNATURE_CONTEXTS');
  return compositeWith(await loadCompositeHalves()).sign(secretKey, message, context);
}

/** False for a context that isn't one of SIGNATURE_CONTEXTS, a key that isn't acceptable, and every failure. */
export async function verifyComposite(publicKey: Uint8Array, message: Uint8Array, signature: Uint8Array, context: SignatureContext): Promise<boolean> {
  if (!isSignatureContext(context)) return false;
  if (!(await isAcceptableCompositePublicKey(publicKey))) return false;
  return compositeWith(await loadCompositeHalves()).verify(publicKey, message, signature, context);
}
