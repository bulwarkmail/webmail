// Client-side verification of plugin bundle signatures.
//
// On boot the loader fetches the host's public keys from
// `/api/plugin-signing-pubkey`:
//
//   { algorithm: 'ed25519', publicKey, keys: [ { alg: 'mldsa65-ed25519', publicKey } ] }
//
// Each `/api/admin/plugins/[id]/bundle` response carries the Ed25519
// signature in `X-Bundle-Signature`; the hybrid one (ML-DSA-65 and Ed25519,
// both must hold, lib/pqc/signature.ts) comes from the bundle's signature
// route. Before evaluating a bundle the loader verifies it; a mismatch
// refuses the load.
//
// The rule: when the key document lists a hybrid key, only a hybrid
// signature counts. Ed25519 alone counts only from a server whose key
// document lists none (an older server, or a read-only config without the
// hybrid key). Someone who can write the bundle store can't change the key
// document, so this is no way around the hybrid key for them. An algorithm id
// this version doesn't know is never read as Ed25519.
//
// User-installed plugins (uploaded via the file picker, no server hop) have
// no signature - verification is skipped for those, since the user is
// installing their own code. Verification kicks in for server-managed
// bundles only (the `managed: true` flag on `InstalledPlugin`).
//
// Verification runs in lib/pqc, loaded on demand: WebCrypto where the browser
// has ML-DSA, @noble/post-quantum where it has none, and the Ed25519 halves
// under one strict rule everywhere. It works without `crypto.subtle` too
// (plain http on a LAN or Tailscale host, #636), so a bundle is still only
// ever loaded after a successful verification.

import { apiFetch } from '@/lib/browser-navigation';
import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { fromBase64, utf8 } from '@/lib/pqc/bytes';
import type { BundleSignature } from './protocol';

const ED25519_PUBLIC_KEY_LENGTH = 32;

/** The host's keys as the key document gives them. */
export interface PluginSigningKeys {
  /** Raw 32-byte Ed25519 key, or null. */
  ed25519: Uint8Array | null;
  /** The hybrid key (1984 bytes), or null. */
  hybrid: Uint8Array | null;
  /**
   * The document lists keys beyond Ed25519. Then only a hybrid signature
   * counts, also when the listed key is unusable or of an unknown algorithm.
   */
  hybridRequired: boolean;
}

let keysPromise: Promise<PluginSigningKeys | null> | null = null;

const pqcSignature = () => import('@/lib/pqc/signature');

function decode(value: unknown): Uint8Array | null {
  if (typeof value !== 'string') return null;
  try {
    return fromBase64(value);
  } catch {
    return null;
  }
}

/** Reads a key document. Exported for the tests. */
export async function parseKeyDocument(data: unknown): Promise<PluginSigningKeys | null> {
  if (!data || typeof data !== 'object') return null;
  const doc = data as { algorithm?: unknown; publicKey?: unknown; keys?: unknown };
  let ed25519: Uint8Array | null = null;
  if (doc.algorithm === ALG_ED25519) {
    const raw = decode(doc.publicKey);
    if (raw && raw.length === ED25519_PUBLIC_KEY_LENGTH) ed25519 = raw;
  }
  const listed = Array.isArray(doc.keys) ? doc.keys : [];
  let hybrid: Uint8Array | null = null;
  for (const entry of listed) {
    const { alg, publicKey } = (entry ?? {}) as { alg?: unknown; publicKey?: unknown };
    if (alg !== ALG_MLDSA65_ED25519) continue;
    const raw = decode(publicKey);
    if (raw && (await (await pqcSignature()).isAcceptableCompositePublicKey(raw))) hybrid = raw;
  }
  const hybridRequired = listed.length > 0;
  if (!ed25519 && !hybridRequired) return null;
  return { ed25519, hybrid, hybridRequired };
}

async function fetchKeys(): Promise<PluginSigningKeys | null> {
  try {
    const res = await apiFetch('/api/plugin-signing-pubkey', { credentials: 'same-origin' });
    if (!res.ok) return null;
    return await parseKeyDocument(await res.json());
  } catch (err) {
    console.warn('[plugin-signing] could not fetch the public keys', err);
    return null;
  }
}

/** The host's keys, or `null` when unavailable. Cached for the page; a failed fetch is tried again. */
export function getPluginSigningKeys(): Promise<PluginSigningKeys | null> {
  keysPromise ??= fetchKeys().then((keys) => {
    if (!keys) keysPromise = null;
    return keys;
  });
  return keysPromise;
}

/** Force a refresh on next access (e.g. after key rotation). */
export function invalidatePluginSigningKeyCache(): void {
  keysPromise = null;
}

/**
 * Verify a bundle against the signatures the server gave for it, by the rule
 * at the top. Returns false on any failure (no keys, no signature that counts,
 * bad encoding, mismatch). Never throws.
 */
export async function verifySignature(code: string, signatures: BundleSignature[]): Promise<boolean> {
  try {
    const keys = await getPluginSigningKeys();
    if (!keys) return false;
    const { verifyComposite, verifyEd25519Strict } = await pqcSignature();
    if (keys.hybridRequired) {
      const signature = decode(signatures.find((s) => s.alg === ALG_MLDSA65_ED25519)?.signature);
      if (!keys.hybrid || !signature) return false;
      return await verifyComposite(keys.hybrid, utf8(code), signature, SIGNATURE_CONTEXTS.pluginBundle);
    }
    const signature = decode(signatures.find((s) => s.alg === ALG_ED25519)?.signature);
    if (!keys.ed25519 || !signature) return false;
    return await verifyEd25519Strict(keys.ed25519, utf8(code), signature);
  } catch (err) {
    console.error('[plugin-signing] bundle verification failed to run', err);
    return false;
  }
}
