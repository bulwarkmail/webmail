/**
 * Plugin storage (`api.storage`) is kept per account.
 *
 * It used to live under `plugin:<pluginId>:<key>` for everyone signed in to
 * this browser, and stayed after signing out: a plugin running for the next
 * account (or the next person on a shared computer) read what it stored for
 * the previous one, e.g. quick-notes' notes on someone else's mail. Keys are
 * now `plugin:<pluginId>:@<accountId>:<key>`, and signing an account out
 * deletes its keys. Everything stays under `plugin:<pluginId>:`, so
 * uninstalling a plugin still removes all of it.
 *
 * Deliberately free of store imports: the auth store calls into it.
 */

import { AVATARS_PREFIX } from './host-keys';
import { matchingKeys, readText, removeKeys, writeText } from '@/lib/browser-storage';
import { isRecord } from '@/lib/is-record';
import { writeMakingRoom } from '@/lib/mail-traces';
import { readStoredJson, writeStoredJson } from '@/lib/stored-record';

const PLUGIN_PREFIX = 'plugin:';
/** Where plugin sync keeps its record per account (synced-prefs.ts). */
export const PLUGIN_SYNC_RECORD_PREFIX = 'plugin-sync:@';

function accountTag(accountId: string): string {
  return `@${encodeURIComponent(accountId)}:`;
}

/** Prefix of one plugin's keys for one account. */
export function pluginStoragePrefix(pluginId: string, accountId: string): string {
  return `${PLUGIN_PREFIX}${pluginId}:${accountTag(accountId)}`;
}

const claimed = new Set<string>();

/**
 * Hand keys written before storage was per account to the first account
 * that uses the plugin, once per page load.
 */
export function claimLegacyPluginStorage(pluginId: string, accountId: string): void {
  if (typeof window === 'undefined' || claimed.has(pluginId)) return;
  claimed.add(pluginId);
  const legacy = `${PLUGIN_PREFIX}${pluginId}:`;
  const scoped = pluginStoragePrefix(pluginId, accountId);
  try {
    const moves: [string, string][] = [];
    for (let i = 0; i < window.localStorage.length; i++) {
      const key = window.localStorage.key(i);
      // `@`: already per account; `!`: the host's own (hostOnlyPluginKey).
      if (key?.startsWith(legacy) && !key.startsWith(`${legacy}@`) && !key.startsWith(`${legacy}!`)) {
        moves.push([key, scoped + key.slice(legacy.length)]);
      }
    }
    for (const [from, to] of moves) {
      const value = window.localStorage.getItem(from);
      if (value !== null && window.localStorage.getItem(to) === null) window.localStorage.setItem(to, value);
      window.localStorage.removeItem(from);
    }
  } catch {
    // Storage unavailable.
  }
}

/**
 * Where the host keeps something about a plugin that the plugin must not
 * change, such as the addresses the user let it forward mail to:
 * `plugin:<pluginId>:!<name>:@<accountId>:`. A plugin's own keys always have
 * `@` right after its id, so api.storage can't reach these, and removing the
 * plugin or signing the account out still removes them.
 */
export function hostOnlyPluginKey(pluginId: string, accountId: string, name: string): string {
  return `${PLUGIN_PREFIX}${pluginId}:!${name}:${accountTag(accountId)}`;
}

/** An account's own settings for a plugin in this browser, its secrets included; null when it has none here. */
export function readAccountSettings(pluginId: string, accountId: string): Record<string, unknown> | null {
  const stored = readStoredJson<unknown>(hostOnlyPluginKey(pluginId, accountId, 'settings'));
  return isRecord(stored) ? stored : null;
}

/** False when the browser didn't take them (storage full or blocked): what was there before stays. */
export function writeAccountSettings(pluginId: string, accountId: string, settings: Record<string, unknown>): boolean {
  const key = hostOnlyPluginKey(pluginId, accountId, 'settings');
  writeStoredJson(key, settings);
  const kept = readText(key) === JSON.stringify(settings);
  if (!kept) console.warn(`[plugin-store] The browser did not store the settings of plugin "${pluginId}"`);
  return kept;
}

/** The account a key of {@link writeAccountSettings} is for; null for any other key. */
function settingsKeyAccount(key: string): string | null {
  const account = /^plugin:[^:]*:!settings:@([^:]*):$/.exec(key)?.[1];
  return account === undefined ? null : decodeURIComponent(account);
}

/**
 * Records the plugin system keeps for an account outside api.storage, in
 * memory or under keys of their own (the sender pictures plugins resolved,
 * the notices plugins drew in the reader). Each module registers how to
 * forget them; null is every account.
 */
const forgetters = new Set<(accountId: string | null) => void>();

export function onForgetPluginAccount(forget: (accountId: string | null) => void): () => void {
  forgetters.add(forget);
  return () => { forgetters.delete(forget); };
}

function runForgetters(accountId: string | null): void {
  for (const forget of forgetters) {
    try { forget(accountId); } catch { /* one failing must not keep the others' data */ }
  }
}

/** One value goes on under another key. In a storage without room for both, the old one goes first. False: neither place would have it, and it is back where it was. */
function moveText(key: string, to: string): boolean {
  const value = readText(key);
  if (value === null) return true;
  if (!writeMakingRoom(to, value)) {
    writeText(key, null);
    if (!writeMakingRoom(to, value)) {
      writeText(key, value);
      return false;
    }
  }
  writeText(key, null);
  return true;
}

/** What every plugin stored for one account goes on under another id (lib/offline/beside-store.ts). False when the storage is too full for something of it. */
export function movePluginStorage(from: string, to: string): boolean {
  runForgetters(from);
  const [tag, nextTag] = [`:${accountTag(from)}`, `:${accountTag(to)}`];
  try {
    const moved = matchingKeys((name) => name.startsWith(PLUGIN_PREFIX) && name.includes(tag)).map((key) => moveText(key, key.replace(tag, nextTag)));
    moved.push(moveText(PLUGIN_SYNC_RECORD_PREFIX + encodeURIComponent(from), PLUGIN_SYNC_RECORD_PREFIX + encodeURIComponent(to)));
    // Pictures come again.
    if (!moveText(AVATARS_PREFIX + from, AVATARS_PREFIX + to)) writeText(AVATARS_PREFIX + from, null);
    return !moved.includes(false);
  } catch {
    // Storage is blocked: nothing was kept there.
    return true;
  }
}

/**
 * Delete what every plugin stored for this account. `keepSettings`: its
 * session only ended, so its plugin settings wait for its next sign-in.
 */
export function clearPluginStorageForAccount(accountId: string, { keepSettings = false }: { keepSettings?: boolean } = {}): void {
  runForgetters(accountId);
  const tag = accountTag(accountId);
  const syncRecord = `${PLUGIN_SYNC_RECORD_PREFIX}${encodeURIComponent(accountId)}`;
  removeKeys((key) => {
    if (key === syncRecord || key === AVATARS_PREFIX + accountId) return true;
    if (!key.startsWith(PLUGIN_PREFIX) || (keepSettings && settingsKeyAccount(key) !== null)) return false;
    const idEnd = key.indexOf(':', PLUGIN_PREFIX.length);
    if (idEnd <= 0) return false;
    if (key.startsWith(tag, idEnd + 1)) return true;
    // A host-only key: `!<name>:` before the account tag.
    if (key[idEnd + 1] !== '!') return false;
    const nameEnd = key.indexOf(':', idEnd + 2);
    return nameEnd > 0 && key.startsWith(tag, nameEnd + 1);
  });
}

/** Delete all plugin storage: nobody is signed in any more. The settings of the accounts `keepSettingsOf` names wait for their next sign-in. */
export function clearAllPluginStorage(keepSettingsOf: (accountId: string) => boolean = () => false): void {
  runForgetters(null);
  const kept = (key: string) => {
    const account = settingsKeyAccount(key);
    return account !== null && keepSettingsOf(account);
  };
  removeKeys((key) => (key.startsWith(PLUGIN_PREFIX) && !kept(key)) || key.startsWith(PLUGIN_SYNC_RECORD_PREFIX) || key.startsWith(AVATARS_PREFIX));
  claimed.clear();
}
