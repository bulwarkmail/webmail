// The one-time signing of installed plugin bundles at start, the admin's
// "Sign as installed", and the state of plugin signing for the plugins page.
//
// Installs from 1.10.0 to 1.14.2 stored no `<id>.sig`; the server used to sign
// such a bundle on its first request. That signed whatever the store held at
// the time. Now it happens once, at the first start of this version: every
// stored bundle without a usable `<id>.sig` is signed, then a marker records
// that it is done. After it a bundle without a valid signature is refused and
// listed on the plugins page.
//
// The hybrid signatures follow the same rule, once per hybrid key: when a
// hybrid key is new (first start with it, or a new key after a rotation),
// every bundle whose stored Ed25519 signature verifies gets its hybrid
// signature, and the marker records the key. Its statement takes version,
// tier, permissions and lists from the registry entry, which the Ed25519
// signature does not cover; that trust is limited to this one run per key.
//
// The marker lives with the keys, where whoever can change it can read the
// keys anyway: `plugin-signature-backfill.json` in the admin config dir next
// to plugin-signing.key, or kv `plugin-signature-backfill` next to
// `plugin-signing-key` in the shared store. Never in the admin state dir or
// next to the bundles: deleting or rewriting the marker would otherwise make
// the next start sign whatever the store holds. When either key comes from a
// *_FILE variable, nothing can record "done" out of reach, so no pass runs at
// all: the plugins page lists those plugins, and the admin signs them with
// "Sign as installed" after seeing what each one is.

import { createHash } from 'node:crypto';
import { logger } from '@/lib/logger';
import { getStore } from '@/lib/shared-store';
import { adminConfigDocs, isStoreUnavailable } from './admin-store';
import { isConfigReadOnly } from './paths';
import { getPluginBundle, getPluginRegistry, withRegistryLock, type RegistryLease, type ServerPlugin } from './plugin-registry';
import { pluginDocs } from './extension-store';
import {
  checkInstallSignatures,
  ed25519SignatureId,
  getPluginHybridSignature,
  hybridSignatureId,
  readEd25519Signature,
  readHybridSignature,
  signForInstall,
  statementFor,
  storeSignatures,
} from './plugin-bundle-signatures';
import { parseStatement, statementText } from '@/lib/plugin-sandbox/bundle-statement';
import { BACKFILL_MARKER_ID, BACKFILL_MARKER_KV, type KeySource } from './plugin-signing';


interface Marker {
  /** Bundles without an Ed25519 signature were signed once. */
  ed25519: boolean;
  /** The hybrid key (hybridKeyId) the bundles were signed with once, or null. */
  hybridKey: string | null;
}

/** Where the marker goes for keys from these places; null when a key is a *_FILE (no automatic pass). */
function markerPlace(sources: { ed25519: KeySource; hybrid: KeySource | null }): 'config' | 'store' | null {
  if (sources.ed25519 === 'file' || sources.hybrid === 'file') return null;
  return sources.ed25519;
}

async function readMarker(place: 'config' | 'store'): Promise<Marker | null> {
  const text = place === 'store'
    ? await getStore().kv.get(BACKFILL_MARKER_KV)
    : (await adminConfigDocs().get(BACKFILL_MARKER_ID))?.data.toString('utf-8') ?? null;
  if (text === null) return null;
  try {
    const marker = JSON.parse(text) as Partial<Marker>;
    return { ed25519: marker.ed25519 === true, hybridKey: typeof marker.hybridKey === 'string' ? marker.hybridKey : null };
  } catch {
    return null;
  }
}

async function writeMarker(place: 'config' | 'store', marker: Marker): Promise<void> {
  if (place === 'store') await getStore().kv.set(BACKFILL_MARKER_KV, JSON.stringify(marker));
  else await adminConfigDocs().put(BACKFILL_MARKER_ID, JSON.stringify(marker));
}

export interface BackfillResult {
  ed25519: number;
  hybrid: number;
}

/**
 * Run at start. Does nothing, and loads no key, while no plugin is
 * installed. Does nothing once the marker covers the current keys, and
 * nothing at all with a key from a *_FILE variable. Returns what it signed,
 * or null when it did not run.
 */
export async function signInstalledBundles(): Promise<BackfillResult | null> {
  const { plugins } = await getPluginRegistry();
  if (plugins.length === 0) return null;
  const { hybridKeyId, keySources, signBytes, signStatementHybrid, verifyBytes, verifyStatementHybrid } = await import('./plugin-signing');
  const place = markerPlace(await keySources());
  if (!place) return null;
  const marker = await readMarker(place);
  const hybridKey = await hybridKeyId();
  const needEd25519 = !marker?.ed25519;
  const needHybrid = hybridKey !== null && marker?.hybridKey !== hybridKey;
  if (!needEd25519 && !needHybrid) return null;
  if (isConfigReadOnly()) {
    logger.warn('[plugin-signing] the admin config is read-only, so installed plugins without a signature could not be signed; they are refused until they are installed again with a writable config');
    return null;
  }

  // A stored hybrid signature for this entry counts only under the current key (a new key replaces it).
  const holds = async (signature: Awaited<ReturnType<typeof getPluginHybridSignature>>) => !!signature && (await verifyStatementHybrid(signature, 'install'));
  const result: BackfillResult = { ed25519: 0, hybrid: 0 };
  for (const plugin of plugins) {
    let code: string | null;
    try {
      code = await getPluginBundle(plugin.id, plugin.bundleHash);
    } catch (error) {
      if (isStoreUnavailable(error)) throw error;
      code = null;
    }
    if (code === null) continue;
    let ed25519 = await readEd25519Signature(plugin.id);
    if (!ed25519 && needEd25519) {
      ed25519 = await signBytes(code);
      await pluginDocs().put(ed25519SignatureId(plugin.id), ed25519);
      result.ed25519++;
    }
    if (needHybrid && ed25519 && (await verifyBytes(code, ed25519)) && !(await holds(await getPluginHybridSignature(plugin, code)))) {
      const hybrid = await signStatementHybrid(statementFor(plugin, code), 'install');
      if (hybrid) {
        await pluginDocs().put(hybridSignatureId(plugin.id), JSON.stringify(hybrid));
        result.hybrid++;
      }
    }
  }
  await writeMarker(place, { ed25519: true, hybridKey });
  return result;
}

/** What the admin sees of a refused plugin before signing it as installed. */
/** A plugin as the admin sees it: what it is now, or what it was signed as. */
export interface PluginShape {
  version: string;
  tier: string | null;
  permissions: string[];
  httpOrigins: string[];
  apiPostPaths: string[];
  frameOrigins: string[];
  /** The servers and kind of each credential it uses through the proxy. */
  credentials: string[];
  bundleHash: string;
}

/** What may differ between what a plugin was signed as and what it is now. */
export type ShapeField = 'version' | 'code' | 'tier' | 'permissions' | 'httpOrigins' | 'apiPostPaths' | 'frameOrigins' | 'credentials';

export interface RefusedPlugin {
  id: string;
  name: string;
  reason: string;
  /** Present when its code is there to sign. */
  details?: PluginShape & {
    /** What "Sign as installed" signs; sent back with the request, so nothing else gets signed. */
    statement: string;
    /**
     * What it was last signed as: its stored statement, when that verifies
     * under the current key. Null: never signed with the hybrid key, or with
     * a key this server no longer has.
     */
    signedAs: PluginShape | null;
    /**
     * What differs from what was signed. 'code' alone when only the
     * Ed25519 signature is there to tell (it covers the code).
     */
    changes: ShapeField[];
  };
}

type SigningState = Awaited<ReturnType<typeof import('./plugin-signing').signingState>>;

export type PluginSigningStatus = (SigningState | { state: 'none' }) & { refused: RefusedPlugin[] };

/**
 * For the admin's plugins page: how plugins are signed, and which installed
 * ones are refused and why. With no plugin installed: `none`, and no key is
 * loaded or made.
 */
export async function pluginSigningStatus(): Promise<PluginSigningStatus> {
  const { plugins } = await getPluginRegistry();
  if (plugins.length === 0) return { state: 'none', refused: [] };
  const { signingState } = await import('./plugin-signing');
  const state = await signingState();
  const refused: RefusedPlugin[] = [];
  if (state.state !== 'broken') {
    for (const plugin of plugins) {
      const found = await refusalOf(plugin);
      if (found) refused.push(found);
    }
  }
  return { ...state, refused };
}

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

function credentialSummary(credentials: ServerPlugin['credentials']): string[] {
  return Object.entries(credentials ?? {}).map(([id, spec]) => {
    const where = spec.origin ?? ('originKey' in spec && spec.originKey ? `the server in setting ${spec.originKey}` : 'a server the user enters');
    return `${id}: ${spec.scope} ${spec.inject.type} for ${where}`;
  });
}

const sortedJson = (value: unknown) => JSON.stringify(Array.isArray(value) ? [...value].sort() : value ?? null);

/** The fields in which `now` differs from `then`. */
function changedFields(then: PluginShape, now: PluginShape, credentialsThen: unknown, credentialsNow: unknown): ShapeField[] {
  const out: ShapeField[] = [];
  if (then.version !== now.version) out.push('version');
  if (then.bundleHash !== now.bundleHash) out.push('code');
  if (then.tier !== now.tier) out.push('tier');
  for (const field of ['permissions', 'httpOrigins', 'apiPostPaths', 'frameOrigins'] as const) {
    if (sortedJson(then[field]) !== sortedJson(now[field])) out.push(field);
  }
  if (statementText({ id: '', version: '', bundleHash: '', credentials: credentialsThen }) !== statementText({ id: '', version: '', bundleHash: '', credentials: credentialsNow })) {
    out.push('credentials');
  }
  return out;
}

/** What the stored hybrid signature says this plugin was signed as, when it verifies under the current key. */
async function signedShape(plugin: ServerPlugin): Promise<{ shape: PluginShape; credentials: unknown } | null> {
  const stored = await readHybridSignature(plugin.id);
  const statement = parseStatement(stored?.statement);
  if (!stored || !statement || statement.id !== plugin.id) return null;
  const { verifyStatementHybrid } = await import('./plugin-signing');
  if (!(await verifyStatementHybrid(stored, 'install'))) return null;
  return {
    shape: {
      version: statement.version,
      tier: statement.tier,
      permissions: statement.permissions,
      httpOrigins: statement.httpOrigins,
      apiPostPaths: statement.apiPostPaths,
      frameOrigins: statement.frameOrigins,
      credentials: credentialSummary(statement.credentials as ServerPlugin['credentials']),
      bundleHash: statement.bundleHash,
    },
    credentials: statement.credentials,
  };
}

async function refusalOf(plugin: ServerPlugin): Promise<RefusedPlugin | null> {
  let code: string | null;
  try {
    code = await getPluginBundle(plugin.id, plugin.bundleHash);
  } catch (error) {
    if (isStoreUnavailable(error)) throw error;
    return { id: plugin.id, name: plugin.name, reason: 'its stored code does not match its entry' };
  }
  if (code === null) return { id: plugin.id, name: plugin.name, reason: 'its code is missing' };
  const check = await checkInstallSignatures(plugin, code);
  if (check.ok) return null;
  const base = { id: plugin.id, name: plugin.name, reason: check.reason };
  if (typeof plugin.version !== 'string') return base;
  const now: PluginShape = {
    version: plugin.version,
    tier: plugin.tier ?? null,
    permissions: strings(plugin.permissions),
    httpOrigins: strings(plugin.httpOrigins),
    apiPostPaths: strings(plugin.apiPostPaths),
    frameOrigins: strings(plugin.frameOrigins),
    credentials: credentialSummary(plugin.credentials),
    bundleHash: createHash('sha256').update(code).digest('hex'),
  };
  const signed = await signedShape(plugin);
  const changes: ShapeField[] = signed
    ? changedFields(signed.shape, now, signed.credentials, plugin.credentials)
    : check.reason === 'its signature does not match its code' ? ['code'] : [];
  return { ...base, details: { ...now, statement: statementFor(plugin, code), signedAs: signed?.shape ?? null, changes } };
}

/** A plugin could not be signed as installed; the message says which and why. */
export class SignAsInstalledError extends Error {
  constructor(message: string, readonly status: 404 | 409) {
    super(message);
    this.name = 'SignAsInstalledError';
  }
}

/**
 * The admin's "Sign as installed": sign each plugin's stored code and entry
 * as they are, once the admin has seen them. `statement` is what the page
 * showed; a plugin whose code or entry changed since is refused, so only
 * what the admin saw gets signed. Checks every plugin before signing any.
 */
export async function signAsInstalled(requested: Array<{ id: string; statement: string }>): Promise<Array<{ id: string; version: string; bundleHash: string }>> {
  // Under the registry's write lock: an install or update can't land between the check and the
  // write, which would leave the new version with the old one's signatures.
  return withRegistryLock('plugins', (lease) => signAsInstalledNow(requested, lease));
}

async function signAsInstalledNow(requested: Array<{ id: string; statement: string }>, lease: RegistryLease): Promise<Array<{ id: string; version: string; bundleHash: string }>> {
  const { plugins } = await getPluginRegistry();
  const work: Array<{ plugin: ServerPlugin; code: string }> = [];
  for (const { id, statement } of requested) {
    const plugin = plugins.find((p) => p.id === id);
    if (!plugin) throw new SignAsInstalledError(`Plugin ${id} is not installed`, 404);
    const code = await getPluginBundle(plugin.id, plugin.bundleHash);
    if (code === null) throw new SignAsInstalledError(`The code of plugin ${id} is missing; install it again`, 409);
    if (typeof plugin.version !== 'string' || statementFor(plugin, code) !== statement) {
      throw new SignAsInstalledError(`Plugin ${id} changed since the list was shown; reload the page and check it again`, 409);
    }
    work.push({ plugin, code });
  }
  const signed: Array<{ id: string; version: string; bundleHash: string }> = [];
  await lease.assertHeld();
  for (const { plugin, code } of work) {
    await storeSignatures(plugin.id, await signForInstall(plugin, code));
    signed.push({ id: plugin.id, version: plugin.version, bundleHash: createHash('sha256').update(code).digest('hex') });
  }
  return signed;
}
