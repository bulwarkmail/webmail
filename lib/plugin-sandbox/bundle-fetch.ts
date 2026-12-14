// Download path for server-managed plugin bundles.
//
// Used by the plugin store when it syncs the server registry into IndexedDB,
// and by the sandbox loader when a plugin record exists but its bundle does
// not. Records travel with the server registry (every user gets them), the
// bundle bytes only ever lived in the browser that ran the sync - so a second
// browser or profile, a private window, cleared site data or an evicted
// IndexedDB used to strand the plugin on "No bundle in storage" with no way
// for a regular user to repair it (#636). The bundle endpoint needs no admin
// session, so any logged-in user can refill their own cache from here.

import { apiFetch } from '@/lib/browser-navigation';
import { ALG_ED25519 } from '@/lib/pqc/ids';
import { getPluginSigningKeys, verifySignature } from './bundle-signing';
import { FRAME_SIGNATURE_HEADER, type BundleSignature } from './protocol';

export function bundleUrl(pluginId: string, bundleHash?: string | null): string {
  // Append the hash as a query string so any intermediary HTTP cache
  // (browser, service worker, CDN) treats each version as a distinct URL.
  const suffix = bundleHash ? `?v=${encodeURIComponent(bundleHash)}` : '';
  return `/api/admin/plugins/${encodeURIComponent(pluginId)}/bundle${suffix}`;
}

/** The bundle's signature document (app/api/admin/plugins/[id]/bundle/signature). */
export function signatureUrl(pluginId: string, bundleHash?: string | null): string {
  const suffix = bundleHash ? `?v=${encodeURIComponent(bundleHash)}` : '';
  return `/api/admin/plugins/${encodeURIComponent(pluginId)}/bundle/signature${suffix}`;
}

interface SignatureDocument {
  signatures: BundleSignature[];
  frameSignatures: BundleSignature[];
}

function signatureList(value: unknown): BundleSignature[] {
  if (!Array.isArray(value)) return [];
  return value.filter((entry): entry is BundleSignature =>
    !!entry && typeof entry.alg === 'string' && typeof entry.signature === 'string');
}

/** The signature document, or null where the server has none (a version without hybrid signatures). */
async function fetchSignatureDocument(pluginId: string, bundleHash?: string | null): Promise<SignatureDocument | null> {
  const res = await apiFetch(signatureUrl(pluginId, bundleHash), { credentials: 'same-origin' });
  if (!res.ok) return null;
  const body = await res.json() as { signatures?: unknown; frameSignatures?: unknown } | null;
  return { signatures: signatureList(body?.signatures), frameSignatures: signatureList(body?.frameSignatures) };
}

/**
 * The server's signatures of a privileged bundle for a frame on the plugin
 * origin (protocol.ts), one per algorithm. The frame checks them; this page
 * only carries them. They come from the signature document; a server without
 * one gives its Ed25519 signature in a header of the bundle, asked with HEAD,
 * so a bundle already in the browser's cache is not downloaded again for it.
 */
export async function fetchFrameSignatures(pluginId: string, bundleHash?: string | null): Promise<BundleSignature[]> {
  let signatures: BundleSignature[] = [];
  try {
    const doc = await fetchSignatureDocument(pluginId, bundleHash);
    if (doc) {
      signatures = doc.frameSignatures;
    } else {
      const res = await apiFetch(bundleUrl(pluginId, bundleHash), { method: 'HEAD' });
      const signature = res.ok ? res.headers.get(FRAME_SIGNATURE_HEADER) : null;
      if (signature) signatures = [{ alg: ALG_ED25519, signature }];
    }
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not get the signature of the bundle for plugin "${pluginId}": ${reason}`);
  }
  if (signatures.length === 0) {
    throw new Error(`The server gave no signature for the bundle of privileged plugin "${pluginId}"`);
  }
  return signatures;
}

/**
 * The Ed25519 signature from the header, plus the signature document's where
 * the key document asks for a hybrid signature. A document that can't be
 * fetched leaves the header alone, which the hybrid rule then refuses.
 */
async function bundleSignatures(pluginId: string, bundleHash: string | null | undefined, header: string | null): Promise<BundleSignature[]> {
  const signatures: BundleSignature[] = header ? [{ alg: ALG_ED25519, signature: header }] : [];
  const keys = await getPluginSigningKeys();
  if (!keys?.hybridRequired) return signatures;
  try {
    const doc = await fetchSignatureDocument(pluginId, bundleHash);
    if (doc) signatures.push(...doc.signatures.filter((s) => s.alg !== ALG_ED25519));
  } catch (err) {
    console.warn(`[plugin-bundle] Could not get the signatures of the bundle for "${pluginId}"`, err);
  }
  return signatures;
}

/**
 * Fetch a managed bundle and verify its signature (bundle-signing.ts).
 * Resolves with the bundle source; rejects with a user-readable reason on any
 * failure.
 *
 * SHA-256 verification against the registry hash is left to the caller
 * (`verifyBundle`): the store deliberately keeps a mismatching bundle so the
 * load-time error shows up on the plugin card instead of the plugin silently
 * vanishing from the list.
 */
export async function downloadManagedBundle(
  pluginId: string,
  bundleHash?: string | null,
  opts: { requireSignature?: boolean } = {},
): Promise<string> {
  let res: Response;
  try {
    res = await apiFetch(bundleUrl(pluginId, bundleHash));
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    throw new Error(`Could not download the bundle for plugin "${pluginId}": ${reason}`);
  }
  if (!res.ok) {
    throw new Error(`Could not download the bundle for plugin "${pluginId}" (HTTP ${res.status})`);
  }
  const code = await res.text();
  if (!code) {
    throw new Error(`Server returned an empty bundle for plugin "${pluginId}"`);
  }

  // Signature verification. Present on every server-managed bundle since the
  // signing module is server-side; refuse a bundle that fails verification.
  // If there is none (older server / dev build with signing disabled) we log
  // and allow - the SHA-256 hash check at load time still catches transport
  // corruption.
  const signatures = await bundleSignatures(pluginId, bundleHash, res.headers.get('X-Bundle-Signature'));
  if (signatures.length > 0) {
    const ok = await verifySignature(code, signatures);
    if (!ok) {
      throw new Error(`Refusing the bundle for plugin "${pluginId}": signature verification failed`);
    }
  } else if (opts.requireSignature) {
    // A privileged plugin runs with full access to the app; it only loads
    // with a signature made when the admin installed it.
    throw new Error(`Refusing the bundle for plugin "${pluginId}": it is not signed`);
  } else {
    console.warn(`[plugin-bundle] Bundle for "${pluginId}" has no signature; loading without it`);
  }
  return code;
}
