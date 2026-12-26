// Plugin loader entrypoint. Delegates to the iframe-based sandbox in
// `lib/plugin-sandbox/`: plugin bundles run in a null-origin sandbox iframe
// and talk to the host via postMessage RPC.

import type { InstalledPlugin } from './plugin-types';
import { loadSandboxedPlugin } from './plugin-sandbox/loader';
import { get as getActive } from './plugin-sandbox/registry';

// Re-export so the plugin store can keep the sandbox locale in step via this
// facade, instead of importing lib/plugin-sandbox/loader directly (which would
// also pull the hook buses into consumers' module graphs).
export {
  setSandboxLocale,
  forgetSlotOffers,
  runUninstallHook,
  setSandboxStoreAccessor as setPluginStoreAccessor,
  unloadSandboxedPlugin as deactivatePlugin,
  setupSandboxAutoDisable as setupAutoDisable,
} from './plugin-sandbox/loader';
export { watchServerRemovals, unwatchPluginConfig } from './plugin-sandbox/config-events';

// ─── Lifecycle (sandbox-backed) ───────────────────────────────

export async function loadPlugin(plugin: InstalledPlugin): Promise<void> {
  if (getActive(plugin.id)) {
    console.warn(`[plugin-loader] "${plugin.id}" is already loaded`);
    return;
  }
  await loadSandboxedPlugin(plugin);
}
