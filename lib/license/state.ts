import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { logger } from '@/lib/logger';
import { getStore, type CollectionOptions } from '@/lib/shared-store';
import { isStoreUnavailable, StoredDataUnreadableError } from '@/lib/stored-data-errors';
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
export const LICENSE_COLLECTION: CollectionOptions = {
  local: {
    dir: () => getDir(),
    idOf: (relative) => (relative === 'state.json' ? relative : null),
  },
};

export const STATE_DOC = 'state.json';

function docs() {
  return getStore().collection('license', LICENSE_COLLECTION);
}

const DEFAULTS: LicenseStateFile = {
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
};

function parse(data: Buffer): LicenseStateFile {
  const stored = JSON.parse(data.toString('utf8')) as Partial<LicenseStateFile>;
  return { ...DEFAULTS, ...stored, notices: Array.isArray(stored.notices) ? stored.notices : [] };
}

function serialize(state: LicenseStateFile): string {
  return JSON.stringify(state, null, 2);
}

/** The stored state, or the defaults. Throws StoreUnavailableError when the shared store is down. */
export async function loadState(): Promise<LicenseStateFile> {
  try {
    const current = await docs().get(STATE_DOC);
    return current ? parse(current.data) : { ...DEFAULTS };
  } catch (err) {
    if (isStoreUnavailable(err)) throw err;
    // Unreadable is not missing: answer as if there were no licence, and
    // leave the file alone so a passing read error can't throw it away.
    logger.warn('license: state read failed', { error: err instanceof Error ? err.message : String(err) });
    return { ...DEFAULTS };
  }
}

/**
 * Change some fields against what is stored now. `change` may run more than
 * once. A state file that doesn't parse throws StoredDataUnreadableError and
 * stays as it is.
 */
export async function updateState(change: (state: LicenseStateFile) => void): Promise<LicenseStateFile> {
  let next: LicenseStateFile = { ...DEFAULTS };
  await docs().update(STATE_DOC, (current) => {
    let state: LicenseStateFile;
    try {
      state = current ? parse(current) : { ...DEFAULTS };
    } catch (err) {
      throw new StoredDataUnreadableError('licence state', { cause: err });
    }
    change(state);
    next = state;
    return serialize(state);
  });
  return next;
}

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
