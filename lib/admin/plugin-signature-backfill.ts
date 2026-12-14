// The one-time signing of installed plugin bundles at start, and the state of
// plugin signing for the admin's plugins page.
//
// Installs from 1.10.0 to 1.14.2 stored no `<id>.sig`; the server used to sign
// such a bundle on its first request. That signed whatever the store held at
// the time, so it now happens once, at the first start of this version: every
// stored bundle without a usable `<id>.sig` is signed, then a marker records
// that it is done (`plugin-signature-backfill.json` in the admin state dir, or
// in the shared store). After it a bundle without a valid signature is
// refused and listed on the plugins page for a reinstall.
//
// The hybrid signatures follow the same rule, once per hybrid key: when a
// hybrid key is new (first start with it, or a new key after a rotation),
// every bundle whose stored Ed25519 signature verifies gets its hybrid
// signature, and the marker records the key. Its statement takes version,
// tier and permissions from the registry entry, which the Ed25519 signature
// does not cover; that trust is limited to this one run per key.

import { logger } from '@/lib/logger';
import { adminStateDocs, isStoreUnavailable } from './admin-store';
import { isConfigReadOnly } from './paths';
import { getPluginBundle, getPluginRegistry, type ServerPlugin } from './plugin-registry';
import { pluginDocs } from './extension-store';
import {
  checkInstallSignatures,
  ed25519SignatureId,
  getPluginHybridSignature,
  hybridSignatureId,
  readEd25519Signature,
  statementFor,
} from './plugin-bundle-signatures';

export const BACKFILL_MARKER_ID = 'plugin-signature-backfill.json';

interface Marker {
  /** Bundles without an Ed25519 signature were signed once. */
  ed25519: boolean;
  /** The hybrid key (hybridKeyId) the bundles were signed with once, or null. */
  hybridKey: string | null;
}

async function readMarker(): Promise<Marker | null> {
  const doc = await adminStateDocs().get(BACKFILL_MARKER_ID);
  if (!doc) return null;
  try {
    const marker = JSON.parse(doc.data.toString('utf-8')) as Partial<Marker>;
    return { ed25519: marker.ed25519 === true, hybridKey: typeof marker.hybridKey === 'string' ? marker.hybridKey : null };
  } catch {
    return null;
  }
}

export interface BackfillResult {
  ed25519: number;
  hybrid: number;
}

/**
 * Run at start. Does nothing, and loads no key, while no plugin is
 * installed or once the marker covers the current keys. Returns what it
 * signed, or null when it did not run.
 */
export async function signInstalledBundles(): Promise<BackfillResult | null> {
  const { plugins } = await getPluginRegistry();
  if (plugins.length === 0) return null;
  const marker = await readMarker();
  const { hybridKeyId, signBytes, signStatementHybrid, verifyBytes, verifyStatementHybrid } = await import('./plugin-signing');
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
  await adminStateDocs().put(BACKFILL_MARKER_ID, JSON.stringify({ ed25519: true, hybridKey } satisfies Marker));
  return result;
}

export interface RefusedPlugin {
  id: string;
  name: string;
  reason: string;
}

export type PluginSigningStatus = Awaited<ReturnType<typeof import('./plugin-signing').signingState>> & { refused: RefusedPlugin[] };

/** For the admin's plugins page: how plugins are signed, and which installed ones are refused and why. */
export async function pluginSigningStatus(): Promise<PluginSigningStatus> {
  const { signingState } = await import('./plugin-signing');
  const state = await signingState();
  const refused: RefusedPlugin[] = [];
  if (state.state !== 'broken') {
    for (const plugin of (await getPluginRegistry()).plugins) {
      const reason = await refusalOf(plugin);
      if (reason) refused.push({ id: plugin.id, name: plugin.name, reason });
    }
  }
  return { ...state, refused };
}

async function refusalOf(plugin: ServerPlugin): Promise<string | null> {
  let code: string | null;
  try {
    code = await getPluginBundle(plugin.id, plugin.bundleHash);
  } catch (error) {
    if (isStoreUnavailable(error)) throw error;
    return 'its stored code does not match its entry';
  }
  if (code === null) return 'its code is missing';
  const check = await checkInstallSignatures(plugin, code);
  return check.ok ? null : check.reason;
}
