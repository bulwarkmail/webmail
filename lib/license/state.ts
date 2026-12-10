import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { getStore } from '@/lib/shared-store';
import { jsonStateDoc, stateCollection } from '@/lib/server/json-state-doc';
import { isNoThirdPartyTrafficOn } from '@/lib/admin/third-party-mode';
import { DEFAULT_LICENSE_SERVER, type LicenseStateFile, type SyncSetting } from './types';

function getDir(): string {
  return process.env.LICENSE_DATA_DIR || path.join(process.cwd(), 'data', 'license');
}

/**
 * `state.json`: the licence, the installation id and the sync state. Local
 * mode: a file in the licence dir. Shared mode: one copy for the deployment,
 * so every replica shows the same licence.
 */
export const LICENSE_COLLECTION = stateCollection(getDir);

const stateDoc = jsonStateDoc<LicenseStateFile>({
  docs: () => getStore().collection('license', LICENSE_COLLECTION),
  label: 'license',
  defaults: () => ({
    license: null,
    installationId: null,
    sync: 'on',
    installedAt: null,
    lastSyncAt: null,
    lastSyncOk: null,
    lastSyncError: null,
    nextScheduledAt: null,
    notices: [],
    cancelled: false,
    renews: false,
  }),
  normalize: (merged, stored) => ({ ...merged, notices: Array.isArray(stored.notices) ? stored.notices : [] }),
  // An unreadable state reads as no licence, and is never overwritten.
  unreadable: { mode: 'refuse', name: 'licence state' },
});

/**
 * The stored state, or the defaults (as if there were no licence) when it
 * can't be read. Throws StoreUnavailableError when the shared store is down.
 */
export const loadState = stateDoc.load;

/**
 * Change some fields against what is stored now. `change` may run more than
 * once. A state file that doesn't parse throws StoredDataUnreadableError and
 * stays as it is.
 */
export const updateState = stateDoc.update;

/** The installation id, made on first use. */
export async function ensureInstallationId(): Promise<string> {
  const existing = (await loadState()).installationId;
  if (existing) return existing;
  const fresh = randomUUID();
  // Of several replicas asking at once, all get the id the first one stored.
  const state = await updateState((next) => { next.installationId ??= fresh; });
  return state.installationId ?? fresh;
}

/**
 * The licence server. Only the environment can point it elsewhere, so
 * nothing an admin types in the panel decides where this server connects.
 */
export function licenseServerUrl(): string {
  const env = process.env.BULWARK_LICENSE_SERVER_URL?.trim();
  const url = env || DEFAULT_LICENSE_SERVER;
  return url.replace(/\/+$/, '');
}

function envSync(): SyncSetting | null {
  const v = (process.env.BULWARK_LICENSE_SYNC ?? '').toLowerCase();
  if (v === 'off' || v === 'false' || v === '0' || v === 'no') return 'off';
  return null;
}

export type SyncSource = 'no-third-party' | 'env' | 'file';

/**
 * Whether this server talks to the licence server: never in the
 * no-third-party mode, not with BULWARK_LICENSE_SYNC=off, otherwise what the
 * admin chose (on unless switched off).
 */
export async function effectiveSync(state?: LicenseStateFile): Promise<{ enabled: boolean; source: SyncSource }> {
  if (await isNoThirdPartyTrafficOn()) return { enabled: false, source: 'no-third-party' };
  if (envSync() === 'off') return { enabled: false, source: 'env' };
  const current = state ?? await loadState();
  return { enabled: current.sync !== 'off', source: 'file' };
}
