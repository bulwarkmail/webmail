// The administrator's settings for a plugin: the non-secret ones any
// plugin may read (plugin.getConfig), and all of them for one with
// admin:config. Secrets stay on the server.

import type { InstalledPlugin } from '../plugin-types';
import type { ApiMethods } from './api-method';
import { apiFetch } from '../browser-navigation';
import { pushConfig, readPublicConfig, watchPluginConfig } from './config-events';

/**
 * The plugin's admin settings without its secrets (any user may read them),
 * also when this browser holds an admin session: the route hands an admin
 * every field, and a plugin read the Safe Browsing key that way. Secrets go only to the server
 * proxy (api.proxy), never into a plugin frame.
 */
function publicConfig(pluginId: string): Promise<Record<string, unknown>> {
  return readPublicConfig(pluginId);
}
async function adminGet(pluginId: string, key: string): Promise<unknown> {
  const all = await publicConfig(pluginId);
  return all[key] ?? null;
}
async function adminSet(pluginId: string, key: string, value: unknown): Promise<void> {
  await expectOk('admin.setConfig', apiFetch(`/api/admin/plugins/${encodeURIComponent(pluginId)}/config`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key, value }),
  }));
}

/**
 * A server address an admin types for a credential (`originKey`) is what
 * stays reachable with no third-party traffic: the plugin itself may not
 * write it, or it could point its proxy at a host of its choosing.
 */
function refuseServerField(plugin: InstalledPlugin, key: unknown, method: string): void {
  const serverFields = Object.values(plugin.credentials ?? {}).flatMap((spec) => (spec.scope === 'admin' && spec.originKey ? [spec.originKey] : []));
  if (typeof key === 'string' && serverFields.includes(key)) {
    throw new Error(`${method}: "${key}" is a server address only an administrator can set, on the plugin's admin page`);
  }
}

/** A failed admin config write used to look like success to the plugin. */
async function expectOk(method: string, request: Promise<Response>): Promise<void> {
  const res = await request;
  if (!res.ok) {
    throw new Error(res.status === 401 || res.status === 403
      ? `${method}: only an administrator can change this plugin's admin settings`
      : `${method} failed (HTTP ${res.status})`);
  }
}
async function adminDelete(pluginId: string, key: string): Promise<void> {
  await expectOk('admin.deleteConfig', apiFetch(`/api/admin/plugins/${encodeURIComponent(pluginId)}/config`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
  }));
}

export const CONFIG_METHODS: ApiMethods = {
  'admin.getConfig': { permission: 'admin:config', run: (plugin, args) => adminGet(plugin.id, args[0] as string) },
  'admin.getAllConfig': { permission: 'admin:config', run: (plugin) => publicConfig(plugin.id) },
  'admin.setConfig': {
    permission: 'admin:config',
    run: async (plugin, args) => {
      refuseServerField(plugin, args[0], 'admin.setConfig');
      await adminSet(plugin.id, args[0] as string, args[1]);
      // The plugin's other frames hear it at once (api.config.onChange).
      void pushConfig(plugin.id);
    },
  },
  'admin.deleteConfig': {
    permission: 'admin:config',
    run: async (plugin, args) => {
      refuseServerField(plugin, args[0], 'admin.deleteConfig');
      await adminDelete(plugin.id, args[0] as string);
      void pushConfig(plugin.id);
    },
  },
  // The admin's non-secret settings for the calling plugin (a server
  // address, a switch). Secrets stay on the server.
  'plugin.getConfig': { permission: null, run: (plugin) => publicConfig(plugin.id) },
  // A frame listens for the admin's changes of those settings
  // (api.config.onChange); the host then looks for changes when the
  // policy refreshes (config-events.ts).
  'plugin.watchConfig': { permission: null, run: (plugin) => { watchPluginConfig(plugin.id); } },
};
