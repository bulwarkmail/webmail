/**
 * Sealing to a public key: X-Wing, then HKDF-SHA-256, then AES-256-GCM.
 *
 *   ss, ct  = X-Wing.Encapsulate(pk)
 *   info    = purpose || 0x00 || "xwing" || 0x00 || SHA-256(pk)
 *   key     = HKDF-SHA-256(ikm = ss, salt = none, info), 32 bytes
 *   header  = 0x02 || len("xwing") || "xwing" || ct
 *   data    = AES-256-GCM(key, iv = 12 random bytes, aad = header, plaintext)
 *
 * The value is `{ "v": 2, "alg": "xwing", "ct", "iv", "data" }`: `v` the JSON
 * number 2 (not the string), `alg` exactly "xwing", and the other three in
 * canonical standard base64 (RFC 4648 section 4: padded, no whitespace, no
 * stray bits); a reader refuses any other text for the same bytes. A failed
 * decapsulation (an X25519 half of low order, say) is a failed open, like a
 * failed tag.
 *
 * A reader that meets a `v` or `alg` it doesn't know leaves the value alone: it
 * isn't a failed open, and whoever stores the value keeps it (SealOpenError's
 * `unknownFormat`). Only a value of a known version that fails under a key the
 * reader holds counts as failed.
 *
 * The purpose (one per use, such as `bulwark-app-lock-seal-v2`) keeps a value
 * sealed for one use from opening in another. The recipient's whole public
 * key is in the key derivation, the version, algorithm and KEM ciphertext are
 * in the tag, so a changed header, a swapped key or a value moved between uses
 * doesn't open. X-Wing's combiner hashes both halves' secrets, so neither half
 * alone gives the key.
 *
 * Load this module with `import()`: it stays out of the boot chunks (the perf
 * guard checks), and noble's X-Wing loads only where WebCrypto lacks it.
 */

import { buffer, concatBytes, fromBase64, subtle, toBase64, utf8 } from './bytes';
import { ALG_XWING, isKnownSealFormat, isSealedBox, SEAL_VERSION, type SealedBox } from './ids';
import { loadXWing, XWING_CIPHERTEXT_BYTES, type XWingKem, type XWingPrivateKey } from './xwing';

export type { SealedBox } from './ids';

/** Per-use HKDF info strings. A new use gets a new one. */
export type SealPurpose = 'bulwark-app-lock-seal-v2' | 'bulwark-popout-seal-v2';

const IV_BYTES = 12;

/** The side that opens: holds the private key, hands out the public one. */
export interface SealRecipient {
  readonly alg: typeof ALG_XWING;
  /** 1216 bytes. */
  readonly publicKey: Uint8Array;
  open(box: SealedBox, purpose: SealPurpose): Promise<Uint8Array>;
}

/**
 * Thrown for anything that doesn't open. `unknownFormat`: a version or algorithm this reader
 * doesn't know, which a later build may still open, so it isn't a failure of the value.
 */
export class SealOpenError extends Error {
  constructor(message = 'The sealed value could not be opened', readonly unknownFormat = false) {
    super(message);
    this.name = 'SealOpenError';
  }
}

function header(cipherText: Uint8Array): Uint8Array {
  const alg = utf8(ALG_XWING);
  return concatBytes(new Uint8Array([SEAL_VERSION, alg.length]), alg, cipherText);
}

async function aesKey(sharedSecret: Uint8Array, purpose: SealPurpose, publicKey: Uint8Array, usage: 'encrypt' | 'decrypt'): Promise<CryptoKey> {
  const s = subtle();
  const keyHash = new Uint8Array(await s.digest('SHA-256', buffer(publicKey)));
  const info = concatBytes(utf8(purpose), new Uint8Array([0]), utf8(ALG_XWING), new Uint8Array([0]), keyHash);
  const base = await s.importKey('raw', buffer(sharedSecret), 'HKDF', false, ['deriveKey']);
  return s.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, base, { name: 'AES-GCM', length: 256 }, false, [usage]);
}

/** The sealing side, with a given X-Wing implementation. Exported for the tests that hold native and noble to each other. */
export function sealerFor(kem: XWingKem) {
  async function seal(publicKey: Uint8Array, purpose: SealPurpose, plaintext: Uint8Array): Promise<SealedBox> {
    const { cipherText, sharedSecret } = await kem.encapsulate(publicKey);
    let key: CryptoKey;
    try {
      key = await aesKey(sharedSecret, purpose, publicKey, 'encrypt');
    } finally {
      sharedSecret.fill(0);
    }
    const iv = crypto.getRandomValues(new Uint8Array(IV_BYTES));
    const data = new Uint8Array(await subtle().encrypt({ name: 'AES-GCM', iv, additionalData: buffer(header(cipherText)) }, key, buffer(plaintext)));
    return { v: SEAL_VERSION, alg: ALG_XWING, ct: toBase64(cipherText), iv: toBase64(iv), data: toBase64(data) };
  }

  function recipient(publicKey: Uint8Array, privateKey: XWingPrivateKey): SealRecipient {
    return {
      alg: ALG_XWING,
      publicKey,
      async open(box, purpose) {
        // The version and algorithm are in the tag as well; this only refuses early.
        if (!isKnownSealFormat(box)) throw new SealOpenError('Not an X-Wing sealed value', true);
        if (!isSealedBox(box)) throw new SealOpenError('The sealed value lacks a member');
        let cipherText: Uint8Array;
        let iv: Uint8Array;
        let data: Uint8Array;
        try {
          cipherText = fromBase64(box.ct);
          iv = fromBase64(box.iv);
          data = fromBase64(box.data);
        } catch {
          throw new SealOpenError('The sealed value is not canonical base64');
        }
        if (cipherText.length !== XWING_CIPHERTEXT_BYTES || iv.length !== IV_BYTES) throw new SealOpenError('The sealed value has the wrong length');
        let sharedSecret: Uint8Array | null = null;
        try {
          // A decapsulation that throws (noble and native refuse a low-order X25519 half) is a failed open.
          sharedSecret = await kem.decapsulate(privateKey, cipherText);
          const key = await aesKey(sharedSecret, purpose, publicKey, 'decrypt');
          sharedSecret.fill(0);
          return new Uint8Array(await subtle().decrypt({ name: 'AES-GCM', iv: buffer(iv), additionalData: buffer(header(cipherText)) }, key, buffer(data)));
        } catch {
          throw new SealOpenError();
        } finally {
          sharedSecret?.fill(0);
        }
      },
    };
  }

  return {
    seal,
    /** A throwaway pair. Where WebCrypto has X-Wing the private key can't be read out. */
    async createRecipient(): Promise<SealRecipient> {
      const pair = await kem.generate(false);
      return recipient(pair.publicKey, pair.privateKey);
    },
    /** A pair to keep: the seed is the private key, for the caller to store wrapped. */
    async generateSealingKey(): Promise<{ publicKey: Uint8Array; seed: Uint8Array }> {
      const pair = await kem.generate(true);
      return { publicKey: pair.publicKey, seed: await kem.exportSeed(pair.privateKey) };
    },
    async recipientFromSeed(seed: Uint8Array): Promise<SealRecipient> {
      const pair = await kem.fromSeed(seed);
      return recipient(pair.publicKey, pair.privateKey);
    },
  };
}

async function sealer() {
  return sealerFor(await loadXWing());
}

/** Seals `plaintext` so only the holder of the private key for `publicKey` opens it, and only for `purpose`. */
export async function seal(publicKey: Uint8Array, purpose: SealPurpose, plaintext: Uint8Array): Promise<SealedBox> {
  return (await sealer()).seal(publicKey, purpose, plaintext);
}

export async function createRecipient(): Promise<SealRecipient> {
  return (await sealer()).createRecipient();
}

export async function generateSealingKey(): Promise<{ publicKey: Uint8Array; seed: Uint8Array }> {
  return (await sealer()).generateSealingKey();
}

export async function recipientFromSeed(seed: Uint8Array): Promise<SealRecipient> {
  return (await sealer()).recipientFromSeed(seed);
}

export { nobleRequestedAt } from './xwing';

/** Decides native or noble and loads noble where needed, so the first seal waits for nothing. */
export async function warmUp(): Promise<void> {
  await (await loadXWing()).generate(false);
}

/** JSON in, JSON out: what both uses in the webmail seal. */
export async function sealJson(publicKey: Uint8Array, purpose: SealPurpose, value: unknown): Promise<SealedBox> {
  return seal(publicKey, purpose, utf8(JSON.stringify(value)));
}

export async function openJson<T>(recipient: SealRecipient, box: SealedBox, purpose: SealPurpose): Promise<T> {
  return JSON.parse(new TextDecoder().decode(await recipient.open(box, purpose))) as T;
}
