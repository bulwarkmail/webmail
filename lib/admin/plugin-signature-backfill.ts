// The one-time signing of installed plugin bundles at start, the admin's
// "Sign as installed", and the state of plugin signing for the plugins page.
//
// Installs from 1.10.0 to 1.14.2 stored no `<id>.sig`. Requests never sign
// (whatever the store holds at the time would get signed), so these are signed
// once, at the first start of this version: every stored bundle without a
// usable `<id>.sig` is signed, then a marker records that it is done. After it
// a bundle without a valid signature is refused and listed on the plugins page.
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

import { logger } from '@/lib/logger';
import { getStore } from '@/lib/shared-store';
import { adminConfigDocs, isStoreUnavailable } from './admin-store';
import { isConfigReadOnly } from './paths';
import { getPluginBundle, getPluginRegistry, isRegistryBusy, withRegistryLock, type RegistryLease, type ServerPlugin } from './plugin-registry';
import { pluginDocs } from './extension-store';
import {
  checkInstallSignatures,
  ed25519SignatureId,
  getPluginHybridSignature,
  hybridSignatureId,
  readEd25519Signature,
  readHybridSignature,
  sha256Hex,
  signForInstall,
  stringList,
  statementFor,
  storeSignatures,
} from './plugin-bundle-signatures';
import { canonicalCredentials, parseStatement } from '@/lib/plugin-sandbox/bundle-statement';
import type { Permission } from '@/lib/plugin-types';
import { grantedWithoutManifest } from '@/lib/plugin-sandbox/permissions';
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
export async function signInstalledBundles(opts: { retryAfterMs?: number } = {}): Promise<BackfillResult | null> {
  // Under the registry's write lock, like an install: an update can't land between
  // reading a bundle and writing its signatures. Another replica in the middle of a
  // change can hold it for longer than a change waits: then once more after a pause.
  const run = () => withRegistryLock('plugins', (lease) => signInstalledBundlesNow(lease));
  try {
    return await run();
  } catch (error) {
    if (!isRegistryBusy(error)) throw error;
    // The wait holds no process open: a server that ends meanwhile ends without the second try.
    const proceed = await new Promise<boolean>((resolve) => {
      const timer = setTimeout(() => { pendingRetry = null; resolve(true); }, opts.retryAfterMs ?? 60_000);
      timer.unref?.();
      pendingRetry = () => { clearTimeout(timer); pendingRetry = null; resolve(false); };
    });
    return proceed ? run() : null;
  }
}

/** Ends the wait of a pass that found the registry busy, if one waits: it returns null then. */
let pendingRetry: (() => void) | null = null;

/** Drops the pass's second try and its timer (tests; a server that ends needs nothing, the timer is unref'd). */
export function cancelSigningRetry(): void {
  pendingRetry?.();
}

async function signInstalledBundlesNow(lease: RegistryLease): Promise<BackfillResult | null> {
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
    // A damaged entry (getPluginRegistry) is never signed; the admin installs it again.
    if (plugin.damaged) continue;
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
      // In shared mode the lease could have run out while this replica stalled: then another
      // replica may be changing this plugin, and nothing is written.
      await lease.assertHeld();
      await pluginDocs().put(ed25519SignatureId(plugin.id), ed25519);
      result.ed25519++;
    }
    if (needHybrid && ed25519 && (await verifyBytes(code, ed25519)) && !(await holds(await getPluginHybridSignature(plugin, code)))) {
      const hybrid = await signStatementHybrid(statementFor(plugin, code), 'install');
      await lease.assertHeld();
      if (hybrid) {
        await pluginDocs().put(hybridSignatureId(plugin.id), JSON.stringify(hybrid));
        result.hybrid++;
      }
    }
  }
  await writeMarker(place, { ed25519: true, hybridKey });
  return result;
}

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

/**
 * What the stored signature files say about a refused plugin, as far as this
 * server can check. The store's writer can remove or replace those files,
 * so only `signed` proves anything; the other states say what is there.
 *
 * - signed: its statement verifies under the current key (signedAs).
 * - none: no statement file. With a valid Ed25519 signature that is a
 *   plugin not signed with ML-DSA-65 yet; without one, nothing this server
 *   can check.
 * - unreadable: a statement file that is there but doesn't parse.
 * - unverifiable: a statement for this plugin that doesn't verify under the
 *   current key: made with another key, or altered.
 * - other-plugin: a statement that names another plugin.
 */
export type SignatureRecord =
  | { kind: 'signed' }
  | { kind: 'none'; ed25519: 'valid' | 'missing' | 'mismatch' }
  | { kind: 'unreadable' }
  | { kind: 'unverifiable' }
  | { kind: 'other-plugin'; names: string };

export interface RefusedPlugin {
  id: string;
  name: string;
  reason: string;
  /** Present when its code is there to sign. */
  details?: PluginShape & {
    /** What "Sign as installed" signs; sent back with the request, so nothing else gets signed. */
    statement: string;
    record: SignatureRecord;
    /** What it was last signed as: its stored statement, when that verifies under the current key. */
    signedAs: PluginShape | null;
    /**
     * What differs from what was signed. 'code' alone when only the
     * Ed25519 signature is there to tell (it covers the code).
     */
    changes: ShapeField[];
    /** Whether it may be signed together with others (mayBeSignedTogether). */
    bulk: boolean;
    /**
     * What an admin-installed plugin of this id gets without listing it
     * (permissions.ts). Not in a signature, but it counts for `bulk`.
     */
    grantedById: Permission[];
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
  if (JSON.stringify(canonicalCredentials(credentialsThen)) !== JSON.stringify(canonicalCredentials(credentialsNow))) out.push('credentials');
  return out;
}

/** What the stored signature files say (SignatureRecord), with the signed shape when the statement verifies. */
async function signatureRecord(plugin: ServerPlugin, code: string): Promise<{ record: SignatureRecord; signed: { shape: PluginShape; credentials: unknown } | null }> {
  const stored = await readHybridSignature(plugin.id);
  const statement = parseStatement(stored?.statement);
  const { verifyBytes, verifyStatementHybrid } = await import('./plugin-signing');
  // A file that is there but can't be read is evidence too: not the same as none.
  if ((!stored || !statement) && (await pluginDocs().get(hybridSignatureId(plugin.id)))) return { record: { kind: 'unreadable' }, signed: null };
  if (!stored || !statement) {
    const ed25519 = await readEd25519Signature(plugin.id);
    const state = !ed25519 ? 'missing' : (await verifyBytes(code, ed25519)) ? 'valid' : 'mismatch';
    return { record: { kind: 'none', ed25519: state }, signed: null };
  }
  if (statement.id !== plugin.id) return { record: { kind: 'other-plugin', names: statement.id.slice(0, 80) }, signed: null };
  if (!(await verifyStatementHybrid(stored, 'install'))) return { record: { kind: 'unverifiable' }, signed: null };
  return {
    record: { kind: 'signed' },
    signed: {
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
    },
  };
}

/**
 * Which permissions a plugin may hold and still be signed together with
 * others, for "Sign as installed". `together`: it shows something, and the
 * permission hands it no user data and changes none: no
 * content, no count over the user's mail, no search. Every plugin still gets
 * what the implicit ui:observe and app:lifecycle carry (the page path with
 * message, contact and folder ids or names, the app's error messages), so
 * none is free of user data; the rule says "no permission that reads, sends
 * or changes user data", not "no user data". `alone`: it receives
 * the user's data, sends, writes, changes the account or what the user sees,
 * or needs the privileged tier; such a plugin is signed on its own, after the
 * admin read its row. Data a plugin can read can leave the app without any
 * permission (api.ui.openExternalUrl opens any http(s) address on the user's
 * next click), so reading counts as `alone`. A slot's content props are gated
 * by the data permissions (lib/plugin-slot-catalog.ts), so a `ui:*` slot
 * permission alone hands the plugin no user data. A permission added to
 * ALL_PERMISSIONS has to be sorted here before this compiles; a name this
 * table doesn't know counts as `alone`.
 */
const SIGNING_TOGETHER: Record<Permission, 'together' | 'alone'> = {
  // Shows something; receives no user data.
  'app:lifecycle': 'together',
  'ui:observe': 'together',
  'ui:toolbar': 'together',
  'ui:app-top-banner': 'together',
  'ui:email-banner': 'together',
  'ui:email-footer': 'together',
  'ui:contact-cryptokeys': 'together',
  'ui:email-details': 'together',
  'ui:download-file': 'together',
  'ui:notices': 'together',
  'ui:fullscreen': 'together',
  'ui:composer-toolbar': 'together',
  'ui:composer-sidebar': 'together',
  'ui:sidebar-widget': 'together',
  'ui:settings-section': 'together',
  'ui:context-menu': 'together',
  'ui:navigation-rail': 'together',
  'ui:calendar-action': 'together',
  'ui:message-list': 'together',
  'ui:contacts': 'together',
  'ui:tasks': 'together',
  'ui:files': 'together',
  'ui:commands': 'together',
  'ui:app-page': 'together',
  'ui:side-panel': 'together',
  // Receives the user's data.
  'email:read': 'alone',
  'email:blob-read': 'alone',
  'compose:read': 'alone',
  'compose:check': 'alone',
  'calendar:read': 'alone',
  'contacts:read': 'alone',
  'files:read': 'alone',
  'identity:read': 'alone',
  'filters:read': 'alone',
  'tasks:read': 'alone',
  'templates:read': 'alone',
  'vacation:read': 'alone',
  // Trusted senders' addresses, tag names.
  'settings:read': 'alone',
  // The display name.
  'security:read': 'alone',
  'account:read': 'alone',
  'directory:read': 'alone',
  // The username (an address) at sign-in.
  'auth:observe': 'alone',
  // Toasts' text: an event's title, another plugin's message.
  'ui:notifications': 'alone',
  // The keys of the app's shortcuts as the user presses them.
  'ui:keyboard': 'alone',
  // Tabs with any search and their unread counts: a count over the user's mail for any question.
  'ui:message-list-tabs': 'alone',
  // Sends or moves data out.
  'email:send': 'alone',
  'email:raw-send': 'alone',
  'email:forward': 'alone',
  'email:blob-write': 'alone',
  'http:fetch': 'alone',
  'http:post': 'alone',
  'http:proxy': 'alone',
  // Hands text the plugin holds to the translation service set up on this server.
  'translate': 'alone',
  // Writes, or changes the account or what the user sees.
  // Puts text at the caret of the user's open draft (insertText), with no click needed.
  'compose:open': 'alone',
  'email:write': 'alone',
  'email:render-takeover': 'alone',
  'compose:write': 'alone',
  'calendar:write': 'alone',
  'calendar:respond': 'alone',
  'contacts:write': 'alone',
  'files:write': 'alone',
  'identity:write': 'alone',
  'filters:write': 'alone',
  'tasks:write': 'alone',
  'templates:write': 'alone',
  'vacation:write': 'alone',
  'settings:write': 'alone',
  'settings:change': 'alone',
  'links:check': 'alone',
  'auth:emit': 'alone',
  'auth:impersonation-return': 'alone',
  'admin:config': 'alone',
  'ui:admin-page': 'alone',
  // The privileged tier.
  'crypto:full': 'alone',
  'keystore': 'alone',
  // Hears, sees or records the user and their screen.
  'media:microphone': 'alone',
  'media:camera': 'alone',
  'media:screen': 'alone',
};

/**
 * Whether a plugin may be signed together with others, without a question of
 * its own: the default tier, no embeds, web origins, API paths or
 * credentials, and no permission that reads, sends or changes user data
 * (SIGNING_TOGETHER). Everything else needs the admin to read its row.
 */
function mayBeSignedTogether(shape: PluginShape): boolean {
  return shape.tier !== 'privileged'
    && shape.credentials.length === 0 && shape.httpOrigins.length === 0 && shape.apiPostPaths.length === 0 && shape.frameOrigins.length === 0
    && shape.permissions.every(signsTogether);
}

/** Whether a plugin holding `permission` may be signed together with others (SIGNING_TOGETHER). */
export function signsTogether(permission: string): boolean {
  return Object.hasOwn(SIGNING_TOGETHER, permission) && SIGNING_TOGETHER[permission as Permission] === 'together';
}

async function refusalOf(plugin: ServerPlugin): Promise<RefusedPlugin | null> {
  // An entry of the wrong shape: nothing to sign; installing it again is the way back.
  if (plugin.damaged) return { id: plugin.id, name: plugin.name, reason: `its registry entry is damaged: ${plugin.damaged}` };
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
    permissions: stringList(plugin.permissions),
    httpOrigins: stringList(plugin.httpOrigins),
    apiPostPaths: stringList(plugin.apiPostPaths),
    frameOrigins: stringList(plugin.frameOrigins),
    credentials: credentialSummary(plugin.credentials),
    bundleHash: sha256Hex(code),
  };
  const { record, signed } = await signatureRecord(plugin, code);
  const changes: ShapeField[] = signed
    ? changedFields(signed.shape, now, signed.credentials, plugin.credentials)
    : record.kind === 'none' && record.ed25519 === 'mismatch' ? ['code'] : [];
  // What the plugin gets by its id counts like what it lists.
  const grantedById = grantedWithoutManifest(plugin.id).filter((p) => !now.permissions.includes(p));
  const bulk = record.kind === 'none' && changes.length === 0 && mayBeSignedTogether({ ...now, permissions: [...now.permissions, ...grantedById] });
  return { ...base, details: { ...now, statement: statementFor(plugin, code), record, signedAs: signed?.shape ?? null, changes, bulk, grantedById } };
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
    if (plugin.damaged) throw new SignAsInstalledError(`The registry entry of plugin ${id} is damaged (${plugin.damaged}); install it again. Nothing was signed`, 409);
    const code = await getPluginBundle(plugin.id, plugin.bundleHash);
    if (code === null) throw new SignAsInstalledError(`The code of plugin ${id} is missing; install it again`, 409);
    if (typeof plugin.version !== 'string' || statementFor(plugin, code) !== statement) {
      throw new SignAsInstalledError(`Plugin ${id} changed since the list was shown; reload the page and check it again`, 409);
    }
    // Several at once only for plugins that may be signed together (RefusedPlugin.bulk);
    // every other one is signed on its own, after its own question.
    if (requested.length > 1) {
      const refused = await refusalOf(plugin);
      if (refused && !refused.details?.bulk) {
        throw new SignAsInstalledError(`Plugin ${id} needs to be signed on its own, after reading what it is; nothing was signed`, 409);
      }
    }
    work.push({ plugin, code });
  }
  const signed: Array<{ id: string; version: string; bundleHash: string }> = [];
  await lease.assertHeld();
  for (const { plugin, code } of work) {
    await storeSignatures(plugin.id, await signForInstall(plugin, code));
    signed.push({ id: plugin.id, version: plugin.version, bundleHash: sha256Hex(code) });
  }
  return signed;
}
