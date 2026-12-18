// The installed list (`plugin-storage`) held every plugin's bundled
// translations: with the official plugins some 1.9 MB of a 2 MB list, read
// and parsed while the app starts, before the mail list is drawn. The
// translations are now a key per plugin, read when something needs them.
import { beforeEach, describe, expect, it } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { usePluginStore } from '@/stores/plugin-store';
import { forgetLocales, keepLocales, localesOf, PLUGIN_LOCALES_PREFIX, resetLocalesMemory } from '@/lib/plugin-sandbox/plugin-locales';
import { forgetHostKeysOf } from '@/lib/plugin-sandbox/host-keys';

const LOCALES = { de: { Parcels: 'Sendungen', 'Track parcel': 'Sendung verfolgen' } };

function installed(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'parcels', name: 'Parcels', version: '1.2.0', author: 'x', description: 'Track parcel', type: 'hook',
    entrypoint: 'index.js', permissions: [], enabled: true, status: 'enabled', settings: {}, managed: true,
    bundleHash: 'a'.repeat(64), locales: LOCALES, ...overrides,
  } as InstalledPlugin;
}

beforeEach(() => {
  localStorage.clear();
  forgetLocales('parcels');
});

describe('a plugin\'s translations', () => {
  it('stay out of the installed list and are kept on their own', () => {
    const persisted = usePluginStore.persist.getOptions().partialize!({ ...usePluginStore.getState(), plugins: [installed()] }) as { plugins: InstalledPlugin[] };
    expect(persisted.plugins[0]).not.toHaveProperty('locales');
    expect(persisted.plugins[0].name).toBe('Parcels');
    expect(JSON.parse(localStorage.getItem(PLUGIN_LOCALES_PREFIX + 'parcels')!).locales).toEqual(LOCALES);
  });

  it('are found again for the same build after a reload, and not for another', () => {
    keepLocales(installed());
    // A reload: memory gone, and the list's copy has no translations.
    resetLocalesMemory();
    const { locales: _locales, ...listed } = installed();
    void _locales;
    expect(localesOf(listed)).toEqual(LOCALES);
    expect(localesOf({ ...listed, version: '1.3.0' })).toBeUndefined();
  });

  it('go with the plugin', () => {
    keepLocales(installed());
    forgetHostKeysOf('parcels');
    expect(localStorage.getItem(PLUGIN_LOCALES_PREFIX + 'parcels')).toBeNull();
  });
});
