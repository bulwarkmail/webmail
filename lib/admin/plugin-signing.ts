// Server-side signing for plugin bundles.
//
// Closes the "C2" audit finding: SHA-256 alone catches transport corruption
// but not a compromised server-side bundle store. With signing, even if an
// attacker swaps the bundle bytes in transit or at rest, the client refuses
// to load anything that doesn't verify against the host's public key.
//
// Two keys. The Ed25519 key signs as it always has, for clients and replicas
// of older versions. The hybrid key (`mldsa65-ed25519`, ML-DSA-65 and Ed25519
// with both halves required, lib/pqc/signature.ts) signs the same bundles
// again; a client that sees it listed takes only its signatures. Each has a
// file of its own, so an older version started on the same data reads its key
// file as before.
//
// By default the keys live at `data/admin/plugin-signing.key` (PEM PKCS#8,
// mode 0600) and `data/admin/plugin-signing-pq.key` (JSON
// `{ "alg": "mldsa65-ed25519", "secretKey": "<base64, 64 bytes>" }`, mode
// 0600), made on first use. Operators can instead point
// PLUGIN_SIGNING_KEY_FILE and PLUGIN_SIGNING_PQ_KEY_FILE at read-only
// secrets outside the admin config directory. A read-only config without the
// hybrid key signs with Ed25519 alone, and the admin's plugin page says so.
//
// With a shared store (#1066) and no key file, a key lives in the store
// instead (kv `plugin-signing-key`, `plugin-signing-key-pq`): the first
// replica that needs it creates it there if nobody has, then every replica
// reads it back, so all of them sign with the same keys. Read-only config
// keeps using the mounted key files, as in local mode.
//
// Whatever the source, in shared mode each replica compares its keys'
// fingerprints with the ones stored by the first replica that loaded keys:
// kv `plugin-signing-key-fingerprint` for the Ed25519 key (what older
// versions check), kv `plugin-signing-key-set-fingerprint` for the Ed25519
// key and the hybrid key together. A replica with other keys (a key file or
// read-only config set on some replicas only) refuses to sign and to hand out
// its public keys: its signatures would fail on clients that got the keys
// from another replica.

import { createHash, generateKeyPairSync, createPrivateKey, createPublicKey, sign as nodeSign, verify as nodeVerify, KeyObject } from 'node:crypto';
import { readFile, writeFile, chmod } from 'node:fs/promises';
import { ensureConfigDir, getConfigPath, assertWritable, isConfigReadOnly } from './paths';
import { getStore, isSharedMode, StoreUnavailableError } from '@/lib/shared-store';
import { logger } from '@/lib/logger';
import { FRAME_BUNDLE_SIGNATURE_PREFIX, type BundleSignature } from '@/lib/plugin-sandbox/protocol';
import { ALG_ED25519, ALG_MLDSA65_ED25519, SIGNATURE_CONTEXTS, type SignatureContext } from '@/lib/pqc/ids';
import { fromBase64, toBase64, utf8 } from '@/lib/pqc/bytes';

const KEY_FILENAME = 'plugin-signing.key';
/** The hybrid key's file in the admin config dir. Exported for the shared-store import. */
export const PQ_KEY_FILENAME = 'plugin-signing-pq.key';

type KeyPair = { privateKey: KeyObject; publicKey: KeyObject };

/** The hybrid key: the 64-byte composite secret key of lib/pqc/signature.ts and its public key. */
interface CompositeKey { secretKey: Uint8Array; publicKey: Uint8Array }

/** Where a key came from: a *_FILE variable, the admin config dir, or the shared store. */
export type KeySource = 'file' | 'config' | 'store';

interface SigningKeys extends KeyPair {
  /** Null where the config is read-only and holds no hybrid key. */
  composite: CompositeKey | null;
  sources: { ed25519: KeySource; hybrid: KeySource | null };
}

const pqc = () => import('@/lib/pqc/signature');

/**
 * This replica's key isn't the deployment's. A StoreUnavailableError by
 * name, so installs that need a signature answer 503 and write nothing.
 */
export class SigningKeyMismatchError extends StoreUnavailableError {
  readonly code = 'plugin-signing-key-mismatch';
}

export function isSigningKeyMismatch(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'plugin-signing-key-mismatch';
}

/** The fingerprint of the Ed25519 key every replica's is compared with (shared mode). */
export const SHARED_FINGERPRINT_NAME = 'plugin-signing-key-fingerprint';
/** The fingerprint of the Ed25519 and the hybrid key together (shared mode). */
const SHARED_KEY_SET_FINGERPRINT_NAME = 'plugin-signing-key-set-fingerprint';

/**
 * The loaded keys, on globalThis: Next evaluates this module once per bundle
 * entry (three times in the build), and every copy must sign with the same
 * keys and share one load.
 */
interface SigningGlobals {
  cached: SigningKeys | null;
  init: Promise<void> | null;
  /** Bumped by invalidatePluginSigningCache, so a load that started before doesn't win. */
  generation: number;
}
const GLOBAL_KEY = Symbol.for('bulwark.admin.pluginSigning');

function signingGlobals(): SigningGlobals {
  const g = globalThis as typeof globalThis & { [GLOBAL_KEY]?: SigningGlobals };
  return (g[GLOBAL_KEY] ??= { cached: null, init: null, generation: 0 });
}

function parseKey(pem: string, source: string): KeyPair {
  let privateKey: KeyObject;
  try {
    if (!pem.includes('-----BEGIN PRIVATE KEY-----')) throw new Error('not PKCS#8 PEM');
    privateKey = createPrivateKey({ key: pem, format: 'pem', type: 'pkcs8' });
  } catch {
    throw new Error(`${source} is not a valid PEM PKCS#8 private key`);
  }
  if (privateKey.asymmetricKeyType !== 'ed25519') {
    throw new Error(`${source} has wrong key type (${privateKey.asymmetricKeyType}); expected ed25519`);
  }
  return { privateKey, publicKey: createPublicKey(privateKey) };
}

/** The text of a hybrid key file. */
function compositeKeyText(secretKey: Uint8Array): string {
  return `${JSON.stringify({ alg: ALG_MLDSA65_ED25519, secretKey: toBase64(secretKey) })}\n`;
}

/**
 * Checks the text of a hybrid key file (the shared-store import, before it
 * copies one). Throws what parseCompositeKey throws.
 */
export async function checkCompositeKeyText(text: string, source: string): Promise<void> {
  await parseCompositeKey(text, source);
}

/** Errors name the source and what is wrong, never the key. */
async function parseCompositeKey(text: string, source: string): Promise<CompositeKey> {
  let doc: unknown;
  try {
    doc = JSON.parse(text);
  } catch {
    throw new Error(`${source} is not a plugin signing key (expected JSON with "alg" and "secretKey")`);
  }
  const { alg, secretKey } = (doc && typeof doc === 'object' ? doc : {}) as Record<string, unknown>;
  if (alg !== ALG_MLDSA65_ED25519) {
    throw new Error(`${source} is for algorithm ${typeof alg === 'string' ? `"${alg.slice(0, 40)}"` : 'none'}; expected "${ALG_MLDSA65_ED25519}"`);
  }
  const { COMPOSITE_SECRET_KEY_BYTES, compositePublicKey } = await pqc();
  let raw: Uint8Array;
  try {
    raw = fromBase64(secretKey as string);
  } catch {
    throw new Error(`${source}: "secretKey" is not canonical base64`);
  }
  if (raw.length !== COMPOSITE_SECRET_KEY_BYTES) throw new Error(`${source}: "secretKey" must be ${COMPOSITE_SECRET_KEY_BYTES} bytes`);
  return { secretKey: raw, publicKey: await compositePublicKey(raw) };
}

async function readExternal(variable: string, path: string): Promise<string> {
  try {
    return await readFile(path, 'utf-8');
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot read plugin signing key from ${variable}: ${detail}`, { cause: err });
  }
}

type Loaded<T> = { key: T; source: string; kind: KeySource };

/** What an operator does about a hybrid key that can't be read, by where it comes from. */
const PQ_KEY_REMEDY: Record<KeySource, string> = {
  file: 'Point PLUGIN_SIGNING_PQ_KEY_FILE at a valid key file; `node scripts/plugin-signing-pq-key.mjs <file>` makes one.',
  config: `Restore ${PQ_KEY_FILENAME} from a backup, or delete it and restart Bulwark to make a new one.`,
  store: 'Restore the shared store\'s plugin-signing-key-pq from a backup, or delete it and restart Bulwark to make a new one.',
};

async function withRemedy<T>(kind: KeySource, load: () => Promise<T>): Promise<T> {
  try {
    return await load();
  } catch (err) {
    if (isStoreUnavailable(err)) throw err;
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`${message.replace(/\.?$/, '.')} ${PQ_KEY_REMEDY[kind]} Until then no plugin can be installed or updated.`, { cause: err });
  }
}

function isStoreUnavailable(error: unknown): boolean {
  return (error as Error | null)?.name === 'StoreUnavailableError';
}

async function loadOrCreate(): Promise<Loaded<KeyPair>> {
  // An empty value (`PLUGIN_SIGNING_KEY_FILE=` in an env file) means unset,
  // like the other *_FILE variables. Reading '' fails, and a failed load
  // makes every bundle ship unsigned with only a console warning.
  const externalPath = process.env.PLUGIN_SIGNING_KEY_FILE?.trim();
  if (externalPath) {
    return { key: parseKey(await readExternal('PLUGIN_SIGNING_KEY_FILE', externalPath), 'PLUGIN_SIGNING_KEY_FILE'), source: 'PLUGIN_SIGNING_KEY_FILE', kind: 'file' };
  }

  if (isSharedMode() && !isConfigReadOnly()) return { key: await loadOrCreateShared(), source: 'the shared store', kind: 'store' };
  return { key: await loadOrCreateFile(), source: `${KEY_FILENAME} in the admin config dir`, kind: 'config' };
}

/** The hybrid key from the same kind of place as the Ed25519 key; null only where none can be made. */
async function loadOrCreateComposite(): Promise<Loaded<CompositeKey | null>> {
  const externalPath = process.env.PLUGIN_SIGNING_PQ_KEY_FILE?.trim();
  if (externalPath) {
    const key = await withRemedy('file', async () => parseCompositeKey(await readExternal('PLUGIN_SIGNING_PQ_KEY_FILE', externalPath), `PLUGIN_SIGNING_PQ_KEY_FILE (${externalPath})`));
    return { key, source: 'PLUGIN_SIGNING_PQ_KEY_FILE', kind: 'file' };
  }
  if (isSharedMode() && !isConfigReadOnly()) return { key: await withRemedy('store', loadOrCreateSharedComposite), source: 'the shared store', kind: 'store' };
  return { key: await withRemedy('config', loadOrCreateCompositeFile), source: `${PQ_KEY_FILENAME} in the admin config dir`, kind: 'config' };
}

function fingerprintOf(publicKey: KeyObject): string {
  return createHash('sha256').update(rawPublicKey(publicKey)).digest('hex').slice(0, 32);
}

/** Both public keys with their algorithm ids, so neither can stand in for the other. */
function keySetFingerprintOf(publicKey: KeyObject, composite: CompositeKey): string {
  return createHash('sha256')
    .update(`${ALG_ED25519}\n`).update(rawPublicKey(publicKey))
    .update(`\n${ALG_MLDSA65_ED25519}\n`).update(composite.publicKey)
    .digest('hex').slice(0, 32);
}

const ROTATION_HINT = 'After rotating the keys on every instance on purpose, '
  + `delete the shared store's ${SHARED_FINGERPRINT_NAME} and ${SHARED_KEY_SET_FINGERPRINT_NAME} keys.`;

/** Shared mode: refuse keys that aren't the ones the first replica recorded. */
async function assertDeploymentKeys(keys: SigningKeys, source: string, compositeSource: string): Promise<void> {
  if (!isSharedMode()) return;
  const kv = getStore().kv;
  const mine = fingerprintOf(keys.publicKey);
  await kv.set(SHARED_FINGERPRINT_NAME, mine, { ifAbsent: true });
  const recorded = await kv.get(SHARED_FINGERPRINT_NAME);
  if (recorded !== null && recorded !== mine) {
    throw new SigningKeyMismatchError(
      `This instance's plugin signing key (from ${source}) is not the one the other instances use. `
      + 'Give every instance the same PLUGIN_SIGNING_KEY_FILE (or none). ' + ROTATION_HINT,
    );
  }
  if (!keys.composite) {
    // Others sign with a hybrid key this one lacks: its key document would let clients accept Ed25519 alone.
    if ((await kv.get(SHARED_KEY_SET_FINGERPRINT_NAME)) !== null) {
      throw new SigningKeyMismatchError(
        'This instance has no ML-DSA-65 plugin signing key, and the other instances have one. '
        + 'Give every instance the same PLUGIN_SIGNING_PQ_KEY_FILE (or none). ' + ROTATION_HINT,
      );
    }
    return;
  }
  const mineSet = keySetFingerprintOf(keys.publicKey, keys.composite);
  await kv.set(SHARED_KEY_SET_FINGERPRINT_NAME, mineSet, { ifAbsent: true });
  const recordedSet = await kv.get(SHARED_KEY_SET_FINGERPRINT_NAME);
  if (recordedSet !== null && recordedSet !== mineSet) {
    throw new SigningKeyMismatchError(
      `This instance's ML-DSA-65 plugin signing key (from ${compositeSource}) is not the one the other instances use. `
      + 'Give every instance the same PLUGIN_SIGNING_PQ_KEY_FILE (or none). ' + ROTATION_HINT,
    );
  }
}

/** The key the store's kv holds. Exported for the shared-store import. */
export const SHARED_KEY_NAME = 'plugin-signing-key';
/**
 * The marker of the one-time signing pass (plugin-signature-backfill.ts): a
 * file in the admin config dir next to plugin-signing.key, or kv next to
 * the store's key. Here with the key names, so the shared-store import and
 * export carry it with the keys.
 */
export const BACKFILL_MARKER_ID = 'plugin-signature-backfill.json';
export const BACKFILL_MARKER_KV = 'plugin-signature-backfill';

/** The hybrid key in the store's kv. Exported for the shared-store import. */
export const SHARED_PQ_KEY_NAME = 'plugin-signing-key-pq';

/**
 * Shared mode: the one key every replica uses. Created only if absent, then
 * read back, so replicas starting at once agree on whichever was stored
 * first. A store outage fails the load (and with it the install that needs
 * a signature); it is tried again on the next use.
 */
async function loadOrCreateShared(): Promise<KeyPair> {
  const kv = getStore().kv;
  let pem = await kv.get(SHARED_KEY_NAME);
  if (pem === null) {
    const generated = generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
    if (await kv.set(SHARED_KEY_NAME, generated, { ifAbsent: true })) {
      logger.info('[plugin-signing] generated new Ed25519 keypair in the shared store');
    }
    pem = await kv.get(SHARED_KEY_NAME);
    if (pem === null) throw new Error('The plugin signing key could not be stored in the shared store');
  }
  return parseKey(pem, 'The shared store\'s plugin signing key');
}

/** The hybrid key, the same way as loadOrCreateShared. */
async function loadOrCreateSharedComposite(): Promise<CompositeKey> {
  const kv = getStore().kv;
  let text = await kv.get(SHARED_PQ_KEY_NAME);
  if (text === null) {
    const { generateCompositeKeyPair } = await pqc();
    const { secretKey } = await generateCompositeKeyPair();
    if (await kv.set(SHARED_PQ_KEY_NAME, compositeKeyText(secretKey), { ifAbsent: true })) {
      logger.info('[plugin-signing] generated new ML-DSA-65 + Ed25519 keypair in the shared store');
    }
    secretKey.fill(0);
    text = await kv.get(SHARED_PQ_KEY_NAME);
    if (text === null) throw new Error('The plugin signing key (ML-DSA-65) could not be stored in the shared store');
  }
  return parseCompositeKey(text, 'The shared store\'s ML-DSA-65 plugin signing key');
}

async function readKeyFile(path: string): Promise<string | null> {
  try {
    return await readFile(path, 'utf-8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw err;
  }
}

/**
 * Write a new key file with `wx`: when two writers start at once (two
 * processes, or module copies that missed each other's load), only one key
 * is ever written. False when another writer was first.
 */
async function writeNewKeyFile(path: string, text: string): Promise<boolean> {
  try {
    await writeFile(path, text, { encoding: 'utf-8', mode: 0o600, flag: 'wx' });
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
    return false;
  }
  // Ensure 0600 on filesystems that ignored mode on writeFile.
  try { await chmod(path, 0o600); } catch { /* best effort */ }
  return true;
}

/**
 * The key file in the admin config dir, made on first use. The other writer
 * reads the first one's key back, so every signature verifies against the
 * same key. Before, the last write won and signatures made with the first
 * key stopped verifying.
 */
async function loadOrCreateFile(): Promise<KeyPair> {
  await ensureConfigDir();
  const path = getConfigPath(KEY_FILENAME);

  const existing = await readKeyFile(path);
  if (existing !== null) return readWhileWritten(path, existing, (pem) => parseKey(pem, KEY_FILENAME), (pem) => pem.includes('-----END PRIVATE KEY-----'));

  assertWritable('plugin-signing.generateKeypair');
  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const pem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
  if (!(await writeNewKeyFile(path, pem))) {
    // Someone else made the key first: use theirs.
    return readWhileWritten(path, (await readKeyFile(path)) ?? '', (text) => parseKey(text, KEY_FILENAME), (text) => text.includes('-----END PRIVATE KEY-----'));
  }
  logger.info('[plugin-signing] generated new Ed25519 keypair');
  return { privateKey, publicKey };
}

/** The hybrid key file, made on first use where the config is writable; null where it is read-only and has none. */
async function loadOrCreateCompositeFile(): Promise<CompositeKey | null> {
  const path = getConfigPath(PQ_KEY_FILENAME);
  const parse = (text: string) => parseCompositeKey(text, PQ_KEY_FILENAME);
  const complete = (text: string) => text.trimEnd().endsWith('}');

  const existing = await readKeyFile(path);
  if (existing !== null) return readWhileWritten(path, existing, parse, complete);
  if (isConfigReadOnly()) return null;

  await ensureConfigDir();
  const { generateCompositeKeyPair } = await pqc();
  const pair = await generateCompositeKeyPair();
  if (!(await writeNewKeyFile(path, compositeKeyText(pair.secretKey)))) {
    return readWhileWritten(path, (await readKeyFile(path)) ?? '', parse, complete);
  }
  logger.info('[plugin-signing] generated new ML-DSA-65 + Ed25519 keypair');
  return pair;
}

/**
 * Parse a key file another writer may still be writing: an empty or cut
 * off file is read again for up to a second before it counts as broken.
 */
async function readWhileWritten<T>(path: string, text: string, parse: (text: string) => T | Promise<T>, complete: (text: string) => boolean): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await parse(text);
    } catch (err) {
      if (attempt >= 20 || complete(text)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 50));
      text = (await readKeyFile(path)) ?? '';
    }
  }
}

async function ensureLoaded(): Promise<SigningKeys> {
  const g = signingGlobals();
  if (g.cached) return g.cached;
  if (!g.init) {
    const generation = g.generation;
    g.init = (async () => {
      try {
        const { key: pair, source, kind } = await loadOrCreate();
        const { key: composite, source: compositeSource, kind: compositeKind } = await loadOrCreateComposite();
        const loaded: SigningKeys = { ...pair, composite, sources: { ed25519: kind, hybrid: composite ? compositeKind : null } };
        await assertDeploymentKeys(loaded, source, compositeSource);
        if (!composite) {
          logger.warn('[plugin-signing] no ML-DSA-65 signing key: the admin config is read-only and PLUGIN_SIGNING_PQ_KEY_FILE is not set, so plugin bundles are signed with Ed25519 alone. `node scripts/plugin-signing-pq-key.mjs <file>` makes a key file for PLUGIN_SIGNING_PQ_KEY_FILE.');
        } else if (kind === 'file' && compositeKind !== 'file') {
          logger.info(`[plugin-signing] the Ed25519 key comes from PLUGIN_SIGNING_KEY_FILE, the ML-DSA-65 key from ${compositeSource}. Set PLUGIN_SIGNING_PQ_KEY_FILE to keep it outside as well.`);
        }
        // A rotation (invalidatePluginSigningCache) during the load wins.
        if (g.generation === generation) g.cached = loaded;
      } catch (err) {
        if (g.generation === generation) g.init = null;
        logger.error('[plugin-signing] keypair load failed', { error: err instanceof Error ? err.message : String(err) });
        throw err;
      }
    })();
  }
  await g.init;
  return g.cached ?? ensureLoaded();
}

/**
 * The raw 32-byte Ed25519 key: the last 32 bytes of the SPKI DER, after the
 * 12-byte AlgorithmIdentifier prefix, which is fixed for Ed25519.
 */
function rawPublicKey(publicKey: KeyObject): Uint8Array {
  const spki = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
  if (spki.length < 32) throw new Error('SPKI export too short');
  return new Uint8Array(spki.subarray(spki.length - 32));
}

/**
 * The loaded keys, held to the deployment's current state on every use, not
 * only at load: in shared mode a replica without the hybrid key refuses once
 * another replica has recorded one, whichever started first.
 */
async function currentKeys(): Promise<SigningKeys> {
  const keys = await ensureLoaded();
  if (!keys.composite && isSharedMode() && (await getStore().kv.get(SHARED_KEY_SET_FINGERPRINT_NAME)) !== null) {
    throw new SigningKeyMismatchError(
      'This instance has no ML-DSA-65 plugin signing key, and the other instances have one. '
      + 'Give every instance the same PLUGIN_SIGNING_PQ_KEY_FILE (or none). ' + ROTATION_HINT,
    );
  }
  return keys;
}

// ─── Public API ──────────────────────────────────────────────

/** Returns the public key as a raw 32-byte Uint8Array (Ed25519 standard form). */
async function getPublicKeyRaw(): Promise<Uint8Array> {
  return rawPublicKey((await currentKeys()).publicKey);
}

/** Base64-encoded raw 32-byte public key (for embedding in HTTP responses). */
export async function getPublicKeyBase64(): Promise<string> {
  const raw = await getPublicKeyRaw();
  return Buffer.from(raw).toString('base64');
}

/** A public key with its algorithm id, raw and base64. */
export interface PublicKeyEntry {
  alg: typeof ALG_MLDSA65_ED25519;
  publicKey: string;
}

/**
 * GET /api/plugin-signing-pubkey. `algorithm` and `publicKey` are what
 * clients of older versions read; `keys` lists the hybrid key, and a client
 * that finds it there takes only hybrid signatures.
 */
export interface PublicKeyDocument {
  algorithm: typeof ALG_ED25519;
  publicKey: string;
  keys: PublicKeyEntry[];
}

export async function getPublicKeyDocument(): Promise<PublicKeyDocument> {
  const keys = await currentKeys();
  return {
    algorithm: ALG_ED25519,
    publicKey: toBase64(rawPublicKey(keys.publicKey)),
    keys: keys.composite ? [{ alg: ALG_MLDSA65_ED25519, publicKey: toBase64(keys.composite.publicKey) }] : [],
  };
}

/**
 * The key a privileged frame checks against (BUNDLE_KEY_META): the hybrid
 * key where there is one, else the Ed25519 key.
 */
export async function getFrameKey(): Promise<{ alg: string; publicKey: string }> {
  const keys = await currentKeys();
  return keys.composite
    ? { alg: ALG_MLDSA65_ED25519, publicKey: toBase64(keys.composite.publicKey) }
    : { alg: ALG_ED25519, publicKey: toBase64(rawPublicKey(keys.publicKey)) };
}

/** Whether this server signs with the hybrid key. */
export async function hasHybridKey(): Promise<boolean> {
  return (await currentKeys()).composite !== null;
}

/**
 * An id of the deployment's key pair (the set fingerprint), or null without a
 * hybrid key: the backfill signs once per hybrid key.
 */
export async function hybridKeyId(): Promise<string | null> {
  const keys = await currentKeys();
  return keys.composite ? keySetFingerprintOf(keys.publicKey, keys.composite) : null;
}

/** Where each key comes from (the backfill decides on it where its marker may live). */
export async function keySources(): Promise<SigningKeys['sources']> {
  return (await currentKeys()).sources;
}

/** For the admin's plugins page: whether signing works, how, and where the keys come from. */
export type SigningState =
  | { state: 'hybrid' | 'ed25519-only'; sources: SigningKeys['sources'] }
  | { state: 'broken'; message: string };

export async function signingState(): Promise<SigningState> {
  try {
    const keys = await currentKeys();
    return { state: keys.composite ? 'hybrid' : 'ed25519-only', sources: keys.sources };
  } catch (err) {
    if (isStoreUnavailable(err) && !isSigningKeyMismatch(err)) throw err;
    return { state: 'broken', message: err instanceof Error ? err.message : String(err) };
  }
}

const FRAME_PREFIX_BYTES = Buffer.from(FRAME_BUNDLE_SIGNATURE_PREFIX, 'utf-8');

async function signData(data: Buffer): Promise<string> {
  const { privateKey } = await currentKeys();
  return nodeSign(null, data, privateKey).toString('base64');
}

/**
 * Sign `bytes` and return a base64-encoded 64-byte Ed25519 signature.
 *
 * Bytes that start with FRAME_BUNDLE_SIGNATURE_PREFIX are refused. The same
 * key makes the frame signature over that prefix and a bundle, and this
 * signs whatever bundle an admin installs, of any tier: a bundle made of the
 * prefix and other code would carry, as its install signature, a frame
 * signature for that other code.
 */
export async function signBytes(bytes: Uint8Array | string): Promise<string> {
  const data = typeof bytes === 'string' ? Buffer.from(bytes, 'utf-8') : Buffer.from(bytes);
  if (data.subarray(0, FRAME_PREFIX_BYTES.length).equals(FRAME_PREFIX_BYTES)) {
    throw new Error('Refusing to sign bytes that start with the privileged frame prefix');
  }
  return signData(data);
}

/**
 * The Ed25519 signature a frame on the plugin origin asks for before it runs
 * a bundle (lib/plugin-sandbox/protocol.ts). Made for privileged plugins
 * only: the signature of an install covers every admin-installed bundle, and
 * one of those running in a privileged frame would get that frame's origin.
 */
export async function signPrivilegedFrameBundle(code: string): Promise<string> {
  return signData(Buffer.from(FRAME_BUNDLE_SIGNATURE_PREFIX + code, 'utf-8'));
}

/** Whether `signature` (base64) is this key's Ed25519 signature of `bytes`. */
export async function verifyBytes(bytes: Uint8Array | string, signature: string): Promise<boolean> {
  const { publicKey } = await currentKeys();
  const data = typeof bytes === 'string' ? Buffer.from(bytes, 'utf-8') : Buffer.from(bytes);
  try {
    return nodeVerify(null, data, publicKey, Buffer.from(signature, 'base64'));
  } catch {
    return false;
  }
}

/** What a hybrid signature is for: the install of a bundle, or running it in a privileged frame. */
type SignatureUse = 'install' | 'frame';

const USE_CONTEXT: Record<SignatureUse, SignatureContext> = {
  install: SIGNATURE_CONTEXTS.pluginBundle,
  frame: SIGNATURE_CONTEXTS.privilegedFrameBundle,
};

/**
 * The hybrid signature of a statement (lib/plugin-sandbox/bundle-statement.ts)
 * for one use, or null where the server has no hybrid key. The context keeps
 * an install signature from passing as a frame signature, so no prefix needs
 * refusing here.
 */
export async function signStatementHybrid(statement: string, use: SignatureUse): Promise<BundleSignature | null> {
  const { composite } = await currentKeys();
  if (!composite) return null;
  const { signComposite } = await pqc();
  return { alg: ALG_MLDSA65_ED25519, statement, signature: toBase64(await signComposite(composite.secretKey, utf8(statement), USE_CONTEXT[use])) };
}

/** Whether `signature` is this server's hybrid signature of its statement for `use`. */
export async function verifyStatementHybrid(signature: BundleSignature, use: SignatureUse): Promise<boolean> {
  const { composite } = await currentKeys();
  if (!composite || signature.alg !== ALG_MLDSA65_ED25519 || typeof signature.statement !== 'string') return false;
  try {
    const { verifyComposite } = await pqc();
    return await verifyComposite(composite.publicKey, utf8(signature.statement), fromBase64(signature.signature), USE_CONTEXT[use]);
  } catch {
    return false;
  }
}

/** Force a re-read on next access. Used after operator rotates the key. */
export function invalidatePluginSigningCache(): void {
  const g = signingGlobals();
  g.cached = null;
  g.init = null;
  g.generation++;
}
