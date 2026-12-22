/**
 * Whether the page's Permissions-Policy header may allow the camera and the
 * microphone for plugin frames (#2274): only while an installed, enabled
 * privileged plugin declares the permission. The header gives nothing by
 * itself, a frame still needs the feature in its `allow`, which takes the
 * user's yes (lib/plugin-sandbox/frame-features.ts). The proxy asks on every
 * page load, hence the short cache, kept as csp-frame-origins.ts keeps its own.
 */
import { onSharedChange } from '@/lib/shared-store/changes';
import { pluginRefusedByDevicePolicy } from '@/lib/desktop/server-policy';
import { permissionsSigned } from './plugin-bundle-signatures';
import { listedPlugins } from './listed-plugins';

export interface PluginMedia {
  camera: boolean;
  microphone: boolean;
}

const NONE: PluginMedia = { camera: false, microphone: false };

interface MediaCache {
  at: number;
  media: PluginMedia;
  /** Bumped on every invalidation, so a read that started before can't store a stale answer. */
  generation: number;
}
// On globalThis: the proxy has its own copy of this module, and an install
// handled by a route must clear the proxy's cache too.
const CACHE_KEY = Symbol.for('bulwark.admin.pluginMedia');
const CACHE_TTL_MS = 5_000;

function cache(): MediaCache {
  const g = globalThis as typeof globalThis & { [CACHE_KEY]?: MediaCache };
  return (g[CACHE_KEY] ??= { at: 0, media: NONE, generation: 0 });
}

for (const area of ['plugins', 'config', 'policy']) {
  onSharedChange(area, () => {
    const c = cache();
    c.at = 0;
    c.media = NONE;
    c.generation++;
  });
}

/** What the enabled privileged plugins declare. Nothing on any failure: a broken registry never opens the header. */
export async function getEnabledPluginMedia(): Promise<PluginMedia> {
  const c = cache();
  if (Date.now() - c.at < CACHE_TTL_MS) return c.media;
  const generation = c.generation;
  let media: PluginMedia;
  try {
    const found = { ...NONE };
    for (const plugin of await listedPlugins()) {
      if (!plugin.enabled || plugin.tier !== 'privileged' || pluginRefusedByDevicePolicy(plugin.id)) continue;
      const declares = (permission: string) => Array.isArray(plugin.permissions) && plugin.permissions.includes(permission);
      // Without it the tier is refused (lib/plugin-sandbox/tier.ts).
      if (!declares('crypto:full')) continue;
      const camera = declares('media:camera');
      const microphone = declares('media:microphone');
      if (!camera && !microphone) continue;
      if (!plugin.dev && !(await permissionsSigned(plugin))) continue;
      found.camera ||= camera;
      found.microphone ||= microphone;
    }
    media = found;
  } catch {
    media = NONE;
  }
  if (c.generation === generation) {
    c.media = media;
    c.at = Date.now();
  }
  return media;
}
