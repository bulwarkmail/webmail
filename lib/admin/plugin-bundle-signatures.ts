// The signatures of installed plugin bundles, stored next to them in the
// plugins collection (extension-store.ts):
//
//   <id>.sig       Ed25519 over the bundle bytes, base64; what clients of
//                  older versions check (stored since 1.15.0)
//   <id>.sig.json  { "alg": "mldsa65-ed25519", "statement", "signature" }:
//                  the hybrid signature of the bundle's statement
//                  (lib/plugin-sandbox/bundle-statement.ts)
//
// Signatures are made when an admin installs or updates a plugin, and by the
// one-time backfill at the first start of this version
// (plugin-signature-backfill.ts). Never on request: anyone who can write the
// bundle store could otherwise swap a bundle, drop its signature and have the
// server sign the new code. A frame signature (protocol.ts) is made on
// request, but only for code whose install signature holds.

import { createHash } from 'node:crypto';
import { deleteDocIfThere, pluginDocs } from './extension-store';
import { isStoreUnavailableError } from '@/lib/shared-store';
import { getCachedBundle } from './bundle-cache';
import { EXTENSION_ID_RE } from './extension-id';
import { ALG_ED25519, ALG_MLDSA65_ED25519 } from '@/lib/pqc/ids';
import { parseStatement, statementText, type BundleStatement } from '@/lib/plugin-sandbox/bundle-statement';
import type { BundleSignature } from '@/lib/plugin-sandbox/protocol';
import { errorMessage } from '@/lib/error-message';

/** The registry fields a statement names (bundle-statement.ts). */
export interface SignedPlugin {
  id: string;
  version: string;
  tier?: string;
  permissions?: unknown;
  httpOrigins?: unknown;
  apiPostPaths?: unknown;
  frameOrigins?: unknown;
  credentials?: unknown;
  /** Set by getPluginRegistry on an entry whose shape entryDamage refused; its lists are emptied then. */
  damaged?: string;
}

const ED25519_SIGNATURE_RE = /^[A-Za-z0-9+/]{86}==$/;

export const ed25519SignatureId = (id: string) => `${id}.sig`;
export const hybridSignatureId = (id: string) => `${id}.sig.json`;

/** SHA-256 of a bundle's UTF-8 bytes, lowercase hex: its `bundleHash`. */
export const sha256Hex = (code: string) => createHash('sha256').update(code).digest('hex');
const signing = () => import('./plugin-signing');

/** The strings of a registry list; anything else in it, or no list, is left out. */
export const stringList = (value: unknown): string[] => (Array.isArray(value) ? value.filter((p): p is string => typeof p === 'string') : []);

const isStringList = (value: unknown): value is string[] => Array.isArray(value) && value.every((v) => typeof v === 'string');

/**
 * What is wrong with a registry entry's shape, or null: a list field that is
 * there but not a list of strings, or credentials that aren't an object. The
 * signer and the browser would read such a field differently (a string's
 * `.includes` is a substring test), so it is never signed and never loaded.
 * A missing permissions list means none, on both sides.
 */
export function entryDamage(plugin: SignedPlugin): string | null {
  if (typeof plugin.damaged === 'string' && plugin.damaged) return plugin.damaged;
  if (plugin.permissions !== undefined && !isStringList(plugin.permissions)) return 'permissions is not a list';
  for (const field of ['httpOrigins', 'apiPostPaths', 'frameOrigins'] as const) {
    if (plugin[field] !== undefined && !isStringList(plugin[field])) return `${field} is not a list`;
  }
  const credentials = plugin.credentials;
  if (credentials !== undefined && (credentials === null || typeof credentials !== 'object' || Array.isArray(credentials))) return 'credentials is not an object';
  return null;
}

/** A registry entry whose shape entryDamage refuses. */
export class DamagedEntryError extends Error {
  constructor(readonly damage: string) {
    super(`The plugin's registry entry is damaged: ${damage}. Install it again.`);
    this.name = 'DamagedEntryError';
  }
}

/** The statement for this registry entry and these bytes. Throws DamagedEntryError for a damaged entry. */
export function statementFor(plugin: SignedPlugin, code: string): string {
  const damage = entryDamage(plugin);
  if (damage) throw new DamagedEntryError(damage);
  return statementText({
    id: plugin.id,
    version: plugin.version,
    bundleHash: sha256Hex(code),
    tier: plugin.tier ?? null,
    permissions: stringList(plugin.permissions),
    httpOrigins: stringList(plugin.httpOrigins),
    apiPostPaths: stringList(plugin.apiPostPaths),
    frameOrigins: stringList(plugin.frameOrigins),
    credentials: plugin.credentials,
  });
}

/**
 * Signing failed, so nothing was installed: no key, a broken key file, a
 * replica with other keys. The message says why and what to do.
 */
export class PluginSigningError extends Error {
  readonly code = 'plugin-signing-failed';
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PluginSigningError';
  }
}

export function isPluginSigningError(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'plugin-signing-failed';
}

export interface InstallSignatures {
  ed25519: string;
  /** Null only where the server has no hybrid key (read-only config without one). */
  hybrid: BundleSignature | null;
}

/** The signatures of an install or update. Throws PluginSigningError (or the store's outage) instead of installing unsigned. */
export async function signForInstall(plugin: SignedPlugin, code: string): Promise<InstallSignatures> {
  try {
    const { signBytes, signStatementHybrid } = await signing();
    return { ed25519: await signBytes(code), hybrid: await signStatementHybrid(statementFor(plugin, code), 'install') };
  } catch (err) {
    const detail = errorMessage(err);
    if (isStoreUnavailableError(err) && (err as { code?: unknown }).code !== 'plugin-signing-key-mismatch') throw err;
    throw new PluginSigningError(`The plugin was not installed, because it could not be signed: ${detail}`, { cause: err });
  }
}

export async function storeSignatures(id: string, signatures: InstallSignatures): Promise<void> {
  const docs = pluginDocs();
  await docs.put(ed25519SignatureId(id), signatures.ed25519);
  if (signatures.hybrid) await docs.put(hybridSignatureId(id), JSON.stringify(signatures.hybrid));
  else await deleteDocIfThere(pluginDocs(), hybridSignatureId(id));
}

export async function removeSignatures(id: string): Promise<void> {
  for (const doc of [ed25519SignatureId(id), hybridSignatureId(id)]) await deleteDocIfThere(pluginDocs(), doc);
}

async function readDoc(doc: string): Promise<string | null> {
  try {
    const stored = await pluginDocs().get(doc);
    return stored ? stored.data.toString('utf-8') : null;
  } catch (error) {
    if (isStoreUnavailableError(error)) throw error;
    return null;
  }
}

/** An Ed25519 signature file's text; a blank or broken file counts as none. */
export function parseEd25519Signature(text: string | null): string | null {
  const trimmed = text?.trim() ?? null;
  return trimmed && ED25519_SIGNATURE_RE.test(trimmed) ? trimmed : null;
}

/** A hybrid signature file's text, whatever it names; null when missing or broken. */
export function parseHybridSignature(text: string | null): BundleSignature | null {
  if (text === null) return null;
  try {
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.alg !== ALG_MLDSA65_ED25519 || typeof doc.statement !== 'string' || typeof doc.signature !== 'string') return null;
    return { alg: doc.alg, statement: doc.statement, signature: doc.signature };
  } catch {
    return null;
  }
}

/** The stored Ed25519 signature; a blank or broken file counts as none. */
export async function readEd25519Signature(id: string): Promise<string | null> {
  if (!EXTENSION_ID_RE.test(id)) return null;
  return parseEd25519Signature(await readDoc(ed25519SignatureId(id)));
}

/** The stored hybrid signature with its statement, whatever it names; null when missing or broken. */
export async function readHybridSignature(id: string): Promise<BundleSignature | null> {
  if (!EXTENSION_ID_RE.test(id)) return null;
  return parseHybridSignature(await readDoc(hybridSignatureId(id)));
}

/**
 * The Ed25519 signature made at install, as stored. `bundleHash` (the
 * registry entry's) lets shared mode answer from this replica's bundle
 * cache; only a signature that verifies for the cached code goes into it.
 */
export async function getPluginSignature(id: string, code: string, bundleHash?: string): Promise<string | null> {
  const cached = bundleHash ? getCachedBundle(bundleHash) : undefined;
  if (cached && cached.code === code && cached.signature !== undefined) return cached.signature;
  const stored = await readEd25519Signature(id);
  if (cached && cached.code === code && stored && (await ed25519Verifies(code, stored))) cached.signature = stored;
  return stored;
}

async function ed25519Verifies(code: string, signature: string): Promise<boolean> {
  try {
    return await (await signing()).verifyBytes(code, signature);
  } catch (err) {
    if (isStoreUnavailableError(err)) throw err;
    return false;
  }
}

/** The stored hybrid signature when its statement names this entry and these bytes, else null. */
export async function getPluginHybridSignature(plugin: SignedPlugin, code: string): Promise<BundleSignature | null> {
  if (entryDamage(plugin)) return null;
  const stored = await readHybridSignature(plugin.id);
  return stored && stored.statement === statementFor(plugin, code) ? stored : null;
}

export type InstallSignatureCheck =
  | { ok: true; statement: BundleStatement; signedStatement: boolean }
  | { ok: false; reason: string };

/** The signatures to hold an entry and code against: the stored ones, or a history snapshot's. */
export interface GivenSignatures {
  ed25519: string | null;
  hybrid: BundleSignature | null;
}

/**
 * Whether these signatures hold for this entry and these bytes: the Ed25519
 * one always, the hybrid one where the server has the hybrid key. With the
 * hybrid key everything the statement names is signed (`signedStatement`);
 * without it the tier, permissions and lists are only the registry's word.
 */
export async function checkSignatures(plugin: SignedPlugin, code: string, given: GivenSignatures): Promise<InstallSignatureCheck> {
  const damage = entryDamage(plugin);
  if (damage) return { ok: false, reason: `its registry entry is damaged: ${damage}` };
  const own = parseStatement(statementFor(plugin, code));
  if (!own) return { ok: false, reason: 'its registry entry is incomplete (no version)' };
  if (!given.ed25519) return { ok: false, reason: 'it has no signature' };
  if (!(await ed25519Verifies(code, given.ed25519))) return { ok: false, reason: 'its signature does not match its code' };
  const { hasHybridKey, verifyStatementHybrid } = await signing();
  if (!(await hasHybridKey())) return { ok: true, statement: own, signedStatement: false };
  if (!given.hybrid) return { ok: false, reason: 'it has no ML-DSA-65 signature' };
  if (given.hybrid.statement !== statementText(own)) {
    return { ok: false, reason: 'its ML-DSA-65 signature is for another version, tier, permissions, origins, credentials or code' };
  }
  if (!(await verifyStatementHybrid(given.hybrid, 'install'))) return { ok: false, reason: 'its ML-DSA-65 signature does not verify' };
  return { ok: true, statement: own, signedStatement: true };
}

/** checkSignatures with the stored signatures of an installed plugin. */
export async function checkInstallSignatures(plugin: SignedPlugin, code: string): Promise<InstallSignatureCheck> {
  return checkSignatures(plugin, code, { ed25519: await readEd25519Signature(plugin.id), hybrid: await readHybridSignature(plugin.id) });
}

/**
 * Whether the browser runs a plugin of this tier and these permissions in a
 * privileged frame at all (lib/plugin-sandbox/tier.ts). A plugin it refuses
 * there gets no frame signature either, so its code never runs on the plugin
 * origin, next to what the privileged plugins keep.
 */
function runsPrivileged(plugin: { tier?: string | null; permissions?: unknown }): boolean {
  return plugin.tier === 'privileged' && Array.isArray(plugin.permissions) && plugin.permissions.includes('crypto:full');
}

/**
 * The signatures a privileged frame checks before it runs this code, one per
 * algorithm. Only for code whose install signatures hold, and decided on the
 * signed statement's tier and permissions where there is one. Empty when the
 * plugin doesn't run privileged or a signature can't be made; a replica with
 * other keys throws. `trusted`: a dev plugin from PLUGIN_DEV_DIR, signed as
 * served. `hybrid: false`: the Ed25519 one alone.
 */
export async function frameSignatures(plugin: SignedPlugin, code: string, opts: { trusted?: boolean; hybrid?: boolean } = {}): Promise<BundleSignature[]> {
  if (entryDamage(plugin) || !runsPrivileged(plugin)) return [];
  let statement = statementFor(plugin, code);
  if (!opts.trusted) {
    const check = await checkInstallSignatures(plugin, code);
    if (!check.ok || !runsPrivileged(check.statement)) return [];
    statement = statementText(check.statement);
  }
  const { signPrivilegedFrameBundle, signStatementHybrid } = await signing();
  const out: BundleSignature[] = [];
  out.push({ alg: ALG_ED25519, signature: await signPrivilegedFrameBundle(code) });
  const hybrid = opts.hybrid === false ? null : await signStatementHybrid(statement, 'frame');
  if (hybrid) out.push(hybrid);
  return out;
}

/** Hybrid signatures already verified, by their text: the proxy asks every few seconds. */
const VERIFIED_KEY = Symbol.for('bulwark.admin.verifiedStatements');
function verifiedStatements(): Set<string> {
  const g = globalThis as typeof globalThis & { [VERIFIED_KEY]?: Set<string> };
  return (g[VERIFIED_KEY] ??= new Set());
}

/**
 * Whether an installed plugin's frame origins (the host's frame-src) are the
 * ones its signed statement names, for its registry version and bundle hash.
 * Reads the signature file, not the bundle. True on a server without the
 * hybrid key: the Ed25519 signature covers the code only.
 */
export function frameOriginsSigned(plugin: SignedPlugin & { bundleHash?: string }): Promise<boolean> {
  return statementCovers(plugin, (statement) => sameList(statement.frameOrigins, plugin.frameOrigins));
}

/** The same for the tier and permissions, which decide on the camera and microphone in the page's header. */
export function permissionsSigned(plugin: SignedPlugin & { bundleHash?: string }): Promise<boolean> {
  return statementCovers(plugin, (statement) => statement.tier === (plugin.tier ?? null) && sameList(statement.permissions, plugin.permissions));
}

/** Whether a signed list and the registry's name the same entries. */
function sameList(signed: readonly string[], listed: unknown): boolean {
  return JSON.stringify([...signed].sort()) === JSON.stringify([...new Set(stringList(listed))].sort());
}

async function statementCovers(
  plugin: SignedPlugin & { bundleHash?: string },
  covers: (statement: NonNullable<ReturnType<typeof parseStatement>>) => boolean,
): Promise<boolean> {
  if (entryDamage(plugin)) return false;
  const { hasHybridKey, verifyStatementHybrid } = await signing();
  if (!(await hasHybridKey())) return true;
  const stored = await readHybridSignature(plugin.id);
  const statement = parseStatement(stored?.statement);
  if (!stored || !statement || statement.id !== plugin.id || statement.version !== plugin.version || statement.bundleHash !== plugin.bundleHash) return false;
  if (!covers(statement)) return false;
  const verified = verifiedStatements();
  const key = `${stored.statement}
${stored.signature}`;
  if (verified.has(key)) return true;
  if (!(await verifyStatementHybrid(stored, 'install'))) return false;
  if (verified.size > 1000) verified.clear();
  verified.add(key);
  return true;
}
