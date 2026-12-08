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
import { getPluginSigningKeys, NO_HYBRID_SIGNATURE, SIGNATURE_DOES_NOT_VERIFY, shapeSignature, signatureProblem } from './bundle-signing';
import { FRAME_SIGNATURE_HEADER, type BundleSignature } from './protocol';
import type { ExpectedPlugin } from './bundle-statement';
import { errorMessage } from '@/lib/error-message';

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
    !!entry && typeof entry.alg === 'string' && typeof entry.signature === 'string'
    && (entry.statement === undefined || typeof entry.statement === 'string'));
}

/**
 * The signature document. Null where the server has none (404: a version
 * without hybrid signatures); throws with the server's reason on any other
 * failure.
 */
async function fetchSignatureDocument(pluginId: string, bundleHash?: string | null): Promise<SignatureDocument | null> {
  const res = await apiFetch(signatureUrl(pluginId, bundleHash), { credentials: 'same-origin' });
  if (res.status === 404) return null;
  const body = await res.json().catch(() => null) as { signatures?: unknown; frameSignatures?: unknown; error?: unknown } | null;
  if (!res.ok) throw new Error(typeof body?.error === 'string' ? body.error.slice(0, 300) : `HTTP ${res.status}`);
  // A 200 that isn't the document (a proxy's HTML page after a redirect, an empty object):
  // the document couldn't be had, which says nothing about the plugin.
  if (!body || typeof body !== 'object' || Array.isArray(body) || !Array.isArray(body.signatures)
    || (body.frameSignatures !== undefined && !Array.isArray(body.frameSignatures))) {
    throw new Error('the server answered with something other than the signature document');
  }
  return { signatures: signatureList(body.signatures), frameSignatures: signatureList(body.frameSignatures) };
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
    const reason = errorMessage(err);
    throw new Error(`Could not get the signature of the bundle for plugin "${pluginId}": ${reason}`, { cause: err });
  }
  if (signatures.length === 0) {
    throw new Error(`The server gave no signature for the bundle of privileged plugin "${pluginId}"`);
  }
  return signatures;
}

/** A managed plugin as the client knows it from the server's registry. */
export interface ManagedBundleRef extends ExpectedPlugin {
  bundleHash?: string | null;
}

/**
 * checkManagedShape couldn't run: the key or signature document can't be had,
 * or the check itself failed. `state`: `key-gone` when the plugin was verified
 * under a hybrid key the server no longer lists; `key-changed` when the server
 * lists another hybrid key and has no signature under it for this plugin yet
 * (a key rotation before the plugins are signed again); `key-not-pinned`
 * when the build pins its signing keys and the server gives others
 * (pinned-signing-keys.ts). Told apart by name, not instanceof (one class per
 * bundle copy).
 */
export type UncheckedState = 'unchecked' | 'key-gone' | 'key-changed' | 'key-not-pinned';

export class ShapeUncheckedError extends Error {
  constructor(message: string, readonly state: UncheckedState = 'unchecked', options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'ShapeUncheckedError';
  }
}

/** Hybrid signatures a download just verified, by plugin id and bundle hash, for checkManagedShape. */
const verifiedAtDownload = new Map<string, BundleSignature>();
const downloadKey = (pluginId: string, bundleHash: string | null | undefined) => `${pluginId}\n${bundleHash ?? ''}`;

/**
 * What a server plugin may do, as its signature says, for a bundle this
 * browser has (its hash is `plugin.bundleHash`). On a server that lists a
 * hybrid key, a plugin's tier, permissions, origins, API paths and
 * credentials come from its verified statement and from nowhere else:
 *
 * - verified: a hybrid signature whose statement names `plugin` as the
 *   server lists it now. `known` (what this browser verified before) and the
 *   signature a download just verified are tried first; otherwise the
 *   signature document is fetched again.
 * - refused: no signature covers what the server lists now. The browser
 *   keeps what it verified before and doesn't run the plugin.
 * - unsigned: the server lists no hybrid key (an Ed25519-only server, or one
 *   that signs nothing) and this browser never verified the plugin under
 *   one. Nothing signs the shape; the list's word is all there is, as before.
 *
 * Throws ShapeUncheckedError when the check can't run: a key or signature
 * document that can't be had, an error in the check, or a server that no
 * longer lists the hybrid key `known` was verified under (a key document
 * answering 404 or listing Ed25519 alone is then unavailable, never
 * "unsigned": a plugin once held to a statement stays held to it).
 */
export type ShapeCheck =
  | { kind: 'verified'; signature: BundleSignature }
  | { kind: 'refused'; reason: string }
  | { kind: 'unsigned' };

export async function checkManagedShape(plugin: ManagedBundleRef, known?: BundleSignature | null): Promise<ShapeCheck> {
  let keys;
  try {
    keys = await getPluginSigningKeys();
  } catch (err) {
    const notPinned = (err as { name?: unknown } | null)?.name === 'SigningKeyNotPinnedError';
    throw new ShapeUncheckedError(errorMessage(err), notPinned ? 'key-not-pinned' : 'unchecked', { cause: err });
  }
  if (!keys || !keys.hybridRequired) {
    if (known) throw new ShapeUncheckedError('the server no longer lists the hybrid signing key this plugin was verified under', 'key-gone');
    return { kind: 'unsigned' };
  }
  if (!plugin.bundleHash) return { kind: 'refused', reason: 'the server lists no hash for its code' };
  // The download's signature is used once, by the check that follows it.
  const fromDownload = verifiedAtDownload.get(downloadKey(plugin.id, plugin.bundleHash));
  verifiedAtDownload.delete(downloadKey(plugin.id, plugin.bundleHash));
  // The kept signature no longer verifies at all: made under a key the server doesn't use now.
  let keptUnderOtherKey = false;
  for (const candidate of [known, fromDownload]) {
    if (!candidate) continue;
    const found = await shapeSignature([candidate], plugin, plugin.bundleHash);
    if ('signature' in found) return { kind: 'verified', signature: found.signature };
    if ('unavailable' in found) throw new ShapeUncheckedError(found.unavailable);
    if (candidate === known && 'problem' in found && found.problem === SIGNATURE_DOES_NOT_VERIFY) keptUnderOtherKey = true;
  }
  let doc;
  try {
    doc = await fetchSignatureDocument(plugin.id, plugin.bundleHash);
  } catch (err) {
    throw new ShapeUncheckedError(errorMessage(err), 'unchecked', { cause: err });
  }
  const found = await shapeSignature(doc?.signatures ?? [], plugin, plugin.bundleHash);
  if ('signature' in found) return { kind: 'verified', signature: found.signature };
  if ('unavailable' in found) throw new ShapeUncheckedError(found.unavailable);
  if ('unsigned' in found) return { kind: 'unsigned' };
  // A rotation the server hasn't signed this plugin under yet: the kept signature doesn't verify
  // under the current key, and the server has none that does. A signature that verifies but
  // names something else stays a refusal, so this can't hide one.
  if (keptUnderOtherKey && (found.problem === SIGNATURE_DOES_NOT_VERIFY || found.problem === NO_HYBRID_SIGNATURE)) {
    throw new ShapeUncheckedError('the server\'s signing key changed and this plugin is not signed under the new key yet', 'key-changed');
  }
  return { kind: 'refused', reason: found.problem };
}

/**
 * Fetch a managed bundle and verify its signature (bundle-signing.ts).
 * Resolves with the bundle source; rejects with a user-readable reason on any
 * failure.
 *
 * A server with a key document signs every bundle: one without a signature
 * that counts is refused, whatever the plugin's tier. Only a server with no
 * key document at all (it signs nothing) still gets an unsigned bundle loaded,
 * and only for a plugin that isn't privileged.
 *
 * SHA-256 verification against the registry hash is left to the caller
 * (`verifyBundle`): the store deliberately keeps a mismatching bundle so the
 * load-time error shows up on the plugin card instead of the plugin silently
 * vanishing from the list.
 */
export async function downloadManagedBundle(plugin: ManagedBundleRef): Promise<string> {
  const pluginId = plugin.id;
  const refuse = (reason: string, cause?: unknown) => new Error(`Refusing the bundle for plugin "${pluginId}": ${reason}`, { cause });
  let keys;
  try {
    keys = await getPluginSigningKeys();
  } catch (err) {
    throw refuse(errorMessage(err), err);
  }
  // The signature document is asked for beside the bundle, not after it.
  const document = keys?.hybridRequired
    ? fetchSignatureDocument(pluginId, plugin.bundleHash).then((doc) => ({ doc }), (err: unknown) => ({ err }))
    : null;

  const download = async (cache?: RequestCache): Promise<{ code: string; header: string | null }> => {
    let res: Response;
    try {
      const url = bundleUrl(pluginId, plugin.bundleHash);
      res = await (cache ? apiFetch(url, { cache }) : apiFetch(url));
    } catch (err) {
      const reason = errorMessage(err);
      throw new Error(`Could not download the bundle for plugin "${pluginId}": ${reason}`, { cause: err });
    }
    if (!res.ok) {
      throw new Error(`Could not download the bundle for plugin "${pluginId}" (HTTP ${res.status})`);
    }
    const code = await res.text();
    if (!code) {
      throw new Error(`Server returned an empty bundle for plugin "${pluginId}"`);
    }
    return { code, header: res.headers.get('X-Bundle-Signature') };
  };

  let { code, header } = await download();
  if (!keys && !header) {
    // A server that signs nothing. A privileged plugin runs with full access
    // to the app; it only loads with a signature.
    if (plugin.tier === 'privileged') throw refuse('it is not signed');
    console.warn(`[plugin-bundle] Bundle for "${pluginId}" has no signature and the server signs nothing; loading without it`);
    return code;
  }
  const hybrid: BundleSignature[] = [];
  if (document) {
    const result = await document;
    if ('err' in result) throw refuse(`could not get its signatures (${errorMessage(result.err)})`);
    if (result.doc) hybrid.push(...result.doc.signatures.filter((s) => s.alg !== ALG_ED25519));
  }
  const signaturesWith = (ed25519: string | null): BundleSignature[] => [
    ...(ed25519 ? [{ alg: ALG_ED25519, signature: ed25519 }] : []),
    ...hybrid,
  ];
  let signatures = signaturesWith(header);
  if (signatures.length === 0) throw refuse('it is not signed; the administrator can install it again');
  let problem = await signatureProblem(code, signatures, plugin);
  if (problem) {
    // The browser may keep a bundle for a year (its URL names its hash); its
    // Ed25519 header is the one of that day. Asked once more past the cache
    // before it counts, so a server that changed its keys since isn't refused.
    ({ code, header } = await download('reload'));
    signatures = signaturesWith(header);
    problem = signatures.length === 0 ? 'it is not signed' : await signatureProblem(code, signatures, plugin);
  }
  if (problem) throw refuse(`signature verification failed: ${problem}`);
  const verifiedHybrid = keys?.hybridRequired ? signatures.find((s) => s.alg !== ALG_ED25519) : undefined;
  if (verifiedHybrid) verifiedAtDownload.set(downloadKey(pluginId, plugin.bundleHash), verifiedHybrid);
  return code;
}
