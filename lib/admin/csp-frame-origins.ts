/**
 * Computes the union of CSP `frame-src` origins declared by installed and
 * enabled plugins. The proxy reads this on each request so that plugins can
 * embed external content (YouTube, Vimeo, Jitsi, …) without us hard-coding
 * domains in the host CSP.
 *
 * Origins are validated at install time and re-validated here as defense in
 * depth - any malformed value is dropped so a corrupted registry can never
 * inject arbitrary CSP fragments. With the hybrid signing key, an installed
 * plugin's origins count only when its signed statement names them
 * (frameOriginsSigned): someone who can write the registry can't widen them.
 */

import { getPluginRegistry } from './plugin-registry';
import { sanitizeFrameOrigins } from '../extension-origins';
import { isNoThirdPartyTrafficOn } from './third-party-mode';
import { registryAnswerCache } from './registry-answer-cache';
import { pluginRefusedByDevicePolicy } from '@/lib/desktop/server-policy';

async function declaredFrameOrigins(): Promise<string[]> {
  // No outside frames at all while the server stays off outside hosts (#903).
  if (await isNoThirdPartyTrafficOn()) return [];
  const registry = await getPluginRegistry();
  // Dev plugins (PLUGIN_DEV_DIR) are served next to the installed ones and
  // need their embeds allowed too.
  const { listDevPlugins } = await import('./plugin-dev');
  const devPlugins = (await listDevPlugins()).map((e) => e.plugin);
  const seen = new Set<string>();
  const out: string[] = [];
  const { frameOriginsSigned } = await import('./plugin-bundle-signatures');
  const dev = new Set(devPlugins);
  for (const plugin of [...registry.plugins, ...devPlugins]) {
    if (!plugin.enabled || pluginRefusedByDevicePolicy(plugin.id)) continue;
    if (!dev.has(plugin) && sanitizeFrameOrigins(plugin.frameOrigins).length > 0 && !(await frameOriginsSigned(plugin))) continue;
    const origins = sanitizeFrameOrigins(plugin.frameOrigins);
    for (const o of origins) {
      const key = o.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(o);
    }
  }
  return out;
}

const cache = registryAnswerCache('bulwark.admin.cspFrameOrigins', [], declaredFrameOrigins);

/**
 * Returns the union of frame origins declared by every enabled plugin in
 * the server-side registry, deduped and validated.
 *
 * Returns an empty array on any failure (missing file, parse error, …) so
 * a broken registry only ever shrinks the CSP - never widens it.
 */
export const getEnabledPluginFrameOrigins = cache.get;

/** Force the next call (in every module copy) to re-read the registry. Used by install/uninstall. */
export const invalidateFrameOriginsCache = cache.forget;
