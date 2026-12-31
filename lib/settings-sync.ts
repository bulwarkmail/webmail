import { createHash } from 'node:crypto';
import path from 'node:path';
import { logger } from '@/lib/logger';
import { isSessionPayload } from '@/lib/auth/crypto';
import { ENVELOPE_MIN_LENGTH, openEnvelope, sealEnvelope, sessionKey } from '@/lib/auth/envelope';
import { takeOver } from '@/lib/auth/stored-name';
import { getStore, type CollectionOptions } from '@/lib/shared-store';
import { isStoreUnavailable, isStoredDataUnreadable, StoredDataUnreadableError } from '@/lib/stored-data-errors';
import { moveUnreadableAside } from '@/lib/stored-data-quarantine';

type Settings = Record<string, unknown>;

export function getSettingsDir(): string {
  return process.env.SETTINGS_DATA_DIR || path.join(process.cwd(), 'data', 'settings');
}

/** The document id of an account's settings: sha256 of `user:server`, hex. */
export function settingsId(username: string, serverUrl: string): string {
  return createHash('sha256').update(`${username}:${serverUrl}`).digest('hex');
}

const SETTINGS_FILE = /^[0-9a-f]{64}\.enc$/;

/**
 * One encrypted document per account (#1066). Local mode: today's
 * `<settings dir>/<id>.enc`, `iv‖tag‖ciphertext`. The account archives live
 * in a subfolder of the same dir and are not part of this collection.
 */
export const SETTINGS_COLLECTION: CollectionOptions = {
  local: {
    dir: () => getSettingsDir(),
    file: (id) => `${id}.enc`,
    idOf: (relative) => (SETTINGS_FILE.test(relative) ? relative.slice(0, -'.enc'.length) : null),
  },
};

function collection() {
  return getStore().collection('settings', SETTINGS_COLLECTION);
}

/**
 * What the document is, in its `p` field: a user picks everything else in
 * it, and it must never open as a remembered session, which is sealed the
 * same way (isSessionPayload in lib/auth/crypto.ts). Set over whatever the
 * settings hold under that name, and taken off when they are read.
 */
const SETTINGS_PURPOSE = 'synced-settings';

function encryptSettings(settings: Settings): Buffer {
  return sealEnvelope(sessionKey(), JSON.stringify({ ...settings, p: SETTINGS_PURPOSE }));
}

/**
 * Settings from stored bytes. Too short to hold anything reads as nothing
 * stored, as it always has; bytes that don't decrypt, or hold a remembered
 * session, throw StoredDataUnreadableError.
 */
function decryptSettings(data: Buffer): Settings | null {
  if (data.length < ENVELOPE_MIN_LENGTH) return null;
  const key = sessionKey();
  try {
    const opened: unknown = JSON.parse(openEnvelope(key, data));
    if (isSessionPayload(opened)) throw new Error('Not settings');
    if (!opened || typeof opened !== 'object' || (opened as Settings).p !== SETTINGS_PURPOSE) return opened as Settings | null;
    const { p: _purpose, ...settings } = opened as Settings;
    return settings;
  } catch (error) {
    logger.warn('Failed to decrypt user settings', { error: error instanceof Error ? error.message : 'Unknown error' });
    throw new StoredDataUnreadableError('settings', { cause: error });
  }
}

/**
 * The user's stored settings, or null when none are stored. Settings that
 * don't decrypt (written with another session secret) read as none too; the
 * next save moves them aside before it writes (see updateUserSettings). A
 * file that can't be read throws StoredDataUnreadableError, a shared store
 * that can't be reached StoreUnavailableError.
 */
export async function loadUserSettings(username: string, serverUrl: string): Promise<Settings | null> {
  let stored;
  try {
    stored = await collection().get(settingsId(username, serverUrl));
  } catch (error) {
    if (isStoreUnavailable(error)) throw error;
    logger.warn('Failed to read user settings', { error: error instanceof Error ? error.message : 'Unknown error' });
    throw new StoredDataUnreadableError('settings', { cause: error });
  }
  if (!stored) return null;
  try {
    return decryptSettings(stored.data);
  } catch (error) {
    if (isStoredDataUnreadable(error)) return null;
    throw error;
  }
}

/** What lies under an earlier name of the same person goes to `username` (takeOver). What can't be read stays, and doesn't keep another name's from coming. */
export async function takeOverSettings(username: string, earlier: string[], serverUrl: string): Promise<void> {
  if (earlier.length === 0) return;
  await takeOver(collection(), settingsId(username, serverUrl), earlier.map((name) => settingsId(name, serverUrl)), (data) => {
    try {
      return decryptSettings(data) ? data : null;
    } catch {
      return null;
    }
  });
}

/** How much is stored for the user's settings, in bytes; 0 for nothing, or when it can't be read. */
export async function storedSettingsBytes(username: string, serverUrl: string): Promise<number> {
  const stored = await collection().get(settingsId(username, serverUrl)).catch(() => null);
  return stored?.data.length ?? 0;
}

/**
 * Read, change and write the user's settings in one step, so a save that
 * lands at the same time (another tab, another replica) isn't lost: `change`
 * gets what is stored now (null for nothing) and returns what to store. It
 * may run more than once.
 *
 * Stored settings that don't decrypt are moved aside first (kept next to
 * the original as `.unreadable-<time>`, never overwritten), and the save
 * goes on as if nothing was stored.
 */
export async function updateUserSettings(
  username: string,
  serverUrl: string,
  change: (stored: Settings | null) => Settings,
): Promise<void> {
  const docs = collection();
  const id = settingsId(username, serverUrl);
  for (let attempt = 0; ; attempt++) {
    try {
      await docs.update(id, (current) => encryptSettings(change(current ? decryptSettings(current) : null)));
      return;
    } catch (error) {
      if (!isStoredDataUnreadable(error) || attempt >= 2) throw error;
      const current = await docs.get(id);
      if (current) await moveUnreadableAside(docs, id, current, path.join(getSettingsDir(), `${id}.enc`), 'settings');
    }
  }
}

export async function deleteUserSettings(username: string, serverUrl: string): Promise<void> {
  try {
    await collection().delete(settingsId(username, serverUrl));
  } catch (error) {
    if (isStoreUnavailable(error)) throw error;
    logger.warn('Failed to delete user settings', { error: error instanceof Error ? error.message : 'Unknown error' });
  }
}
