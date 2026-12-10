/**
 * X-Wing (draft-connolly-cfrg-xwing-kem-11, the same construction as -10):
 * ML-KEM-768 and X25519, combined with SHA3-256 over both shared secrets, the
 * X25519 ciphertext and public key and the label `\.//^\`.
 *
 * WebCrypto names it `MLKEM768-X25519` (WICG "Modern Algorithms in WebCrypto",
 * via draft-irtf-cfrg-concrete-hybrid-kems, which says it is identical to
 * X-Wing). Chromium 155+ (chromestatus feature 5198951632470016, shipping
 * milestone 155) and Node 26.10+ (Node's WebCrypto docs: hybrid KEMs since
 * v26.10.0) have it; everything else gets
 * `@noble/post-quantum`, loaded only then. Both give the same bytes: the
 * tests hold each to the draft's vectors and open what the other sealed.
 *
 * Keys: the private key is the 32-byte seed, the public key 1216 bytes, the
 * ciphertext 1120 bytes, the shared secret 32 bytes.
 */

import { buffer, subtle } from './bytes';

export const XWING_SEED_BYTES = 32;
export const XWING_PUBLIC_KEY_BYTES = 1216;
export const XWING_CIPHERTEXT_BYTES = 1120;
const SHARED_SECRET_BYTES = 32;
const NATIVE_NAME = 'MLKEM768-X25519';

/** A private key: a WebCrypto key where the platform has X-Wing, else the seed itself. */
export type XWingPrivateKey = CryptoKey | Uint8Array;

export interface XWingKem {
  readonly implementation: 'native' | 'noble';
  /** A new pair. With `extractable` false a native key never leaves WebCrypto. */
  generate(extractable: boolean): Promise<{ publicKey: Uint8Array; privateKey: XWingPrivateKey }>;
  /** The pair a stored seed stands for. */
  fromSeed(seed: Uint8Array): Promise<{ publicKey: Uint8Array; privateKey: XWingPrivateKey }>;
  /** Throws for a native key made with `extractable` false. */
  exportSeed(privateKey: XWingPrivateKey): Promise<Uint8Array>;
  encapsulate(publicKey: Uint8Array): Promise<{ cipherText: Uint8Array; sharedSecret: Uint8Array }>;
  decapsulate(privateKey: XWingPrivateKey, cipherText: Uint8Array): Promise<Uint8Array>;
}

/** The WebCrypto methods of the modern-algorithms proposal, which TypeScript's DOM types lack. */
interface KemSubtle {
  encapsulateBits(algorithm: AlgorithmIdentifier, key: CryptoKey): Promise<{ ciphertext: ArrayBuffer; sharedKey: ArrayBuffer }>;
  decapsulateBits(algorithm: AlgorithmIdentifier, key: CryptoKey, ciphertext: BufferSource): Promise<ArrayBuffer>;
  getPublicKey(key: CryptoKey, usages: string[]): Promise<CryptoKey>;
  importKey(format: string, data: BufferSource, algorithm: AlgorithmIdentifier, extractable: boolean, usages: string[]): Promise<CryptoKey>;
  exportKey(format: string, key: CryptoKey): Promise<ArrayBuffer>;
  generateKey(algorithm: AlgorithmIdentifier, extractable: boolean, usages: string[]): Promise<CryptoKeyPair>;
}

function kemSubtle(): KemSubtle {
  return subtle() as unknown as KemSubtle;
}

/** By shape, not `instanceof`: bytes from another realm (a test DOM, a frame) are bytes too. */
function isBytes(value: unknown): value is Uint8Array {
  return ArrayBuffer.isView(value) && (value as Uint8Array).BYTES_PER_ELEMENT === 1 && !(value instanceof DataView);
}

function checkLength(bytes: Uint8Array, length: number, what: string): void {
  if (!isBytes(bytes) || bytes.length !== length) throw new Error(`X-Wing ${what} must be ${length} bytes`);
}

const ALGORITHM = { name: NATIVE_NAME };

async function nativePublicBytes(key: CryptoKey): Promise<Uint8Array> {
  const bytes = new Uint8Array(await kemSubtle().exportKey('raw-public', key));
  checkLength(bytes, XWING_PUBLIC_KEY_BYTES, 'public key');
  return bytes;
}

export const nativeXWing: XWingKem = {
  implementation: 'native',
  async generate(extractable) {
    const pair = await kemSubtle().generateKey(ALGORITHM, extractable, ['encapsulateBits', 'decapsulateBits']);
    return { publicKey: await nativePublicBytes(pair.publicKey), privateKey: pair.privateKey };
  },
  async fromSeed(seed) {
    checkLength(seed, XWING_SEED_BYTES, 'seed');
    const s = kemSubtle();
    const privateKey = await s.importKey('raw-seed', buffer(seed), ALGORITHM, false, ['decapsulateBits']);
    const publicKey = await s.getPublicKey(privateKey, ['encapsulateBits']);
    return { publicKey: await nativePublicBytes(publicKey), privateKey };
  },
  async exportSeed(privateKey) {
    if (isBytes(privateKey)) return new Uint8Array(privateKey);
    const seed = new Uint8Array(await kemSubtle().exportKey('raw-seed', privateKey));
    checkLength(seed, XWING_SEED_BYTES, 'seed');
    return seed;
  },
  async encapsulate(publicKey) {
    checkLength(publicKey, XWING_PUBLIC_KEY_BYTES, 'public key');
    const s = kemSubtle();
    const key = await s.importKey('raw-public', buffer(publicKey), ALGORITHM, true, ['encapsulateBits']);
    const { ciphertext, sharedKey } = await s.encapsulateBits(ALGORITHM, key);
    const cipherText = new Uint8Array(ciphertext);
    const sharedSecret = new Uint8Array(sharedKey);
    checkLength(cipherText, XWING_CIPHERTEXT_BYTES, 'ciphertext');
    checkLength(sharedSecret, SHARED_SECRET_BYTES, 'shared secret');
    return { cipherText, sharedSecret };
  },
  async decapsulate(privateKey, cipherText) {
    checkLength(cipherText, XWING_CIPHERTEXT_BYTES, 'ciphertext');
    const key = isBytes(privateKey) ? (await nativeXWing.fromSeed(privateKey)).privateKey as CryptoKey : privateKey;
    const shared = new Uint8Array(await kemSubtle().decapsulateBits(ALGORITHM, key, buffer(cipherText)));
    checkLength(shared, SHARED_SECRET_BYTES, 'shared secret');
    return shared;
  },
};

type NobleKem = typeof import('@noble/post-quantum/hybrid.js')['ml_kem768_x25519'];
let noble: Promise<NobleKem> | null = null;
let nobleAskedAt: number | null = null;

/**
 * When noble's chunk was first asked for (performance.now()), or null: app lock names the chunks
 * that loaded from then on to the service worker first (lib/app-lock/sealing-code.ts).
 */
export function nobleRequestedAt(): number | null {
  return nobleAskedAt;
}

function loadNoble(): Promise<NobleKem> {
  if (!noble && nobleAskedAt === null && typeof performance !== 'undefined') nobleAskedAt = performance.now();
  noble ??= import('@noble/post-quantum/hybrid.js').then((module) => module.ml_kem768_x25519).catch((error: unknown) => {
    noble = null;
    throw error;
  });
  return noble;
}

function seedOf(privateKey: XWingPrivateKey): Uint8Array {
  if (!isBytes(privateKey)) throw new Error('A WebCrypto X-Wing key needs the native implementation');
  checkLength(privateKey, XWING_SEED_BYTES, 'seed');
  return privateKey;
}

export const nobleXWing: XWingKem = {
  implementation: 'noble',
  async generate() {
    const seed = crypto.getRandomValues(new Uint8Array(XWING_SEED_BYTES));
    try {
      return await nobleXWing.fromSeed(seed);
    } finally {
      // fromSeed keeps its own copy.
      seed.fill(0);
    }
  },
  async fromSeed(seed) {
    checkLength(seed, XWING_SEED_BYTES, 'seed');
    const kem = await loadNoble();
    return { publicKey: kem.getPublicKey(seed), privateKey: new Uint8Array(seed) };
  },
  async exportSeed(privateKey) {
    return new Uint8Array(seedOf(privateKey));
  },
  async encapsulate(publicKey) {
    checkLength(publicKey, XWING_PUBLIC_KEY_BYTES, 'public key');
    const kem = await loadNoble();
    return kem.encapsulate(publicKey);
  },
  async decapsulate(privateKey, cipherText) {
    checkLength(cipherText, XWING_CIPHERTEXT_BYTES, 'ciphertext');
    const kem = await loadNoble();
    return kem.decapsulate(cipherText, seedOf(privateKey));
  },
};

/**
 * Whether WebCrypto has X-Wing. A runtime may know the name and still lack a
 * method, so this makes a pair and runs one round.
 */
async function probeNative(): Promise<boolean> {
  try {
    const s = kemSubtle();
    if (typeof s.encapsulateBits !== 'function' || typeof s.decapsulateBits !== 'function' || typeof s.getPublicKey !== 'function') return false;
    const pair = await nativeXWing.generate(true);
    const sent = await nativeXWing.encapsulate(pair.publicKey);
    const got = await nativeXWing.decapsulate(pair.privateKey, sent.cipherText);
    const again = await nativeXWing.fromSeed(await nativeXWing.exportSeed(pair.privateKey));
    return got.length === SHARED_SECRET_BYTES && got.every((byte, i) => byte === sent.sharedSecret[i])
      && again.publicKey.every((byte, i) => byte === pair.publicKey[i]);
  } catch {
    return false;
  }
}

let chosen: Promise<XWingKem> | null = null;

/** Native where the platform has X-Wing, noble otherwise. Decided once per page. */
export function loadXWing(): Promise<XWingKem> {
  chosen ??= probeNative().then((native) => (native ? nativeXWing : nobleXWing));
  return chosen;
}
