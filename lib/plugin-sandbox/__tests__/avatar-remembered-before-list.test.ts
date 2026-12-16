import { describe, expect, it } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { pluginAvatarFor } from '../avatar-resolve';
import { setKnownPlugins } from '../known-plugins';
import { AVATARS_PREFIX } from '../host-keys';

// A remembered sender picture was drawn on the first render whenever the
// plugin list was still empty: before the plugin store had read its list, and
// also when the user had no plugin at all any more. A Gravatar plugin removed
// since then still had its pictures loaded from Gravatar, which then saw the
// reader's address and the senders' hashes.
//
// This file must not load the plugin store: the list starts out unread.

const PICTURE = 'https://www.gravatar.com/avatar/zoe';

/** The settings hash avatar-resolve.ts keeps in a record's signature. */
function hashOf(text: string): string {
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (Math.imul(h, 31) + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36);
}

function remember(account: string): void {
  localStorage.setItem(AVATARS_PREFIX + account, JSON.stringify({
    sig: `gravatar@1.5.0#${hashOf('{}')}`,
    resolvers: ['gravatar'],
    entries: { 'zoe@corp.example.net': [PICTURE, Date.now()] },
  }));
}

const gravatar = {
  id: 'gravatar', name: 'Gravatar', version: '1.5.0', author: 't', description: '', type: 'hook', permissions: [], grantedPermissions: [],
  entrypoint: 'index.js', enabled: true, status: 'enabled', settings: {}, managed: false,
} as InstalledPlugin;

describe('remembered sender pictures', () => {
  it('wait for the plugin list, and are not drawn when it has no plugin that gave them', () => {
    remember('acc-1');
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBeNull();
    setKnownPlugins([], false);
    expect(pluginAvatarFor('acc-1', 'zoe@corp.example.net')).toBeNull();
  });

  it('are drawn once the list has the plugin that gave them, as it was', () => {
    remember('acc-2');
    setKnownPlugins([gravatar], false);
    expect(pluginAvatarFor('acc-2', 'zoe@corp.example.net')).toBe(PICTURE);
  });
});
