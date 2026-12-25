/**
 * Browser features a plugin's frames may use (#2274), each behind a
 * permission: the microphone, the camera, screen sharing and full screen.
 * They go into the frame's `allow` attribute, which the browser reads when it
 * loads the frame, so a changed grant takes a new frame (stores/plugin-store.ts
 * restarts the plugin).
 *
 * The page's Permissions-Policy header must allow camera and microphone too;
 * proxy.ts opens it while an enabled privileged plugin declares them.
 */
import { IS_DESKTOP_BUILD } from '@/lib/desktop/flag';
import { MEDIA_PERMISSIONS, type HostFeaturesView, type InstalledPlugin, type Permission } from '../plugin-types';
import { keystoreCouldReach } from './host-api-keystore';
import { ALWAYS_ASK_USER, pluginHasPermission } from './permissions';
import { resolvePluginTier } from './tier';

type FrameFeatureFlag = 'microphone' | 'camera' | 'screenCapture' | 'fullscreen';

/** Permission, the Permissions Policy feature it stands for, and its flag in api.host.features. */
const FRAME_FEATURES: ReadonlyArray<readonly [Permission, string, FrameFeatureFlag]> = [
  ['media:microphone', 'microphone', 'microphone'],
  ['media:camera', 'camera', 'camera'],
  ['media:screen', 'display-capture', 'screenCapture'],
  ['ui:fullscreen', 'fullscreen', 'fullscreen'],
];

const MEDIA: ReadonlySet<string> = new Set(MEDIA_PERMISSIONS);

/**
 * The desktop app refuses these to every frame, so there they are left out:
 * nothing to ask, nothing in `allow`, no flag. Any shell counts, also one
 * newer than this code (getDesktopBridge would call that a browser).
 */
function inDesktopApp(): boolean {
  return IS_DESKTOP_BUILD || (typeof window !== 'undefined' && window.bulwarkDesktop !== undefined);
}

/** Whether a media permission could do anything for this plugin, the user's answer aside. */
export function mediaCouldReach(plugin: InstalledPlugin): boolean {
  return !inDesktopApp() && resolvePluginTier(plugin).tier === 'privileged';
}

function mayUse(plugin: InstalledPlugin, permission: Permission): boolean {
  if (inDesktopApp() || !pluginHasPermission(plugin, permission)) return false;
  return !MEDIA.has(permission) || mediaCouldReach(plugin);
}

/**
 * The `allow` entries of a plugin's frame. A feature it may not use is turned
 * off by name: on the webmail's own origin a frame would have it without any
 * entry, as `self` in the page's policy covers it.
 */
export function frameFeaturePolicy(plugin: InstalledPlugin): string[] {
  return FRAME_FEATURES.map(([permission, feature]) => (mayUse(plugin, permission) ? feature : `${feature} 'none'`));
}

/** api.host.features for this plugin: what its frames may use. Absent rather than false when not. */
export function frameFeatureFlags(plugin?: InstalledPlugin): Pick<HostFeaturesView, FrameFeatureFlag> {
  if (!plugin) return {};
  return Object.fromEntries(FRAME_FEATURES.filter(([permission]) => mayUse(plugin, permission)).map(([, , flag]) => [flag, true]));
}

/** What a plugin an admin installed asks the user themselves, as far as it could be used here (ALWAYS_ASK_USER). */
export function askedOfUser(plugin: InstalledPlugin): Permission[] {
  if (!plugin.managed || !Array.isArray(plugin.permissions)) return [];
  return plugin.permissions.filter((perm): perm is Permission =>
    ALWAYS_ASK_USER.has(perm) && (MEDIA.has(perm) ? mediaCouldReach(plugin) : keystoreCouldReach(plugin)));
}
