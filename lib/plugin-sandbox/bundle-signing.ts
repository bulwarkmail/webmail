// Client-side verification of plugin bundle signatures.
//
// The loader fetches the host's public keys from `/api/plugin-signing-pubkey`:
//
//   { algorithm: 'ed25519', publicKey, keys: [ { alg: 'mldsa65-ed25519', publicKey } ] }
//
// Each `/api/admin/plugins/[id]/bundle` response carries the Ed25519
// signature of the code in `X-Bundle-Signature`; the hybrid one (ML-DSA-65
// and Ed25519, both must hold, lib/pqc/signature.ts) comes from the bundle's
// signature route and covers a statement of the plugin's id, version, tier,
// permissions and bundle hash (bundle-statement.ts). Before evaluating a
// bundle the loader verifies it; a mismatch refuses the load.
//
// The rule: when the key document lists any key in `keys` (or `keys` is not a
// list), only a hybrid signature counts, and its statement must name the
// plugin, version, tier and permissions the client loads and the bundle's
// hash. Ed25519 alone counts only from a server whose key document lists no
// hybrid key (an older server, or a read-only config without the hybrid key).
// Someone who can write the bundle store can't change the key document, so
// this is no way around the hybrid key for them. An algorithm id this version
// doesn't know is never read as Ed25519.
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
//
// A build can pin the keys (pinned-signing-keys.ts). The key document then
// counts only when the keys it gives are pinned; otherwise getPluginSigningKeys
// throws SigningKeyNotPinnedError and no managed bundle verifies.

import { apiFetch } from '@/lib/browser-navigation';
import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { fromBase64, utf8 } from '@/lib/pqc/bytes';
import type { BundleSignature } from './protocol';
import { parseStatement, sha256Hex, statementMismatch, type ExpectedPlugin } from './bundle-statement';
import { errorMessage } from '@/lib/error-message';
import { keyDocumentProblem, pinnedSigningKeys } from './pinned-signing-keys';

const ED25519_PUBLIC_KEY_LENGTH = 32;

/** The host's keys as the key document gives them. */
interface PluginSigningKeys {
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

/** The key document could not be had: the server answered with an error, or not at all. */
class PluginSigningKeysUnavailableError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PluginSigningKeysUnavailableError';
  }
}

/**
 * The build pins its signing keys and the server's key document gives others
 * (pinned-signing-keys.ts). Told apart by name, like ShapeUncheckedError.
 */
class SigningKeyNotPinnedError extends PluginSigningKeysUnavailableError {
  constructor(message: string) {
    super(message);
    this.name = 'SigningKeyNotPinnedError';
  }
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

/** Reads a key document. A document with no usable key at all counts as broken (throws). */
async function parseKeyDocument(data: unknown): Promise<PluginSigningKeys> {
  if (!data || typeof data !== 'object') throw new PluginSigningKeysUnavailableError('The server\'s plugin signing keys are unreadable');
  const doc = data as { algorithm?: unknown; publicKey?: unknown; keys?: unknown };
  let ed25519: Uint8Array | null = null;
  if (doc.algorithm === ALG_ED25519) {
    const raw = decode(doc.publicKey);
    if (raw && raw.length === ED25519_PUBLIC_KEY_LENGTH) ed25519 = raw;
  }
  // `keys` present but not a list: broken, held to the hybrid rule like a broken key.
  const listed: unknown[] = Array.isArray(doc.keys) ? doc.keys : doc.keys === undefined ? [] : [doc.keys];
  let hybrid: Uint8Array | null = null;
  for (const entry of listed) {
    const { alg, publicKey } = (entry ?? {}) as { alg?: unknown; publicKey?: unknown };
    if (alg !== ALG_MLDSA65_ED25519) continue;
    const raw = decode(publicKey);
    if (raw && (await (await pqcSignature()).isAcceptableCompositePublicKey(raw))) hybrid = raw;
  }
  const hybridRequired = listed.length > 0;
  if (!ed25519 && !hybridRequired) throw new PluginSigningKeysUnavailableError('The server\'s plugin signing key is unreadable');
  return { ed25519, hybrid, hybridRequired };
}

async function fetchServerKeys(): Promise<PluginSigningKeys | null> {
  let res: Response;
  try {
    res = await apiFetch('/api/plugin-signing-pubkey', { credentials: 'same-origin' });
  } catch (err) {
    throw new PluginSigningKeysUnavailableError(`Could not get the server's plugin signing keys: ${errorMessage(err)}`, { cause: err });
  }
  // A server that signs nothing has no key document.
  if (res.status === 404) return null;
  if (!res.ok) {
    const body = await res.json().catch(() => null) as { error?: unknown } | null;
    const reason = typeof body?.error === 'string' ? body.error.slice(0, 300) : `HTTP ${res.status}`;
    throw new PluginSigningKeysUnavailableError(`The server's plugin signing keys are unavailable: ${reason}`);
  }
  return parseKeyDocument(await res.json().catch(() => null));
}

async function fetchKeys(): Promise<PluginSigningKeys | null> {
  const keys = await fetchServerKeys();
  const pin = pinnedSigningKeys();
  const problem = pin && keyDocumentProblem(keys, pin);
  if (problem) throw new SigningKeyNotPinnedError(`Refusing the server's plugin signing keys: ${problem}`);
  return keys;
}

/**
 * The host's keys; null when the server has no key document (it signs
 * nothing). Throws PluginSigningKeysUnavailableError when the document can't
 * be had, and SigningKeyNotPinnedError when the build pins other keys; that is
 * tried again on the next call. Cached for the page.
 */
export function getPluginSigningKeys(): Promise<PluginSigningKeys | null> {
  keysPromise ??= fetchKeys().catch((err: unknown) => {
    keysPromise = null;
    throw err;
  });
  return keysPromise;
}

/** Force a refresh on next access (e.g. after key rotation). */
export function invalidatePluginSigningKeyCache(): void {
  keysPromise = null;
}

/** The problems hybridSignatureFor names, for callers that tell them apart. */
export const NO_HYBRID_SIGNATURE = 'it has no ML-DSA-65 signature';
export const SIGNATURE_DOES_NOT_VERIFY = 'its signature does not verify';

/** Hybrid signatures that verified on this page, per key, by statement and signature: a sync checks them every start. */
const verifiedHybrid = new WeakMap<Uint8Array, Set<string>>();

/**
 * The hybrid signature among `signatures` that verifies under the server's
 * hybrid key and whose statement names `expected` and `bundleHash`, or why
 * there is none. Only for a server whose key document lists a hybrid key.
 */
async function hybridSignatureFor(
  keys: PluginSigningKeys,
  signatures: BundleSignature[],
  expected: ExpectedPlugin,
  bundleHash: string,
): Promise<{ signature: BundleSignature } | { problem: string }> {
  if (!keys.hybrid) return { problem: 'the server\'s ML-DSA-65 key is unreadable' };
  const given = signatures.find((s) => s.alg === ALG_MLDSA65_ED25519);
  const signature = decode(given?.signature);
  const statement = parseStatement(given?.statement);
  if (!given || !signature || !statement) return { problem: NO_HYBRID_SIGNATURE };
  const seen = `${given.statement}\n${given.signature}`;
  const verified = verifiedHybrid.get(keys.hybrid) ?? new Set<string>();
  if (!verified.has(seen)) {
    const { verifyComposite } = await pqcSignature();
    if (!(await verifyComposite(keys.hybrid, utf8(given.statement!), signature, SIGNATURE_CONTEXTS.pluginBundle))) return { problem: SIGNATURE_DOES_NOT_VERIFY };
    verified.add(seen);
    verifiedHybrid.set(keys.hybrid, verified);
  }
  const mismatch = statementMismatch(statement, expected, bundleHash);
  return mismatch ? { problem: mismatch } : { signature: { alg: given.alg, signature: given.signature, statement: given.statement } };
}

/**
 * For a bundle this browser already has, by its hash: the hybrid signature
 * that names the plugin as `expected` describes it, or why there is none.
 * `{ unsigned: true }` when the server lists no hybrid key: then nothing
 * signs the plugin's shape (an Ed25519 signature covers the code only).
 * Never throws; a key document that can't be had is a problem.
 */
export async function shapeSignature(
  signatures: BundleSignature[],
  expected: ExpectedPlugin,
  bundleHash: string,
): Promise<{ signature: BundleSignature } | { problem: string } | { unsigned: true } | { unavailable: string }> {
  try {
    const keys = await getPluginSigningKeys();
    if (!keys || !keys.hybridRequired) return { unsigned: true };
    return await hybridSignatureFor(keys, signatures, expected, bundleHash);
  } catch (err) {
    // The check itself failed (the key document, a code chunk gone after a deploy, the
    // verification code): that says nothing about the plugin.
    return { unavailable: errorMessage(err) };
  }
}

/**
 * Why `code` is not what the server signed for `expected`, by the rule at the
 * top, or null when it is. Never throws.
 */
export async function signatureProblem(code: string, signatures: BundleSignature[], expected: ExpectedPlugin): Promise<string | null> {
  try {
    const keys = await getPluginSigningKeys();
    if (!keys) return 'the server has no signing key';
    const { verifyEd25519Strict } = await pqcSignature();
    if (keys.hybridRequired) {
      const found = await hybridSignatureFor(keys, signatures, expected, await sha256Hex(code));
      return 'problem' in found ? found.problem : null;
    }
    const signature = decode(signatures.find((s) => s.alg === ALG_ED25519)?.signature);
    if (!keys.ed25519 || !signature) return 'it has no signature';
    return (await verifyEd25519Strict(keys.ed25519, utf8(code), signature)) ? null : 'its signature does not verify';
  } catch (err) {
    return err instanceof PluginSigningKeysUnavailableError ? err.message : 'its signature could not be checked';
  }
}

/** Whether `code` is what the server signed for `expected`. Never throws. */
export async function verifySignature(code: string, signatures: BundleSignature[], expected: ExpectedPlugin): Promise<boolean> {
  return (await signatureProblem(code, signatures, expected)) === null;
}
