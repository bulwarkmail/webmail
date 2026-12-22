import { afterEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

// #2274: the microphone, camera, screen and full screen in a plugin's own
// frames, each behind its permission and, for the media ones, the user's yes.

vi.mock('../plugin-sandbox/host-api', () => ({ dispatchApiCall: vi.fn(async () => 'ok') }));

import { checkPluginManifest } from '../extension-package';
import { createBackgroundInstance } from '../plugin-sandbox/host-bridge';
import { askedOfUser } from '../plugin-sandbox/frame-features';
import { snapshotHostFeatures } from '../plugin-sandbox/host-features';
import { declaredPermissions } from '../plugin-sandbox/permission-text';

const MEDIA = ['media:microphone', 'media:camera', 'media:screen'];
const OFF = "microphone 'none'; camera 'none'; display-capture 'none'; fullscreen 'none'";

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'calls', name: 'Calls', version: '1.0.0', author: '', description: '', type: 'hook', tier: 'privileged', managed: true,
    permissions: ['crypto:full', ...MEDIA, 'ui:fullscreen'], grantedPermissions: MEDIA,
    entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, ...overrides,
  };
}

/** The features part of the `allow` a frame of this plugin gets. */
function featuresOf(p: InstalledPlugin): string {
  const frame = createBackgroundInstance({ plugin: p, code: '', locale: 'en', tier: p.tier ?? 'untrusted' });
  const allow = frame.iframe.getAttribute('allow')!;
  frame.destroy();
  return allow.replace(/^clipboard-write; /, '');
}

afterEach(() => { delete (window as { bulwarkDesktop?: unknown }).bulwarkDesktop; });

describe('the browser features of a plugin frame', () => {
  it('are those the plugin holds the permission for', () => {
    expect(featuresOf(plugin())).toBe('microphone; camera; display-capture; fullscreen');
    expect(featuresOf(plugin({ permissions: ['crypto:full', 'media:camera'] }))).toBe("microphone 'none'; camera; display-capture 'none'; fullscreen 'none'");
    expect(snapshotHostFeatures(plugin())).toMatchObject({ microphone: true, camera: true, screenCapture: true, fullscreen: true });
  });

  it('are off by name in another plugin\'s frame, which has the page\'s own origin', () => {
    const other = plugin({ id: 'other', permissions: ['crypto:full'], grantedPermissions: MEDIA });
    expect(featuresOf(other)).toBe(OFF);
    for (const flag of ['microphone', 'camera', 'screenCapture', 'fullscreen']) expect(snapshotHostFeatures(other)).not.toHaveProperty(flag);
  });

  it('wait for the user, whoever installed the plugin; full screen does not', () => {
    const unanswered = plugin({ grantedPermissions: undefined });
    expect(featuresOf(unanswered)).toBe("microphone 'none'; camera 'none'; display-capture 'none'; fullscreen");
    expect(snapshotHostFeatures(unanswered)).not.toHaveProperty('microphone');
    expect(askedOfUser(unanswered)).toEqual(MEDIA);
  });

  it('leave the media ones out for an untrusted plugin, also with a grant', () => {
    const untrusted = plugin({ tier: undefined });
    expect(featuresOf(untrusted)).toBe("microphone 'none'; camera 'none'; display-capture 'none'; fullscreen");
    expect(askedOfUser(untrusted)).toEqual([]);
  });

  // The bridge version doesn't matter: a newer shell is still a shell.
  it('are left out in the desktop app: no question, no entry, no flag', () => {
    (window as { bulwarkDesktop?: unknown }).bulwarkDesktop = { version: 999 };
    expect(featuresOf(plugin())).toBe(OFF);
    expect(askedOfUser(plugin({ grantedPermissions: undefined }))).toEqual([]);
    expect(snapshotHostFeatures(plugin())).not.toHaveProperty('camera');
  });
});

describe('a manifest that asks for them', () => {
  const BASE = { id: 'calls', name: 'Calls', version: '1.0.0', author: 'a', description: 'd', type: 'hook' };

  it.each(MEDIA)('is refused when an untrusted plugin requires %s, also when it lists it as optional too', (permission) => {
    for (const optionalPermissions of [undefined, [permission]]) {
      const { manifest, errors } = checkPluginManifest({ ...BASE, permissions: [permission], optionalPermissions });
      expect(manifest).toBeNull();
      expect(errors.join()).toContain(`"${permission}" permission needs the privileged tier`);
    }
  });

  it('installs without an optional one, with a warning', () => {
    const { manifest, errors, warnings } = checkPluginManifest({ ...BASE, permissions: ['ui:fullscreen'], optionalPermissions: MEDIA });
    expect(errors).toEqual([]);
    expect(manifest!.permissions).toEqual(['ui:fullscreen']);
    expect(warnings).toHaveLength(3);
    expect(declaredPermissions({ permissions: ['ui:fullscreen'], optionalPermissions: MEDIA })).toEqual(['ui:fullscreen']);
  });

  it('keeps them for a privileged plugin', () => {
    const { manifest, errors } = checkPluginManifest({ ...BASE, tier: 'privileged', permissions: ['crypto:full', 'media:camera'], optionalPermissions: ['media:screen'] });
    expect(errors).toEqual([]);
    expect(manifest!.permissions).toEqual(['crypto:full', 'media:camera', 'media:screen']);
  });
});
