/**
 * Whether the page's Permissions-Policy header may allow the camera and the
 * microphone for plugin frames (#2274): only while an installed, enabled
 * privileged plugin declares the permission. The header gives nothing by
 * itself, a frame still needs the feature in its `allow`, which takes the
 * user's yes (lib/plugin-sandbox/frame-features.ts).
 */
import { registryAnswerCache } from './registry-answer-cache';
import { pluginRefusedByDevicePolicy } from '@/lib/desktop/server-policy';
import { permissionsSigned } from './plugin-bundle-signatures';
import { listedPlugins } from './listed-plugins';

export interface PluginMedia {
  camera: boolean;
  microphone: boolean;
}

const NONE: PluginMedia = { camera: false, microphone: false };

async function declaredMedia(): Promise<PluginMedia> {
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
  return found;
}

/** What the enabled privileged plugins declare. Nothing on any failure: a broken registry never opens the header. */
export const getEnabledPluginMedia = registryAnswerCache('bulwark.admin.pluginMedia', NONE, declaredMedia).get;
