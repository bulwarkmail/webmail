// A plugin's bundled translations (manifest `locales`), kept apart from the
// installed list. They are almost all of a plugin's record (with the official
// plugins about 1.9 MB of the 2 MB list), and the list (`plugin-storage`) is
// read and parsed while the app starts, before the mail list is drawn, and
// written again with every change to any plugin. Now each plugin's tables are
// a key of their own (`plugin-locales:<id>`), read when something needs them:
// the plugin's frame starting, its name and texts in Settings.
//
// Bound to the plugin's bundle (or version): tables of another build are not
// used. Removed with the plugin (host-keys.ts) and by a whole wipe.

import type { InstalledPlugin } from '../plugin-types';

type Tables = NonNullable<InstalledPlugin['locales']>;
type PluginRef = Pick<InstalledPlugin, 'id' | 'version' | 'bundleHash' | 'locales'>;

export const PLUGIN_LOCALES_PREFIX = 'plugin-locales:';

// A plugin's tables change only with a new version (they come with its package).
const stampOf = (plugin: Pick<InstalledPlugin, 'version' | 'bundleHash'>) => `${plugin.bundleHash ?? ''}|${plugin.version}`;

/** Tables read from storage, per plugin, with the build they belong to. */
const read = new Map<string, { stamp: string; tables: Tables | undefined }>();
/** The tables object last written per plugin. */
const written = new Map<string, Tables>();

/** A plugin's translations: those it carries, else the ones kept for its build. */
export function localesOf(plugin: PluginRef): Tables | undefined {
  if (plugin.locales) return plugin.locales;
  const stamp = stampOf(plugin);
  const known = read.get(plugin.id);
  if (known && known.stamp === stamp) return known.tables;
  let tables: Tables | undefined;
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(PLUGIN_LOCALES_PREFIX + plugin.id);
    const rec = raw ? JSON.parse(raw) as { stamp?: unknown; locales?: unknown } : null;
    if (rec && rec.stamp === stamp && rec.locales && typeof rec.locales === 'object') tables = rec.locales as Tables;
  } catch {
    tables = undefined;
  }
  read.set(plugin.id, { stamp, tables });
  return tables;
}

/** Keep the plugin's translations for the next page load (the installed list leaves them out). */
export function keepLocales(plugin: PluginRef): void {
  if (!plugin.locales || written.get(plugin.id) === plugin.locales) return;
  written.set(plugin.id, plugin.locales);
  const stamp = stampOf(plugin);
  read.set(plugin.id, { stamp, tables: plugin.locales });
  try {
    // The server's list hands new objects on every page load: kept already for this build, nothing to write.
    if (localStorage.getItem(PLUGIN_LOCALES_PREFIX + plugin.id)?.startsWith(`{"stamp":${JSON.stringify(stamp)},`)) return;
    localStorage.setItem(PLUGIN_LOCALES_PREFIX + plugin.id, JSON.stringify({ stamp, locales: plugin.locales }));
  } catch {
    // Storage full or blocked: the next page load has the names untranslated until the server's list.
  }
}

/** Forget a plugin's translations (it was removed). */
export function forgetLocales(pluginId: string): void {
  read.delete(pluginId);
  written.delete(pluginId);
  try { localStorage.removeItem(PLUGIN_LOCALES_PREFIX + pluginId); } catch { /* ignore */ }
}

/** For tests: what a reload forgets (memory, not storage). */
export function resetLocalesMemory(): void {
  read.clear();
  written.clear();
}
