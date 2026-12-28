// Checks the extension directory's signature on a marketplace bundle before
// it is installed.
//
// The directory signs a release statement for every approved bundle with an
// online key, and lists its online keys in a keyring signed by an offline
// root key. The root keys are pinned here for the official directory; a
// self-hosted directory configures its own (extensionDirectoryRootKeys).
// Rotating the online key needs no webmail release; only a new root key does.
//
// Two schemes, never mixed:
//
// - Ed25519 (v1): keyring at /api/v2/keys, the statement and signature in the
//   bundle's X-Bundle-Statement, X-Bundle-Signature and X-Bundle-Signature-Key
//   headers.
// - mldsa65-ed25519 (v2, lib/pqc): ML-DSA-65 and Ed25519 together, both must
//   verify. Keyring v2 at /api/v3/keys, and a signature document per release
//   at /api/v3/bundles/<slug>/<version>/signature (4.5 KB of signature doesn't
//   fit a response header behind common proxies).
//
// Which one a directory is held to follows from its root keys (rootKeysFor):
// a directory with a hybrid root is checked only with v2, so a stripped or
// downgraded answer fails instead of falling back to Ed25519. The official
// directory is held to v2 as soon as a hybrid root is pinned below. A custom
// directory with only Ed25519 roots is accepted while the admin's "Require
// post-quantum signatures" (extensionDirectoryRequirePostQuantum) is off, and
// that is its default until 2030-01-01.
//
// With no root keys at all (a custom directory that set none), bundles
// install as before, unsigned.
import { createHash, createPublicKey, verify as nodeVerify } from 'node:crypto';
import { canonicalJson } from '@/lib/extension-package';
import { isStoreUnavailableError } from '@/lib/shared-store';
import { fromBase64, utf8 } from '@/lib/pqc/bytes';
import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS } from '@/lib/pqc/ids';
import { logger } from '@/lib/logger';
import { DIRECTORY_KEYRINGS_ID, directoryKeyringDocs } from './extension-store';
import { errorMessage } from '@/lib/error-message';
import { fetchFromDirectory, type DirectoryFetch } from './directory-url';

export const OFFICIAL_DIRECTORY = 'https://extensions.bulwarkmail.org';

export type RootKeyAlg = typeof ALG_ED25519 | typeof ALG_MLDSA65_ED25519;

/** A root key with its algorithm. `publicKey` is base64: 32 bytes for Ed25519, 1984 for the hybrid. */
export interface RootKey {
  alg: RootKeyAlg;
  publicKey: string;
}

/**
 * keyId (first 16 hex of SHA-256 of the raw public key) -> root key. The
 * official directory's hybrid root goes here once it exists; from the release
 * that pins it on, the official directory is held to v2 only.
 */
export const PINNED_ROOT_KEYS: Readonly<Record<string, RootKey>> = {
  bfcd5e1fcf810a7d: { alg: ALG_ED25519, publicKey: 'SyGlNKHBY4T7Z7BmDP80G8Eh58yn6W32SpKUHpRzHk4=' },
};

/** The default of "Require post-quantum signatures" turns on at this moment. */
export const POST_QUANTUM_REQUIRED_FROM = Date.UTC(2030, 0, 1);

export interface PostQuantumSetting {
  setting: 'auto' | 'on' | 'off';
  /** Set when the value is none of those: it is then read as 'on' (fail closed). */
  error: string | null;
}

/**
 * extensionDirectoryRequirePostQuantum as written: auto, on or off, in any
 * case, also true/1 for on and false/0 for off (env values). Empty is auto.
 * Anything else is a configuration error and reads as on, so a typo never
 * turns the check off.
 */
export type SettingSource = 'admin' | 'env' | 'default';

/** Where a bad value of the setting was written, for the message that names it. */
function settingOrigin(source: SettingSource | undefined): string {
  if (source === 'admin') return 'Require post-quantum signatures (extensionDirectoryRequirePostQuantum in the admin config)';
  if (source === 'env') return 'EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM';
  return 'Require post-quantum signatures (EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM or extensionDirectoryRequirePostQuantum in the admin config)';
}

export function parsePostQuantumSetting(value: unknown, source?: SettingSource): PostQuantumSetting {
  if (value === undefined || value === null || value === '') return { setting: 'auto', error: null };
  const text = String(value).trim().toLowerCase();
  if (text === 'auto') return { setting: 'auto', error: null };
  if (text === 'on' || text === 'true' || text === '1') return { setting: 'on', error: null };
  if (text === 'off' || text === 'false' || text === '0') return { setting: 'off', error: null };
  return {
    setting: 'on',
    error: `${settingOrigin(source)} is "${String(value).slice(0, 40)}", which is none of auto, on or off; until it is fixed, post-quantum signatures are required`,
  };
}

/**
 * Whether "Require post-quantum signatures" applies now: on, off, or for
 * auto (the default) off before POST_QUANTUM_REQUIRED_FROM and on from then.
 */
export function requirePostQuantumSignatures(value: unknown, now: number = Date.now()): boolean {
  const { setting } = parsePostQuantumSetting(value);
  if (setting === 'on') return true;
  if (setting === 'off') return false;
  return now >= POST_QUANTUM_REQUIRED_FROM;
}

/** requirePostQuantumSignatures for the configured value; a value that is none of the known ones is logged (it reads as on). */
export function requirePostQuantumFromConfig(value: unknown, source?: SettingSource): boolean {
  const { error } = parsePostQuantumSetting(value, source);
  if (error) logger.warn(`Marketplace: ${error}`);
  return requirePostQuantumSignatures(value);
}

const STATEMENT_TYPE = 'https://extensions.bulwarkmail.org/release/v1';
const STATEMENT_TYPE_V2 = 'https://extensions.bulwarkmail.org/release/v2';
const KEYRING_TYPE = 'https://extensions.bulwarkmail.org/keyring/v1';
const KEYRING_TYPE_V2 = 'https://extensions.bulwarkmail.org/keyring/v2';
const KEYRING_TTL_MS = 10 * 60_000;
/**
 * A signature by a key the cached keyring doesn't list (the directory has just
 * rotated) fetches the keyring again, once per install, and only when the
 * cached one is at least this old, so a directory can't make every install
 * fetch it.
 */
export const KEYRING_REFETCH_FLOOR_MS = 60_000;
const ED25519_KEY_BYTES = 32;
const HYBRID_KEY_BYTES = 1984;
/** A keyring v2 is about 2.7 KB per key plus 4.5 KB of signature; a signature document about 5 KB. */
const MAX_DOCUMENT_BYTES = 256 * 1024;

export function keyIdOf(raw: Uint8Array): string {
  return createHash('sha256').update(raw).digest('hex').slice(0, 16);
}

function publicKey(rawB64: string) {
  const raw = Buffer.from(rawB64, 'base64');
  if (raw.length !== ED25519_KEY_BYTES) throw new Error('not an Ed25519 public key');
  return createPublicKey({ key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]), format: 'der', type: 'spki' });
}

function ed25519Verify(rawPublicB64: string, data: string, signatureB64: string): boolean {
  try {
    return nodeVerify(null, Buffer.from(data, 'utf8'), publicKey(rawPublicB64), Buffer.from(signatureB64, 'base64'));
  } catch {
    return false;
  }
}

async function hybridVerify(publicKeyB64: string, data: string, signatureB64: string, context: typeof SIGNATURE_CONTEXTS.directoryKeyring | typeof SIGNATURE_CONTEXTS.directoryRelease): Promise<boolean> {
  let key: Uint8Array;
  let signature: Uint8Array;
  try {
    key = fromBase64(publicKeyB64);
    signature = fromBase64(signatureB64);
  } catch {
    return false;
  }
  const { verifyComposite } = await import('@/lib/pqc/signature');
  return verifyComposite(key, utf8(data), signature, context);
}

/** What a directory is held to, from its root keys and the admin's setting. */
export interface DirectoryTrust {
  /** The roots its keyring may be signed by: only hybrid ones when `scheme` is 'hybrid'. */
  roots: Record<string, RootKey>;
  /** 'hybrid': keyring and signature v2 only. 'ed25519': v1. 'none': no root keys, bundles install unsigned unless refused. */
  scheme: 'hybrid' | 'ed25519' | 'none';
  official: boolean;
  /** Set when nothing from this directory may be installed, and why. */
  refusal: string | null;
}

const EXPECTED_ROOT_KEY = 'expected the base64 of a raw 32-byte Ed25519 public key, or mldsa65-ed25519:<base64> for a post-quantum root key';

/**
 * One entry of extensionDirectoryRootKeys: `mldsa65-ed25519:<base64>`,
 * `ed25519:<base64>`, or base64 alone for Ed25519 as before. Any other
 * `<alg>:` is refused, never read as Ed25519. A hybrid root is checked like
 * any hybrid key: canonical, 1984 bytes, an Ed25519 half that isn't weak.
 * The messages say which form was found and which is expected.
 */
async function parseRootKey(entry: string): Promise<{ keyId: string; key: RootKey } | string> {
  const shown = entry.length > 24 ? `${entry.slice(0, 24)}...` : entry;
  if (entry.includes('-----BEGIN')) return `${shown} is a PEM block; ${EXPECTED_ROOT_KEY}`;
  const colon = entry.indexOf(':');
  const alg = colon >= 0 ? entry.slice(0, colon) : ALG_ED25519;
  const text = colon >= 0 ? entry.slice(colon + 1) : entry;
  if (alg === ALG_MLDSA65_ED25519) {
    let raw: Uint8Array;
    try {
      raw = fromBase64(text);
    } catch {
      return `${shown} is not canonical base64; ${EXPECTED_ROOT_KEY}`;
    }
    if (raw.length !== HYBRID_KEY_BYTES) return `${shown} is ${raw.length} bytes, a ${ALG_MLDSA65_ED25519} key is ${HYBRID_KEY_BYTES}`;
    const { isAcceptableCompositePublicKey } = await import('@/lib/pqc/signature');
    if (!(await isAcceptableCompositePublicKey(raw))) return `${shown} has an Ed25519 half that can't be a public key (not canonical, of small order or with a torsion part)`;
    return { keyId: keyIdOf(raw), key: { alg, publicKey: text } };
  }
  if (alg === ALG_ED25519) {
    if (/^(?:[0-9a-f]{2})+$/i.test(text) && text.length !== 44) return `${shown} looks like hex; ${EXPECTED_ROOT_KEY}`;
    const raw = Buffer.from(text, 'base64');
    if (raw.length !== ED25519_KEY_BYTES) return `${shown} is not a 32-byte key; ${EXPECTED_ROOT_KEY}`;
    return { keyId: keyIdOf(raw), key: { alg, publicKey: text } };
  }
  return `"${alg.slice(0, 24)}:" is not a key algorithm this release knows; ${EXPECTED_ROOT_KEY}`;
}

/**
 * The root keys and the scheme a directory is held to: the pinned roots for
 * the official directory (only the hybrid ones once one is pinned), plus the
 * configured ones. Any hybrid root holds the directory to v2 and leaves the
 * Ed25519 roots out. With `requirePostQuantum` on, a custom directory with
 * only Ed25519 roots, or with none, is refused: every install must then be
 * checked with a hybrid signature. `pinned` is for the tests.
 */
export async function rootKeysFor(
  directoryUrl: string,
  configured: string | undefined | null,
  requirePostQuantum: boolean,
  pinned: Readonly<Record<string, RootKey>> = PINNED_ROOT_KEYS,
): Promise<DirectoryTrust> {
  const official = new URL(directoryUrl).origin === OFFICIAL_DIRECTORY;
  const keys: Record<string, RootKey> = {};
  if (official) {
    const pinnedHybrid = Object.entries(pinned).filter(([, k]) => k.alg === ALG_MLDSA65_ED25519);
    Object.assign(keys, Object.fromEntries(pinnedHybrid.length > 0 ? pinnedHybrid : Object.entries(pinned)));
  }
  for (const part of (configured ?? '').split(',').map((s) => s.trim()).filter(Boolean)) {
    const parsed = await parseRootKey(part);
    if (typeof parsed === 'string') {
      return { roots: {}, scheme: 'none', official, refusal: `the configured root keys (EXTENSION_DIRECTORY_ROOT_KEYS) can't be read: ${parsed}` };
    }
    keys[parsed.keyId] = parsed.key;
  }
  const hybrid = Object.entries(keys).filter(([, k]) => k.alg === ALG_MLDSA65_ED25519);
  if (hybrid.length > 0) return { roots: Object.fromEntries(hybrid), scheme: 'hybrid', official, refusal: null };
  if (Object.keys(keys).length === 0) {
    const refusal = !official && requirePostQuantum
      ? 'post-quantum signatures are required (Require post-quantum signatures), and no root key is configured for this directory: add its mldsa65-ed25519:<base64> root key to EXTENSION_DIRECTORY_ROOT_KEYS'
      : null;
    return { roots: {}, scheme: 'none', official, refusal };
  }
  const refusal = !official && requirePostQuantum
    ? 'the directory signs with Ed25519 only, and post-quantum signatures are required (Require post-quantum signatures): add its mldsa65-ed25519:<base64> root key to EXTENSION_DIRECTORY_ROOT_KEYS'
    : null;
  return { roots: keys, scheme: 'ed25519', official, refusal };
}

interface KeyringKey { keyId: string; alg?: string; publicKey: string; status: string }
interface Keyring { _type: string; rootKeyId: string; issuedAt: string; keys: KeyringKey[]; signature: string }
interface KeyringV2 { _type: string; rootKeyId: string; issuedAt: string; keys: KeyringKey[]; signature: { alg: string; value: string } }

const own = (record: Record<string, RootKey>, key: unknown) =>
  typeof key === 'string' && Object.prototype.hasOwnProperty.call(record, key) ? record[key] : undefined;

/** A v1 keyring: an Ed25519 root, and Ed25519 keys only (a listed key of any other algorithm refuses it). */
export function verifyKeyring(doc: Keyring, rootKeys: Record<string, RootKey>): boolean {
  if (!doc || doc._type !== KEYRING_TYPE || typeof doc.signature !== 'string' || !Array.isArray(doc.keys)) return false;
  const root = own(rootKeys, doc.rootKeyId);
  if (!root || root.alg !== ALG_ED25519) return false;
  for (const k of doc.keys) {
    if (!k || (k.alg !== undefined && k.alg !== ALG_ED25519) || Buffer.from(String(k.publicKey), 'base64').length !== ED25519_KEY_BYTES) return false;
  }
  const { signature, ...body } = doc;
  return ed25519Verify(root.publicKey, canonicalJson(body), signature);
}

/** A v2 keyring: a hybrid root, a signature that says so, and hybrid keys only, each matching its keyId. */
export async function verifyKeyringV2(doc: KeyringV2, rootKeys: Record<string, RootKey>): Promise<boolean> {
  if (!doc || doc._type !== KEYRING_TYPE_V2 || !Array.isArray(doc.keys)) return false;
  if (!doc.signature || typeof doc.signature !== 'object' || doc.signature.alg !== ALG_MLDSA65_ED25519 || typeof doc.signature.value !== 'string') return false;
  const root = own(rootKeys, doc.rootKeyId);
  if (!root || root.alg !== ALG_MLDSA65_ED25519) return false;
  for (const k of doc.keys) {
    if (!k || k.alg !== ALG_MLDSA65_ED25519) return false;
    let raw: Uint8Array;
    try {
      raw = fromBase64(k.publicKey);
    } catch {
      return false;
    }
    if (raw.length !== HYBRID_KEY_BYTES || keyIdOf(raw) !== k.keyId) return false;
  }
  const { signature, ...body } = doc;
  return hybridVerify(root.publicKey, canonicalJson(body), signature.value, SIGNATURE_CONTEXTS.directoryKeyring);
}

// Per replica and per module copy, for up to KEYRING_TTL_MS (10 min): a key
// the directory revokes still verifies here for that long, on each replica.
// The anti-rollback dates below are shared by every replica.
const keyringCache = new Map<string, { at: number; keys: KeyringKey[] }>();

/** Clears cached keyrings (tests, and after a directory rotates its key). */
export function clearKeyringCache(): void {
  keyringCache.clear();
}

/** JSON from the directory, refused as soon as it passes MAX_DOCUMENT_BYTES, before the rest is read. */
async function readDocument(res: Response): Promise<unknown> {
  const tooLarge = () => new Error('the directory answered with a document that is too large');
  const declared = Number(res.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > MAX_DOCUMENT_BYTES) {
    await res.body?.cancel().catch(() => {});
    throw tooLarge();
  }
  if (!res.body) return JSON.parse(await res.text());
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > MAX_DOCUMENT_BYTES) {
      await reader.cancel().catch(() => {});
      throw tooLarge();
    }
    chunks.push(value);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

type Scheme = 'ed25519' | 'hybrid';

/** `refresh`: past KEYRING_REFETCH_FLOOR_MS, fetch again although the cached keyring is still fresh. */
async function onlineKeys(directoryUrl: string, scheme: Scheme, rootKeys: Record<string, RootKey>, fetchImpl: DirectoryFetch, refresh = false): Promise<KeyringKey[]> {
  const origin = new URL(directoryUrl).origin;
  const cacheKey = `${scheme} ${origin}`;
  const cached = keyringCache.get(cacheKey);
  const age = cached ? Date.now() - cached.at : Infinity;
  if (cached && age < (refresh ? KEYRING_REFETCH_FLOOR_MS : KEYRING_TTL_MS)) return cached.keys;
  const path = scheme === 'hybrid' ? '/api/v3/keys' : '/api/v2/keys';
  const res = await fetchImpl(new URL(path, directoryUrl).toString(), { signal: AbortSignal.timeout(10_000), headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`the directory's ${scheme === 'hybrid' ? 'post-quantum ' : ''}keyring could not be loaded (${res.status})`);
  const doc = await readDocument(res);
  const valid = scheme === 'hybrid' ? await verifyKeyringV2(doc as KeyringV2, rootKeys) : verifyKeyring(doc as Keyring, rootKeys);
  if (!valid) throw new Error(`the directory's keyring is not signed by a trusted ${scheme === 'hybrid' ? 'post-quantum ' : ''}root key`);
  const { issuedAt, keys } = doc as Keyring;
  // v1 dates stay under the origin itself, as recorded before v2 existed.
  await assertKeyringIsCurrent(scheme === 'hybrid' ? `${origin} keyring/v2` : origin, issuedAt);
  keyringCache.set(cacheKey, { at: Date.now(), keys });
  return keys;
}

/**
 * A root-signed keyring stays valid forever on its own, so whoever controls
 * the directory host (or the path to it) could serve an old one in which a
 * since-revoked online key is still active, and sign bundles with that
 * leaked key. The newest `issuedAt` seen per directory (and per keyring
 * version) is kept in the admin state (S/directory-keyrings.json, or the
 * shared store: one record for every replica); an older keyring is refused.
 * Checked and recorded in one update, so two installs at once can't put an
 * older date back.
 *
 * A record that can't be read (a broken file, a read error, the shared
 * store down) refuses the keyring: treating it as empty would let exactly
 * the replay through that it exists to stop.
 */
async function assertKeyringIsCurrent(recordKey: string, issuedAt: string): Promise<void> {
  const issued = Date.parse(issuedAt);
  if (!Number.isFinite(issued)) throw new Error("the directory's keyring has no valid issue date");
  await directoryKeyringDocs().update(DIRECTORY_KEYRINGS_ID, (current) => {
    const seen = current ? parseSeen(current) : {};
    const previous = Date.parse(seen[recordKey] ?? '');
    if (Number.isFinite(previous) && issued < previous) {
      throw new Error(`the directory's keyring (issued ${issuedAt}) is older than the one seen before (${seen[recordKey]})`);
    }
    if (Number.isFinite(previous) && issued === previous) return undefined;
    return JSON.stringify({ ...seen, [recordKey]: new Date(issued).toISOString() });
  });
}

function parseSeen(data: Buffer): Record<string, string> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(data.toString('utf-8'));
  } catch {
    parsed = null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('the keyring dates recorded before could not be read');
  }
  return parsed as Record<string, string>;
}

export type SignatureCheck =
  | { status: 'verified'; keyId: string; commit: string | null; repo: string | null }
  | { status: 'unsigned' }
  | { status: 'invalid'; reason: string };

interface BundleOpts {
  directoryUrl: string;
  configuredRootKeys?: string | null;
  /** The admin's "Require post-quantum signatures", resolved: requirePostQuantumSignatures(value). */
  requirePostQuantum: boolean;
  slug: string;
  version: string;
  kind: 'plugin' | 'theme';
  bytes: ArrayBuffer | Uint8Array;
  headers: Headers;
  fetchImpl?: DirectoryFetch;
}

interface Statement {
  _type?: string;
  alg?: string;
  slug?: string;
  version?: string;
  kind?: string;
  bundle?: { sha256?: string; size?: number };
  source?: { repo?: string; commit?: string | null };
}

/** A signed statement's text, which must be canonical JSON of the expected type. */
function readStatement(text: string, type: string): Statement | string {
  let statement: Statement;
  try {
    statement = JSON.parse(text);
  } catch {
    return 'the signature statement is unreadable';
  }
  if (!statement || typeof statement !== 'object' || statement._type !== type) return 'unknown signature statement';
  // The statement must be the canonical form the directory signed.
  if (canonicalJson(statement) !== text) return 'the signature statement is not canonical';
  return statement;
}

/** The online keys, or an invalid result. The shared store being down is thrown: the install answers 503. */
async function keysOrReason(opts: BundleOpts, scheme: Scheme, roots: Record<string, RootKey>, refresh = false): Promise<KeyringKey[] | SignatureCheck> {
  try {
    return await onlineKeys(opts.directoryUrl, scheme, roots, opts.fetchImpl ?? fetchFromDirectory, refresh);
  } catch (err) {
    // The shared store being down says nothing about the bundle: the
    // install answers 503 instead of calling it badly signed.
    if (isStoreUnavailableError(err)) throw err;
    return { status: 'invalid', reason: errorMessage(err) };
  }
}

/**
 * The keyring entry of the key that signed. A key the cached keyring doesn't
 * list fetches the keyring once more (see KEYRING_REFETCH_FLOOR_MS) before it
 * counts as unknown.
 */
async function keyFor(opts: BundleOpts, scheme: Scheme, roots: Record<string, RootKey>, keyId: string): Promise<KeyringKey | SignatureCheck> {
  let keys = await keysOrReason(opts, scheme, roots);
  if (!Array.isArray(keys)) return keys;
  if (!keys.some((k) => k.keyId === keyId)) {
    keys = await keysOrReason(opts, scheme, roots, true);
    if (!Array.isArray(keys)) return keys;
  }
  const key = signingKey(keys, keyId, scheme);
  return typeof key === 'string' ? { status: 'invalid', reason: key } : key;
}

/**
 * The listed key that signed, or why it may not. A status this release
 * doesn't know is refused. `retired` is accepted in the Ed25519 keyring (the
 * directory re-signs every served version when its worker starts, and old
 * webmails always took it) and refused in keyring v2: a statement doesn't
 * carry when it was signed, so "signed before it was retired" can't be told
 * from a signature made later with a leaked retired key. The directory keeps
 * the old key active until every version carries the new key's signature.
 */
function signingKey(keys: KeyringKey[], keyId: string, scheme: Scheme): KeyringKey | string {
  const key = keys.find((k) => k.keyId === keyId);
  if (!key) return `signed with an unknown key (${keyId})`;
  if (key.status === 'revoked') return `signed with a revoked key (${keyId})`;
  if (key.status === 'retired' && scheme === 'hybrid') return `signed with a retired key (${keyId}): the directory has to sign this version again with its current key`;
  if (key.status !== 'active' && key.status !== 'retired') return `signed with a key of unknown status (${keyId})`;
  return key;
}

/** The statement names these bytes and this extension. */
function matchStatement(statement: Statement, keyId: string, opts: BundleOpts): SignatureCheck {
  const bytes = opts.bytes instanceof Uint8Array ? opts.bytes : new Uint8Array(opts.bytes);
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  if (statement.bundle?.sha256 !== sha256 || statement.bundle?.size !== bytes.byteLength) {
    return { status: 'invalid', reason: 'the downloaded bundle is not the one the directory signed' };
  }
  if (statement.slug !== opts.slug || statement.version !== opts.version || statement.kind !== opts.kind) {
    return { status: 'invalid', reason: `the signature is for ${statement.slug} ${statement.version}, not ${opts.slug} ${opts.version}` };
  }
  return { status: 'verified', keyId, commit: statement.source?.commit ?? null, repo: statement.source?.repo ?? null };
}

/** v1: the statement and an Ed25519 signature in the bundle's headers. */
async function checkEd25519(opts: BundleOpts, roots: Record<string, RootKey>): Promise<SignatureCheck> {
  const statementB64 = opts.headers.get('x-bundle-statement');
  const signature = opts.headers.get('x-bundle-signature');
  const keyId = opts.headers.get('x-bundle-signature-key');
  if (!statementB64 || !signature || !keyId) return { status: 'invalid', reason: 'the bundle is not signed by the directory' };

  const text = Buffer.from(statementB64, 'base64').toString('utf8');
  const statement = readStatement(text, STATEMENT_TYPE);
  if (typeof statement === 'string') return { status: 'invalid', reason: statement };
  const key = await keyFor(opts, 'ed25519', roots, keyId);
  if (!('publicKey' in key)) return key;
  if (!ed25519Verify(key.publicKey, text, signature)) return { status: 'invalid', reason: 'the signature does not match' };
  return matchStatement(statement, keyId, opts);
}

/** v2: the directory's signature document for this release, a hybrid signature over a release v2 statement. */
async function checkHybrid(opts: BundleOpts, roots: Record<string, RootKey>): Promise<SignatureCheck> {
  const url = new URL(`/api/v3/bundles/${encodeURIComponent(opts.slug)}/${encodeURIComponent(opts.version)}/signature`, opts.directoryUrl);
  let doc: { statement?: unknown; alg?: unknown; keyId?: unknown; signature?: unknown };
  try {
    const res = await (opts.fetchImpl ?? fetchFromDirectory)(url.toString(), { signal: AbortSignal.timeout(10_000), headers: { Accept: 'application/json' } });
    if (!res.ok) return { status: 'invalid', reason: `the directory has no post-quantum signature for this version (${res.status})` };
    doc = (await readDocument(res)) as typeof doc;
  } catch {
    return { status: 'invalid', reason: "the directory's post-quantum signature could not be loaded" };
  }
  if (!doc || typeof doc !== 'object') return { status: 'invalid', reason: 'the signature document is unreadable' };
  if (doc.alg !== ALG_MLDSA65_ED25519) return { status: 'invalid', reason: 'the bundle is not signed with a post-quantum signature' };
  if (typeof doc.statement !== 'string' || typeof doc.keyId !== 'string' || typeof doc.signature !== 'string') {
    return { status: 'invalid', reason: 'the signature document is unreadable' };
  }
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(fromBase64(doc.statement));
  } catch {
    return { status: 'invalid', reason: 'the signature statement is unreadable' };
  }
  const statement = readStatement(text, STATEMENT_TYPE_V2);
  if (typeof statement === 'string') return { status: 'invalid', reason: statement };
  if (statement.alg !== ALG_MLDSA65_ED25519) return { status: 'invalid', reason: 'unknown signature statement' };

  const key = await keyFor(opts, 'hybrid', roots, doc.keyId);
  if (!('publicKey' in key)) return key;
  if (key.alg !== ALG_MLDSA65_ED25519 || !(await hybridVerify(key.publicKey, text, doc.signature, SIGNATURE_CONTEXTS.directoryRelease))) {
    return { status: 'invalid', reason: 'the signature does not match' };
  }
  return matchStatement(statement, doc.keyId, opts);
}

/**
 * Check a bundle downloaded from the directory. A directory with root keys
 * must sign it in the scheme rootKeysFor holds it to; one without may not.
 */
export async function checkBundleSignature(opts: BundleOpts): Promise<SignatureCheck> {
  const trust = await rootKeysFor(opts.directoryUrl, opts.configuredRootKeys, opts.requirePostQuantum);
  if (trust.refusal) return { status: 'invalid', reason: trust.refusal };
  if (trust.scheme === 'none') return { status: 'unsigned' };
  return trust.scheme === 'hybrid' ? checkHybrid(opts, trust.roots) : checkEd25519(opts, trust.roots);
}
