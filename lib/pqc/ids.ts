/**
 * Algorithm identifiers written into every sealed value and signature, so a
 * reader never has to guess the scheme from the shape of the data. Small and
 * free of crypto code: modules on the boot path may import it.
 *
 * | Id                | Meaning                                                     |
 * |-------------------|-------------------------------------------------------------|
 * | `ed25519`         | Ed25519 alone. Read only, where old data must still verify  |
 * | `p256-aesgcm`     | ECDH P-256 straight into AES-256-GCM. Read only             |
 * | `mldsa65-ed25519` | RFC 10073 composite: ML-DSA-65 and Ed25519, both must hold  |
 * | `xwing`           | X-Wing KEM (ML-KEM-768 + X25519), then HKDF and AES-256-GCM  |
 */

export const ALG_ED25519 = 'ed25519';
export const ALG_P256_AESGCM = 'p256-aesgcm';
export const ALG_MLDSA65_ED25519 = 'mldsa65-ed25519';
export const ALG_XWING = 'xwing';

export type SignatureAlg = typeof ALG_ED25519 | typeof ALG_MLDSA65_ED25519;

/**
 * What a composite signature is for, passed as RFC 10073's ctx (UTF-8). Every signature names
 * one, so a signature made for one use never verifies for another. A new use gets a new string,
 * a changed document format a new version; the bytes of these never change.
 */
export const SIGNATURE_CONTEXTS = {
  directoryKeyring: 'bulwark-directory-keyring-v1',
  directoryRelease: 'bulwark-directory-release-v1',
  pluginBundle: 'bulwark-plugin-bundle-v1',
  privilegedFrameBundle: 'bulwark-privileged-frame-bundle-v1',
  licence: 'bulwark-licence-v1',
  desktopUpdateManifest: 'bulwark-desktop-update-manifest-v1',
} as const;

export type SignatureContext = (typeof SIGNATURE_CONTEXTS)[keyof typeof SIGNATURE_CONTEXTS];

const KNOWN_CONTEXTS: ReadonlySet<string> = new Set(Object.values(SIGNATURE_CONTEXTS));

export function isSignatureContext(value: unknown): value is SignatureContext {
  return typeof value === 'string' && KNOWN_CONTEXTS.has(value);
}

export type SealAlg = typeof ALG_P256_AESGCM | typeof ALG_XWING;

/** Version of the sealed format below. Version 1 had no version field. */
export const SEAL_VERSION = 2;

/**
 * A value sealed to an X-Wing public key. `ct` is the KEM ciphertext, `iv` and
 * `data` the AES-256-GCM nonce and ciphertext with its tag, all base64.
 */
export interface SealedBox {
  v: typeof SEAL_VERSION;
  alg: typeof ALG_XWING;
  ct: string;
  iv: string;
  data: string;
}

/** A public key offered for sealing, next to an older one the other side may know instead. */
export interface SealKeyOffer {
  alg: typeof ALG_XWING;
  /** The 1216-byte X-Wing encapsulation key, base64. */
  publicKey: string;
}

/**
 * A value this version knows: decided on `v` and `alg` alone. A known value that lacks a member or
 * has one of the wrong type or length is a failed open, not an unknown format. Readers ignore
 * members they don't know.
 */
export function isKnownSealFormat(value: unknown): boolean {
  if (!value || typeof value !== 'object') return false;
  const box = value as Record<string, unknown>;
  return box.v === SEAL_VERSION && box.alg === ALG_XWING;
}

/** A known value with all its members present as text. */
export function isSealedBox(value: unknown): value is SealedBox {
  if (!isKnownSealFormat(value)) return false;
  const box = value as Record<string, unknown>;
  return typeof box.ct === 'string' && typeof box.iv === 'string' && typeof box.data === 'string';
}
