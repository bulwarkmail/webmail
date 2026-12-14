// Plugin loader entrypoint. Delegates to the iframe-based sandbox in
// `lib/plugin-sandbox/`: plugin bundles run in a null-origin sandbox iframe
// and talk to the host via postMessage RPC.

import type { InstalledPlugin } from './plugin-types';
import {
  loadSandboxedPlugin,
  unloadSandboxedPlugin,
  deactivateAllSandboxed,
  setSandboxStoreAccessor,
  setupSandboxAutoDisable,
} from './plugin-sandbox/loader';
import { all as allActive, get as getActive } from './plugin-sandbox/registry';

// Re-export so the plugin store can keep the sandbox locale in step via this
// facade, instead of importing lib/plugin-sandbox/loader directly (which would
// also pull the hook buses into consumers' module graphs).
export { setSandboxLocale, forgetSlotOffers } from './plugin-sandbox/loader';
export { snapshotRegionalSettings, type RegionalSnapshot } from './plugin-sandbox/host-bridge';

// ─── Store accessor (status updates) ──────────────────────────

type StoreAccessor = {
  setPluginStatus: (id: string, status: InstalledPlugin['status'], error?: string) => void;
  markAutoDisabled?: (id: string) => void;
};

export function setPluginStoreAccessor(accessor: StoreAccessor): void {
  setSandboxStoreAccessor(accessor);
}

// ─── Lifecycle (sandbox-backed) ───────────────────────────────

export async function loadPlugin(plugin: InstalledPlugin): Promise<void> {
  if (getActive(plugin.id)) {
    console.warn(`[plugin-loader] "${plugin.id}" is already loaded`);
    return;
  }
  await loadSandboxedPlugin(plugin);
}

export function deactivatePlugin(pluginId: string): void {
  unloadSandboxedPlugin(pluginId);
}

export function deactivateAllPlugins(): void {
  deactivateAllSandboxed();
}

export function isPluginActive(pluginId: string): boolean {
  return getActive(pluginId) !== undefined;
}

export function setupAutoDisable(): void {
  setupSandboxAutoDisable();
}

// Re-export for stores/tests that need the active set.
export { allActive as activePlugins };
