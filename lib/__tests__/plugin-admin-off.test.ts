import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

/**
 * An administrator turning a plugin off, or turning on the no-third-party mode,
 * stops it for everyone. It used to drop out of /api/plugins, and a browser takes
 * an id that leaves that list for removed: it deleted the plugin's data and its
 * connected accounts in every browser that synced.
 */

vi.mock('@/lib/plugin-storage', () => ({
  pluginStorage: {
    saveCode: vi.fn().mockResolvedValue(undefined),
    getCode: vi.fn().mockResolvedValue('code'),
    codeIds: vi.fn().mockResolvedValue(['notes']),
    deleteCode: vi.fn().mockResolvedValue(undefined),
    savePreview: vi.fn().mockResolvedValue(undefined),
    getPreview: vi.fn().mockResolvedValue(null),
    deletePreview: vi.fn().mockResolvedValue(undefined),
  },
  fileStorage: { clearFiles: vi.fn().mockResolvedValue(undefined) },
}));
vi.mock('@/lib/plugin-validator', () => ({ extractPlugin: vi.fn() }));
vi.mock('@/lib/plugin-loader', () => ({
  loadPlugin: vi.fn().mockResolvedValue(undefined),
  deactivatePlugin: vi.fn(),
  setPluginStoreAccessor: vi.fn(),
  setupAutoDisable: vi.fn(),
  setSandboxLocale: vi.fn(),
  forgetSlotOffers: vi.fn(),
}));
vi.mock('@/lib/plugin-hooks', () => ({ removeAllPluginHooks: vi.fn() }));

const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), downloadManagedBundle: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({ apiFetch: (...args: unknown[]) => mocks.apiFetch(...args) }));
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  forEachInstance: () => {},
  snapshotRegionalSettings: vi.fn((locale: string) => ({ locale, dateLocale: locale, hour12: false, timeZone: 'UTC', firstDayOfWeek: 1 })),
}));
vi.mock('@/lib/plugin-sandbox/bundle-fetch', () => ({ downloadManagedBundle: (...args: unknown[]) => mocks.downloadManagedBundle(...args), checkManagedShape: async () => ({ kind: 'unsigned' }) }));

import { usePluginStore, serverPluginEntry } from '@/stores/plugin-store';
import { pluginStorage } from '@/lib/plugin-storage';
import { loadPlugin } from '@/lib/plugin-loader';

function plugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'notes', name: 'Notes', version: '1.0.0', author: 'A', description: '', type: 'hook', entrypoint: 'index.js',
    permissions: ['email:read'], enabled: true, status: 'running', managed: true, chosen: true, settings: { mine: 'kept' }, bundleHash: 'hash', ...overrides,
  };
}

const listed = (extra: object = {}) => ({
  id: 'notes', name: 'Notes', version: '1.0.0', author: 'A', description: '', type: 'hook', entrypoint: 'index.js', permissions: ['email:read'], forceEnabled: false, bundleHash: 'hash', ...extra,
});

function serve(plugins: unknown[]) {
  mocks.apiFetch.mockImplementation(async () => new Response(JSON.stringify({ plugins, themes: [] })));
}

function deletes(): string[] {
  return mocks.apiFetch.mock.calls.filter(([, init]) => (init as RequestInit | undefined)?.method === 'DELETE').map(([url]) => String(url));
}

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  localStorage.setItem('server-managed-plugin-ids', JSON.stringify(['notes']));
  localStorage.setItem('plugin:notes:@acct:draft', '"kept"');
  usePluginStore.setState({ plugins: [plugin()], initialized: false });
});

describe('a plugin the administrator turned off', () => {
  it.each(['admin-off', 'outside-hosts'] as const)('(%s) stops, and keeps its record, data, bundle and connected accounts', async (reason) => {
    serve([{ id: 'notes', name: 'Notes', version: '1.0.0', type: 'hook', refused: true, stopped: reason }]);
    await usePluginStore.getState().initializePlugins();

    expect(usePluginStore.getState().plugins).toHaveLength(1);
    expect(usePluginStore.getState().plugins[0]).toMatchObject({ id: 'notes', settings: { mine: 'kept' }, permissions: ['email:read'], stoppedByServer: reason, status: 'error' });
    expect(localStorage.getItem('plugin:notes:@acct:draft')).toBe('"kept"');
    expect(pluginStorage.deleteCode).not.toHaveBeenCalled();
    expect(deletes()).toEqual([]);
    expect(loadPlugin).not.toHaveBeenCalled();
    expect(JSON.parse(localStorage.getItem('server-managed-plugin-ids')!)).toEqual(['notes']);
  });

  it('runs again as the user left it once the administrator turns it back on', async () => {
    serve([{ id: 'notes', name: 'Notes', version: '1.0.0', type: 'hook', refused: true, stopped: 'admin-off' }]);
    await usePluginStore.getState().initializePlugins();
    usePluginStore.setState({ initialized: false });

    serve([listed()]);
    await usePluginStore.getState().initializePlugins();

    expect(usePluginStore.getState().plugins[0]).toMatchObject({ id: 'notes', enabled: true, status: 'enabled', settings: { mine: 'kept' }, stoppedByServer: undefined, refusedByServer: undefined });
    expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'notes' }));
    expect(localStorage.getItem('plugin:notes:@acct:draft')).toBe('"kept"');
  });

  it('is not added to a browser that never had it', async () => {
    usePluginStore.setState({ plugins: [] });
    localStorage.removeItem('server-managed-plugin-ids');
    serve([{ id: 'notes', name: 'Notes', version: '1.0.0', type: 'hook', refused: true, stopped: 'admin-off' }]);
    await usePluginStore.getState().initializePlugins();
    expect(usePluginStore.getState().plugins).toEqual([]);
    expect(mocks.downloadManagedBundle).not.toHaveBeenCalled();
  });

  it('a removed plugin still goes with its data, also the slots it offered when the runtime never loaded', async () => {
    localStorage.setItem('plugin-slot-offers:notes', '{"hash":"h","slots":[]}');
    // The list a refresh earlier lacked it too: one list alone isn't enough (lib/plugin-gone.ts).
    localStorage.setItem('plugin-gone-seen', JSON.stringify({ notes: Date.now() - 2 * 60_000 }));
    serve([]);
    await usePluginStore.getState().initializePlugins();
    expect(usePluginStore.getState().plugins).toEqual([]);
    expect(localStorage.getItem('plugin:notes:@acct:draft')).toBeNull();
    expect(localStorage.getItem('plugin-slot-offers:notes')).toBeNull();
  });

  it('a stopped entry is refused whatever else it says', () => {
    expect(serverPluginEntry({ id: 'notes', stopped: 'admin-off' })).toMatchObject({ refused: true, stopped: 'admin-off' });
    expect(serverPluginEntry({ id: 'notes', stopped: 'nonsense' })).toMatchObject({ stopped: undefined });
  });
});
