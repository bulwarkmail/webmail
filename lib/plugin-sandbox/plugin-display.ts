// A plugin's name and description as the user reads them: in the app's
// language when the plugin's translations have them (plugin-i18n.ts), else
// the manifest's text. Everything that names a plugin to a user goes through
// here: Settings, the More panel, toasts and notices ("From the plugin ..."),
// dialogs, side panels, the phone's full-screen view and frame names.

import { usePluginStore } from '@/stores/plugin-store';
import { useLocaleStore } from '@/stores/locale-store';
import { get as getActivePlugin } from './registry';
import { localesOf } from './plugin-locales';
import { pluginDescription, pluginName } from './plugin-i18n';
import type { InstalledPlugin } from '../plugin-types';

type Named = Pick<InstalledPlugin, 'id' | 'name'> & Partial<Pick<InstalledPlugin, 'version' | 'bundleHash' | 'locales' | 'description'>>;

function appLocale(): string {
  return (globalThis as unknown as { __APP_LOCALE__?: string }).__APP_LOCALE__ || 'en';
}

function findPlugin(pluginId: string): Named | undefined {
  return usePluginStore.getState().plugins.find((p) => p.id === pluginId) ?? getActivePlugin(pluginId)?.plugin;
}

/** The plugin's translations; a record without its version (a toast's source) borrows the installed one's. */
function tablesOf(plugin: Named) {
  if (plugin.locales) return plugin.locales;
  const full = plugin.version === undefined ? findPlugin(plugin.id) : plugin;
  return full && full.version !== undefined ? localesOf({ ...full, version: full.version }) : undefined;
}

/** `plugin`'s name in `locale` (the app's language by default). */
export function displayName(plugin: Named, locale: string = appLocale()): string {
  return pluginName({ name: plugin.name, locales: tablesOf(plugin) }, locale);
}

/** `plugin`'s description in `locale` (the app's language by default). */
export function displayDescription(plugin: Named, locale: string = appLocale()): string {
  return pluginDescription({ description: plugin.description, locales: tablesOf(plugin) }, locale);
}

/** The name of the plugin with `pluginId`, installed or running; undefined when there is none. */
export function displayNameById(pluginId: string, locale?: string): string | undefined {
  const plugin = findPlugin(pluginId);
  return plugin ? displayName(plugin, locale) : undefined;
}

/** The name of the plugin with `pluginId` in the app's language, kept up to date with the list and the language. */
export function usePluginDisplayName(pluginId: string | undefined): string | undefined {
  // The language the plugins were last told (loader.ts); the store's choice changing re-renders.
  useLocaleStore((s) => s.locale);
  const plugin = usePluginStore((s) => (pluginId ? s.plugins.find((p) => p.id === pluginId) : undefined));
  if (!pluginId) return undefined;
  // Never throws: the line that says a plugin's slot failed asks here too.
  try {
    const named = plugin ?? getActivePlugin(pluginId)?.plugin;
    return named ? displayName(named) : undefined;
  } catch {
    return plugin?.name;
  }
}
