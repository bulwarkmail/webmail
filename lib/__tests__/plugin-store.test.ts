import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

// We test the raw store by directly invoking Zustand
// Mock the external dependencies the store imports
vi.mock('@/lib/plugin-storage', () => ({
  pluginStorage: {
    saveCode: vi.fn().mockResolvedValue(undefined),
    getCode: vi.fn().mockResolvedValue(null),
    codeIds: vi.fn().mockResolvedValue([]),
    deleteCode: vi.fn().mockResolvedValue(undefined),
    saveThemeCSS: vi.fn().mockResolvedValue(undefined),
    getThemeCSS: vi.fn().mockResolvedValue(null),
    deleteThemeCSS: vi.fn().mockResolvedValue(undefined),
    savePreview: vi.fn().mockResolvedValue(undefined),
    getPreview: vi.fn().mockResolvedValue(null),
    deletePreview: vi.fn().mockResolvedValue(undefined),
  },
  fileStorage: { clearFiles: vi.fn().mockResolvedValue(undefined) },
}));

vi.mock('@/lib/plugin-validator', () => ({
  extractPlugin: vi.fn(),
}));

vi.mock('@/lib/plugin-loader', () => ({
  runUninstallHook: (id: string, reason: string) => lifecycle.runUninstallHook(id, reason),
  watchServerRemovals: (known: () => string[], onGone: (ids: string[]) => void, onStopped?: (ids: string[]) => void) => {
    lifecycle.known = known; lifecycle.onGone = onGone; lifecycle.onStopped = onStopped ?? null;
  },
  unwatchPluginConfig: vi.fn(),
  loadPlugin: vi.fn().mockResolvedValue(undefined),
  deactivatePlugin: vi.fn(),
  setPluginStoreAccessor: vi.fn(),
  setupAutoDisable: vi.fn(),
  setSandboxLocale: vi.fn(),
  forgetSlotOffers: vi.fn(),
}));

vi.mock('@/lib/plugin-hooks', async (orig) => ({
  ...(await orig<typeof import('@/lib/plugin-hooks')>()),
  removeAllPluginHooks: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  downloadManagedBundle: vi.fn(),
}));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
const bridge = vi.hoisted(() => ({ setSettings: vi.fn(), destroy: vi.fn() }));
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  forEachInstance: (_id: string, fn: (i: typeof bridge) => void) => fn(bridge),
  snapshotRegionalSettings: vi.fn((locale: string) => ({
    locale,
    dateLocale: locale,
    hour12: false,
    timeZone: 'UTC',
    firstDayOfWeek: 1,
  })),
}));
const lifecycle = vi.hoisted(() => ({
  runUninstallHook: vi.fn(async (_id: string, _reason: string) => {}),
  onGone: null as null | ((ids: string[]) => void),
  onStopped: null as null | ((ids: string[]) => void),
  known: null as null | (() => string[]),
}));
vi.mock('@/lib/plugin-sandbox/bundle-fetch', () => ({
  downloadManagedBundle: (...args: unknown[]) => mocks.downloadManagedBundle(...args),
  checkManagedShape: async () => ({ kind: 'unsigned' }),
}));

import { register as registerActive, deregister as deregisterActive, get as getActive } from '@/lib/plugin-sandbox/registry';
// Import after mocks
import { usePluginStore, ON_DEMAND_IDLE_TIMEOUT_MS, PLUGIN_PERSIST_DELAY_MS, startsOnceForUninstall } from '@/stores/plugin-store';
import { pluginStorage } from '@/lib/plugin-storage';
import { deactivatePlugin, forgetSlotOffers } from '@/lib/plugin-loader';
import { purgeSignedOutData } from '@/lib/sign-out-cleanup';
import { head as consentHead, resolveHead as resolveConsent, subscribe as subscribeConsent } from '@/lib/plugin-sandbox/consent';

function resetStore() {
  usePluginStore.setState({
    plugins: [],
    initialized: false,
  });
}

function mockPlugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'test-plugin',
    name: 'Test',
    version: '1.0.0',
    author: 'Test',
    description: '',
    type: 'hook',
    entrypoint: 'index.js',
    permissions: [],
    enabled: false,
    status: 'installed',
    settings: {},
    ...overrides,
  };
}

beforeEach(() => {
  resetStore();
  vi.clearAllMocks();
});

describe('usePluginStore', () => {
  describe('updatePluginSettings', () => {
    it('merges settings', () => {
      usePluginStore.setState({ plugins: [mockPlugin({ settings: { a: 1 } })] });
      usePluginStore.getState().updatePluginSettings('test-plugin', { b: 2 });
      expect(usePluginStore.getState().plugins[0].settings).toEqual({ a: 1, b: 2 });
    });
  });

  describe('disablePlugin', () => {
    it('sets enabled false and status disabled', () => {
      usePluginStore.setState({
        plugins: [mockPlugin({ enabled: true, status: 'running' })],
      });
      usePluginStore.getState().disablePlugin('test-plugin');
      const p = usePluginStore.getState().plugins[0];
      expect(p.enabled).toBe(false);
      expect(p.status).toBe('disabled');
    });
  });

  describe('uninstallPlugin', () => {
    it('removes plugin from list', async () => {
      usePluginStore.setState({ plugins: [mockPlugin()] });
      await usePluginStore.getState().uninstallPlugin('test-plugin');
      expect(usePluginStore.getState().plugins).toHaveLength(0);
    });

    it('drops the preferences that name the plugin', async () => {
      const { useSettingsStore } = await import('@/stores/settings-store');
      useSettingsStore.setState({
        proofreadingPlugins: { 'test-plugin': false, other: true }, proofreadingNoticeSeen: { 'test-plugin': true }, printTheme: 'test-plugin/letter',
        hoverActions: ['plugin:test-plugin:later', 'delete', 'plugin:other:x', 'team'],
      });
      usePluginStore.setState({ plugins: [mockPlugin()] });
      await usePluginStore.getState().uninstallPlugin('test-plugin');
      expect(useSettingsStore.getState()).toMatchObject({
        proofreadingPlugins: { other: true }, proofreadingNoticeSeen: {}, printTheme: 'standard',
        hoverActions: ['delete', 'plugin:other:x', 'team'],
      });
    });

    it('starts a plugin the user turned off once, so its onUninstall can clean up', async () => {
      const { usePolicyStore } = await import('@/stores/policy-store');
      const { DEFAULT_POLICY } = await import('@/lib/admin/types');
      usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, pluginsUploadEnabled: true, requirePluginApproval: false } } });
      const { loadPlugin } = await import('@/lib/plugin-loader');
      vi.mocked(loadPlugin).mockClear();
      const order: string[] = [];
      vi.mocked(loadPlugin).mockImplementationOnce(async (p) => { order.push(`load:${p.enabled}`); });
      lifecycle.runUninstallHook.mockImplementationOnce(async () => { order.push('hook'); });
      const { rememberDeclaredHooks } = await import('@/lib/plugin-send-guards');
      // Only one whose last run registered an onUninstall, and that wasn't
      // switched off for failing, gets the extra run.
      for (const id of ['test-plugin', 'never-allowed', 'failed-before']) {
        rememberDeclaredHooks({ id, version: '1.0.0' }, 'h', ['onUninstall']);
      }
      usePluginStore.setState({ plugins: [
        mockPlugin({ permissions: ['email:read'], grantedPermissions: ['email:read'] }),
        mockPlugin({ id: 'never-allowed', permissions: ['email:read'] }),
        mockPlugin({ id: 'no-hook', permissions: ['email:read'], grantedPermissions: ['email:read'] }),
        mockPlugin({ id: 'failed-before', permissions: ['email:read'], grantedPermissions: ['email:read'], status: 'error', error: 'auto-disabled' }),
      ] });
      expect(usePluginStore.getState().plugins.map((p) => [p.id, startsOnceForUninstall(p)])).toEqual([
        ['test-plugin', true], ['never-allowed', false], ['no-hook', false], ['failed-before', false],
      ]);

      for (const id of ['test-plugin', 'never-allowed', 'no-hook', 'failed-before']) await usePluginStore.getState().uninstallPlugin(id);

      expect(order).toEqual(['load:true', 'hook']);
      expect(loadPlugin).toHaveBeenCalledTimes(1);
    });

    it("withdraws the user's approval request for the package, not for an admin's plugin", async () => {
      usePluginStore.setState({ plugins: [mockPlugin({ approvalHash: 'h1', approvalStatus: 'pending' }), mockPlugin({ id: 'admins', managed: true, approvalHash: 'h2' })] });
      await usePluginStore.getState().uninstallPlugin('test-plugin');
      await usePluginStore.getState().uninstallPlugin('admins');
      const withdrawals = mocks.apiFetch.mock.calls
        .filter(([url, init]) => String(url).startsWith('/api/plugin-approval-status') && (init as RequestInit | undefined)?.method === 'DELETE')
        .map(([url]) => url);
      expect(withdrawals).toEqual(['/api/plugin-approval-status?pluginId=test-plugin&bundleHash=h1']);
    });

    it('no-op for unknown plugin', async () => {
      usePluginStore.setState({ plugins: [mockPlugin()] });
      await usePluginStore.getState().uninstallPlugin('unknown');
      expect(usePluginStore.getState().plugins).toHaveLength(1);
    });

    it('removes the keys the host keeps about the plugin outside its storage', async () => {
      localStorage.setItem('plugin-sidebar-section-collapsed:test-plugin', '1');
      localStorage.setItem('plugin-side-panel-open', 'test-plugin');
      localStorage.setItem('plugin-pages-order', JSON.stringify(['other', 'test-plugin']));
      usePluginStore.setState({ plugins: [mockPlugin()] });
      await usePluginStore.getState().uninstallPlugin('test-plugin');
      expect(localStorage.getItem('plugin-sidebar-section-collapsed:test-plugin')).toBeNull();
      expect(localStorage.getItem('plugin-side-panel-open')).toBeNull();
      expect(JSON.parse(localStorage.getItem('plugin-pages-order') ?? '[]')).toEqual(['other']);
    });
  });

  describe('initializePlugins server sync', () => {
    const serverPlugin = {
      id: 'managed-plugin',
      name: 'Managed',
      version: '1.0.0',
      author: 'admin',
      description: '',
      type: 'hook',
      permissions: [],
      entrypoint: 'index.js',
      forceEnabled: true,
      bundleHash: 'hash-v1',
    };

    // The record the sync creates for serverPlugin once it has run before.
    function syncedRecord(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
      return mockPlugin({
        id: 'managed-plugin',
        name: 'Managed',
        author: 'admin',
        enabled: true,
        status: 'enabled',
        managed: true,
        forceEnabled: true,
        adminApproved: true,
        bundleHash: 'hash-v1',
        ...overrides,
      });
    }

    beforeEach(() => {
      localStorage.clear();
      mocks.apiFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ plugins: [serverPlugin], themes: [] }),
      });
      mocks.downloadManagedBundle.mockResolvedValue('bundle-code');
      vi.mocked(pluginStorage.getCode).mockResolvedValue(null);
      vi.mocked(pluginStorage.codeIds).mockResolvedValue([]);
    });

    it('runs onUninstall while the plugin and its data are still there, then removes them', async () => {
      // Starting a plugin loads the runtime.
      await usePluginStore.getState().initializePlugins();
      const key = 'plugin:test-plugin:@acc1:notes';
      localStorage.setItem(key, '"x"');
      let sawData = false;
      lifecycle.runUninstallHook.mockImplementationOnce(async (id) => {
        sawData = localStorage.getItem(key) !== null && usePluginStore.getState().plugins.some((p) => p.id === id);
      });
      usePluginStore.setState((s) => ({ plugins: [...s.plugins, mockPlugin()] }));
      await usePluginStore.getState().uninstallPlugin('test-plugin');
      expect(lifecycle.runUninstallHook).toHaveBeenCalledWith('test-plugin', 'user');
      expect(sawData).toBe(true);
      expect(localStorage.getItem(key)).toBeNull();
    });

    it('runs onUninstall and removes an admin plugin the server says is gone while open', async () => {
      await usePluginStore.getState().initializePlugins();
      localStorage.setItem('plugin:managed-plugin:@acc1:k', '1');
      expect(lifecycle.onGone).toBeTypeOf('function');
      lifecycle.onGone!(['managed-plugin', 'never-installed']);
      // One answer isn't enough: a registry the server failed to read once said so too.
      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(usePluginStore.getState().plugins.some((p) => p.id === 'managed-plugin')).toBe(true);
      expect(lifecycle.runUninstallHook).not.toHaveBeenCalledWith('managed-plugin', 'admin');
      // The next answer, a refresh later.
      const seen = JSON.parse(localStorage.getItem('plugin-gone-seen') ?? '{}') as Record<string, number>;
      localStorage.setItem('plugin-gone-seen', JSON.stringify(Object.fromEntries(Object.entries(seen).map(([id, at]) => [id, at - 2 * 60_000]))));
      lifecycle.onGone!(['managed-plugin', 'never-installed']);
      await vi.waitFor(() => expect(usePluginStore.getState().plugins.some((p) => p.id === 'managed-plugin')).toBe(false));
      expect(lifecycle.runUninstallHook).toHaveBeenCalledWith('managed-plugin', 'admin');
      expect(lifecycle.runUninstallHook).not.toHaveBeenCalledWith('never-installed', 'admin');
      expect(localStorage.getItem('plugin:managed-plugin:@acc1:k')).toBeNull();
    });

    it('stops an admin plugin the server says is turned off while open, and keeps its data', async () => {
      await usePluginStore.getState().initializePlugins();
      localStorage.setItem('plugin:managed-plugin:@acc1:k', '1');
      expect(lifecycle.onStopped).toBeTypeOf('function');
      lifecycle.onStopped!(['managed-plugin']);
      expect(usePluginStore.getState().plugins.find((p) => p.id === 'managed-plugin')).toMatchObject({ stoppedByServer: 'admin-off', status: 'error' });
      expect(lifecycle.runUninstallHook).not.toHaveBeenCalled();
      expect(localStorage.getItem('plugin:managed-plugin:@acc1:k')).toBe('1');
    });

    it('installs a new server plugin and caches its bundle', async () => {
      await usePluginStore.getState().initializePlugins();

      expect(mocks.downloadManagedBundle).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin', bundleHash: 'hash-v1' }));
      expect(pluginStorage.saveCode).toHaveBeenCalledWith('managed-plugin', 'bundle-code');
      const p = usePluginStore.getState().plugins.find(x => x.id === 'managed-plugin');
      expect(p).toMatchObject({ managed: true, enabled: true, bundleHash: 'hash-v1' });
    });

    it('lists every server plugin when IndexedDB cannot be written (#1327)', async () => {
      mocks.apiFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ plugins: [serverPlugin, { ...serverPlugin, id: 'optional-plugin', forceEnabled: false, defaultOn: false }], themes: [] }),
      });
      vi.mocked(pluginStorage.codeIds).mockRejectedValue(new Error('IndexedDB unavailable'));
      vi.mocked(pluginStorage.saveCode).mockRejectedValueOnce(new Error('IndexedDB unavailable'));
      vi.mocked(pluginStorage.saveCode).mockRejectedValueOnce(new Error('IndexedDB unavailable'));
      vi.spyOn(console, 'warn').mockImplementation(() => {});

      await usePluginStore.getState().initializePlugins();

      const plugins = usePluginStore.getState().plugins;
      expect(plugins.map(p => p.id)).toEqual(['managed-plugin', 'optional-plugin']);
      expect(plugins[0]).toMatchObject({ managed: true, enabled: true });
      expect(plugins[1]).toMatchObject({ managed: true, enabled: false });
    });

    describe('what users get from an admin\'s plugin that isn\'t forced', () => {
      const optional = { ...serverPlugin, id: 'optional-plugin', forceEnabled: false };
      const serve = (plugin: Record<string, unknown>) => mocks.apiFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ plugins: [plugin], themes: [] }),
      });
      const record = (overrides: Partial<InstalledPlugin> = {}) => syncedRecord({ id: 'optional-plugin', forceEnabled: false, ...overrides });
      const synced = () => usePluginStore.getState().plugins.find((p) => p.id === 'optional-plugin');

      it('turns a new one on, so it runs without anyone finding the switch', async () => {
        serve(optional);
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: true, status: 'enabled', autoEnabled: true });
      });

      it('leaves a new one off when the admin chose "Off until users turn it on"', async () => {
        serve({ ...optional, defaultOn: false });
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: false, status: 'installed' });
      });

      it('turns on one that was synced off before, while nobody chose', async () => {
        usePluginStore.setState({ plugins: [record({ enabled: false, status: 'installed' })] });
        vi.mocked(pluginStorage.codeIds).mockResolvedValue(['optional-plugin']);
        serve(optional);
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: true });
      });

      it('keeps it off when the user turned it off', async () => {
        usePluginStore.setState({ plugins: [record()] });
        usePluginStore.getState().disablePlugin('optional-plugin');
        vi.mocked(pluginStorage.codeIds).mockResolvedValue(['optional-plugin']);
        serve(optional);
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: false, chosen: true });
      });

      it('keeps one off that was turned off because it kept failing', async () => {
        usePluginStore.setState({ plugins: [record({ enabled: false, status: 'installed', chosen: true })] });
        vi.mocked(pluginStorage.codeIds).mockResolvedValue(['optional-plugin']);
        serve(optional);
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: false });
      });

      it('takes back what the default turned on when the admin switches to off, and nothing the user turned on', async () => {
        vi.mocked(pluginStorage.codeIds).mockResolvedValue(['optional-plugin']);
        serve({ ...optional, defaultOn: false });
        usePluginStore.setState({ plugins: [record({ autoEnabled: true })] });
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: false });
        expect(deactivatePlugin).toHaveBeenCalledWith('optional-plugin');

        usePluginStore.setState({ plugins: [record({ chosen: true })], initialized: false });
        await usePluginStore.getState().initializePlugins();
        expect(synced()).toMatchObject({ enabled: true });
      });

      it('lets the next person at this browser start from the admin\'s default', async () => {
        usePluginStore.setState({ plugins: [record({ enabled: false, status: 'disabled', chosen: true })] });
        await purgeSignedOutData();
        expect(synced()?.chosen).toBeUndefined();
      });
    });

    it('re-downloads the bundle when the record is current but IndexedDB has no copy (#636)', async () => {
      usePluginStore.setState({ plugins: [syncedRecord()] });
      vi.mocked(pluginStorage.codeIds).mockResolvedValue([]);

      await usePluginStore.getState().initializePlugins();

      expect(mocks.downloadManagedBundle).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin', bundleHash: 'hash-v1' }));
      expect(pluginStorage.saveCode).toHaveBeenCalledWith('managed-plugin', 'bundle-code');
      expect(usePluginStore.getState().plugins).toHaveLength(1);
    });

    it('leaves a current plugin alone when its bundle is cached', async () => {
      usePluginStore.setState({ plugins: [syncedRecord()] });
      vi.mocked(pluginStorage.codeIds).mockResolvedValue(['managed-plugin']);

      await usePluginStore.getState().initializePlugins();

      expect(mocks.downloadManagedBundle).not.toHaveBeenCalled();
      expect(pluginStorage.saveCode).not.toHaveBeenCalled();
    });

    it('checks for cached bundles without reading them', async () => {
      // Reading each bundle in full, one after another, held up the start.
      usePluginStore.setState({ plugins: [syncedRecord()] });
      vi.mocked(pluginStorage.codeIds).mockResolvedValue(['managed-plugin']);

      await usePluginStore.getState().initializePlugins();

      expect(pluginStorage.codeIds).toHaveBeenCalledTimes(1);
      expect(pluginStorage.getCode).not.toHaveBeenCalled();
    });

    it('downloads the bundles of several plugins at the same time, and keeps the server order', async () => {
      mocks.apiFetch.mockResolvedValue({
        ok: true,
        json: async () => ({ plugins: [serverPlugin, { ...serverPlugin, id: 'second-plugin' }], themes: [] }),
      });
      const pending: Array<(code: string) => void> = [];
      mocks.downloadManagedBundle.mockImplementation(() => new Promise<string>((resolve) => { pending.push(resolve); }));

      const init = usePluginStore.getState().initializePlugins();
      await vi.waitFor(() => expect(pending).toHaveLength(2));
      // The second finishes first.
      pending[1]('code-2');
      pending[0]('code-1');
      await init;

      expect(usePluginStore.getState().plugins.map((p) => p.id)).toEqual(['managed-plugin', 'second-plugin']);
      expect(pluginStorage.saveCode).toHaveBeenCalledWith('second-plugin', 'code-2');
    });

    it('re-downloads when the server hash changed even though a bundle is cached', async () => {
      usePluginStore.setState({ plugins: [syncedRecord({ bundleHash: 'hash-v0' })] });
      vi.mocked(pluginStorage.codeIds).mockResolvedValue(['managed-plugin']);

      await usePluginStore.getState().initializePlugins();

      expect(mocks.downloadManagedBundle).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin', bundleHash: 'hash-v1' }));
      expect(usePluginStore.getState().plugins[0].bundleHash).toBe('hash-v1');
    });

    it('starts the plugins after a sign-in when the first call ran signed out', async () => {
      const { loadPlugin } = await import('@/lib/plugin-loader');
      // The mail view mounts before the user has signed in.
      mocks.apiFetch.mockResolvedValueOnce({ ok: false, status: 401, json: async () => ({ error: 'Not authenticated' }) });

      await usePluginStore.getState().initializePlugins();
      expect(usePluginStore.getState().initialized).toBe(false);
      expect(loadPlugin).not.toHaveBeenCalled();

      // plugin-app-events calls again once the user is signed in.
      await usePluginStore.getState().initializePlugins();
      expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin' }));
      expect(usePluginStore.getState().initialized).toBe(true);
    });

    it('starts the plugins when a call made after the sign-in joined the signed-out one', async () => {
      const { loadPlugin } = await import('@/lib/plugin-loader');
      let answer!: (r: unknown) => void;
      mocks.apiFetch.mockImplementationOnce(() => new Promise((r) => { answer = r; }));

      const beforeSignIn = usePluginStore.getState().initializePlugins();
      const afterSignIn = usePluginStore.getState().initializePlugins();
      answer({ ok: false, status: 401, json: async () => ({}) });
      await Promise.all([beforeSignIn, afterSignIn]);

      expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'managed-plugin' }));
      expect(usePluginStore.getState().initialized).toBe(true);
    });

    it('keeps the record when the download fails so the error can surface at load time', async () => {
      usePluginStore.setState({ plugins: [syncedRecord()] });
      mocks.downloadManagedBundle.mockRejectedValue(new Error('Could not download the bundle (HTTP 503)'));
      vi.spyOn(console, 'error').mockImplementation(() => {});

      await usePluginStore.getState().initializePlugins();

      expect(pluginStorage.saveCode).not.toHaveBeenCalled();
      expect(usePluginStore.getState().plugins).toHaveLength(1);
      expect(usePluginStore.getState().initialized).toBe(true);
    });
  });
});

describe('installPlugin', () => {
  beforeEach(() => {
    resetStore();
  });

  it('keeps the translations a plugin ships', async () => {
    // Uploads are off unless the admin allows them.
    const { usePolicyStore } = await import('@/stores/policy-store');
    const { DEFAULT_POLICY } = await import('@/lib/admin/types');
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, pluginsUploadEnabled: true } } });
    const { extractPlugin } = await import('@/lib/plugin-validator');
    vi.mocked(extractPlugin).mockResolvedValueOnce({
      valid: true, errors: [], warnings: [], preview: null, code: 'module.exports = {}',
      manifest: {
        id: 'translated', name: 'T', version: '1.0.0', author: 'a', description: '', type: 'hook',
        permissions: [], entrypoint: 'index.js', locales: { de: { hello: 'Hallo' } },
      },
    });

    const result = await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));

    expect(result.success).toBe(true);
    expect(usePluginStore.getState().plugins[0].locales).toEqual({ de: { hello: 'Hallo' } });
  });
});

describe('plugins the user installs', () => {
  const MANIFEST = {
    id: 'mine', name: 'Mine', version: '1.0.0', author: 'a', description: '', type: 'hook' as const,
    permissions: [], entrypoint: 'index.js',
  };

  async function setFeatures(features: Record<string, boolean>) {
    const { usePolicyStore } = await import('@/stores/policy-store');
    const { DEFAULT_POLICY } = await import('@/lib/admin/types');
    usePolicyStore.setState({ policy: { ...DEFAULT_POLICY, features: { ...DEFAULT_POLICY.features, ...features } } });
  }

  async function mockExtract() {
    const { extractPlugin } = await import('@/lib/plugin-validator');
    vi.mocked(extractPlugin).mockResolvedValue({
      valid: true, errors: [], warnings: [], preview: null, code: 'module.exports = {}', manifest: MANIFEST,
    });
  }

  beforeEach(() => {
    resetStore();
    localStorage.removeItem('server-managed-plugin-ids');
    mocks.apiFetch.mockReset();
  });

  it('refuses an install when the admin turned uploads off', async () => {
    await setFeatures({ pluginsUploadEnabled: false });
    await mockExtract();

    const result = await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));

    expect(result).toMatchObject({ success: false, reason: 'uploads-disabled' });
    expect(usePluginStore.getState().plugins).toHaveLength(0);
  });

  it('refuses a user\'s ZIP unless the admin allowed uploads', async () => {
    await setFeatures({ pluginsEnabled: true });
    await mockExtract();

    const result = await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));

    expect(result).toMatchObject({ success: false, reason: 'uploads-disabled' });
  });

  it('refuses a package that reuses the id of an admin plugin', async () => {
    await setFeatures({ pluginsUploadEnabled: true, requirePluginApproval: false });
    await mockExtract();
    usePluginStore.setState({ plugins: [mockPlugin({ id: 'mine', managed: true })] });

    const result = await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));

    expect(result).toMatchObject({ success: false, reason: 'managed-id' });
    expect(usePluginStore.getState().plugins[0].managed).toBe(true);
  });

  it('sends the package for approval and keeps it off until approved', async () => {
    await setFeatures({ pluginsUploadEnabled: true, requirePluginApproval: true });
    await mockExtract();
    mocks.apiFetch.mockImplementation(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST') return new Response(JSON.stringify({ status: 'pending' }));
      return new Response(JSON.stringify({ status: 'pending' }));
    });

    const result = await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));
    await usePluginStore.getState().enablePlugin('mine');

    expect(result.approvalStatus).toBe('pending');
    const posted = mocks.apiFetch.mock.calls.find(([, init]) => (init as RequestInit | undefined)?.method === 'POST');
    expect((posted?.[1] as RequestInit).body).toBeInstanceOf(FormData);
    const plugin = usePluginStore.getState().plugins[0];
    expect(plugin.enabled).toBe(false);
    expect(plugin.error).toBe('approval-pending');
  });

  it('turns an approved package on', async () => {
    await setFeatures({ pluginsUploadEnabled: true, requirePluginApproval: true });
    await mockExtract();
    mocks.apiFetch.mockImplementation(async () => new Response(JSON.stringify({ status: 'approved' })));

    await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));
    await usePluginStore.getState().enablePlugin('mine');

    expect(usePluginStore.getState().plugins[0].enabled).toBe(true);
  });

  it('does not load a user plugin whose approval was revoked', async () => {
    await setFeatures({ pluginsUploadEnabled: true, requirePluginApproval: true });
    const { loadPlugin } = await import('@/lib/plugin-loader');
    vi.mocked(loadPlugin).mockClear();
    usePluginStore.setState({ plugins: [mockPlugin({ id: 'mine', enabled: true, status: 'enabled', managed: false, approvalHash: 'a'.repeat(64) })] });
    mocks.apiFetch.mockImplementation(async (url: string) =>
      url.startsWith('/api/plugins') ? new Response(JSON.stringify({ plugins: [], themes: [] })) : new Response(JSON.stringify({ status: 'denied' })));

    await usePluginStore.getState().initializePlugins();

    expect(loadPlugin).not.toHaveBeenCalled();
    expect(usePluginStore.getState().plugins[0].error).toBe('approval-denied');
  });

  describe('updating', () => {
    const installed = (overrides: Partial<InstalledPlugin> = {}) => mockPlugin({
      id: 'mine', name: 'Mine', version: '1.0.0', enabled: true, status: 'enabled', managed: false, chosen: true,
      permissions: ['email:read', 'http:fetch'], grantedPermissions: ['email:read', 'http:fetch'], httpOrigins: ['https://a.example'],
      settings: { kept: 1 }, ...overrides,
    });
    async function update(manifest: Record<string, unknown>) {
      const { extractPlugin } = await import('@/lib/plugin-validator');
      vi.mocked(extractPlugin).mockResolvedValueOnce({
        valid: true, errors: [], warnings: [], preview: null, code: 'module.exports = { v: 2 }',
        manifest: { ...MANIFEST, version: '2.0.0', permissions: ['email:read', 'http:fetch'], httpOrigins: ['https://a.example'], ...manifest },
      } as never);
      return usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));
    }
    function answerConsent(answer: boolean) {
      const seen: { permissions: string[]; updatedTo?: string }[] = [];
      const stop = subscribeConsent(() => {
        const request = consentHead();
        if (!request) return;
        seen.push({ permissions: request.permissions, updatedTo: request.updatedTo });
        queueMicrotask(() => resolveConsent(answer));
      });
      return { seen, stop };
    }

    beforeEach(async () => {
      await setFeatures({ pluginsUploadEnabled: true, requirePluginApproval: false });
      const { loadPlugin } = await import('@/lib/plugin-loader');
      vi.mocked(loadPlugin).mockClear();
    });

    it('keeps a running plugin on and asks for nothing when the permissions are the same', async () => {
      const { loadPlugin, deactivatePlugin } = await import('@/lib/plugin-loader');
      usePluginStore.setState({ plugins: [installed()] });
      const consent = answerConsent(false);

      const result = await update({});
      consent.stop();

      expect(result).toMatchObject({ success: true, updatedFrom: '1.0.0', version: '2.0.0' });
      expect(consent.seen).toEqual([]);
      expect(usePluginStore.getState().plugins[0]).toMatchObject({ version: '2.0.0', enabled: true, grantedPermissions: ['email:read', 'http:fetch'], settings: { kept: 1 }, chosen: true });
      expect(deactivatePlugin).toHaveBeenCalledWith('mine');
      expect(loadPlugin).toHaveBeenCalledWith(expect.objectContaining({ id: 'mine', version: '2.0.0' }));
    });

    it('asks only for what is new, as an update, and stays on when allowed', async () => {
      usePluginStore.setState({ plugins: [installed()] });
      const consent = answerConsent(true);

      await update({ permissions: ['email:read', 'http:fetch', 'calendar:read'] });
      consent.stop();

      expect(consent.seen).toEqual([{ permissions: ['calendar:read'], updatedTo: '2.0.0' }]);
      expect(usePluginStore.getState().plugins[0]).toMatchObject({ enabled: true, grantedPermissions: ['email:read', 'http:fetch', 'calendar:read'] });
    });

    it('asks for web access again when the new version reaches more hosts', async () => {
      usePluginStore.setState({ plugins: [installed()] });
      const consent = answerConsent(true);

      await update({ httpOrigins: ['https://a.example', 'https://b.example'] });
      consent.stop();

      expect(consent.seen).toEqual([{ permissions: ['http:fetch'], updatedTo: '2.0.0' }]);
    });

    it('installs the update but leaves it off when the user refuses what is new', async () => {
      const { loadPlugin } = await import('@/lib/plugin-loader');
      usePluginStore.setState({ plugins: [installed()] });
      const consent = answerConsent(false);

      const result = await update({ permissions: ['email:read', 'http:fetch', 'email:send'] });
      consent.stop();

      expect(result).toMatchObject({ success: true, updateLeftOff: true });
      expect(usePluginStore.getState().plugins[0]).toMatchObject({ version: '2.0.0', enabled: false, grantedPermissions: ['email:read', 'http:fetch'] });
      expect(loadPlugin).not.toHaveBeenCalled();
    });

    it('drops grants the new version no longer asks for', async () => {
      usePluginStore.setState({ plugins: [installed()] });
      await update({ permissions: ['email:read'], httpOrigins: [] });
      expect(usePluginStore.getState().plugins[0].grantedPermissions).toEqual(['email:read']);
    });

    it('leaves the old version running when the new one cannot be stored', async () => {
      const { deactivatePlugin } = await import('@/lib/plugin-loader');
      vi.mocked(deactivatePlugin).mockClear();
      vi.mocked(pluginStorage.saveCode).mockRejectedValueOnce(new Error('QuotaExceededError'));
      usePluginStore.setState({ plugins: [installed()] });

      const result = await update({});

      expect(result).toMatchObject({ success: false, reason: 'storage', error: 'QuotaExceededError' });
      expect(usePluginStore.getState().plugins[0]).toMatchObject({ version: '1.0.0', enabled: true });
      expect(deactivatePlugin).not.toHaveBeenCalled();
    });
  });

  it('says which Bulwark version a plugin needs', async () => {
    await setFeatures({ pluginsUploadEnabled: true });
    const { extractPlugin } = await import('@/lib/plugin-validator');
    vi.mocked(extractPlugin).mockResolvedValueOnce({ valid: false, errors: ['Needs Bulwark 1.30.0 or later (this is 1.23.0)'], warnings: [], preview: null, code: '', manifest: null });

    const result = await usePluginStore.getState().installPlugin(new File(['x'], 'p.zip'));

    expect(result).toMatchObject({ success: false, reason: 'needs-version', needsVersion: { required: '1.30.0', current: '1.23.0' } });
  });
});

describe('updatePluginSettings', () => {
  it('sends the new settings to the running plugin right away', () => {
    // Settings used to reach a plugin only after a reload.
    resetStore();
    bridge.setSettings.mockClear();
    usePluginStore.setState({ plugins: [mockPlugin({
      id: 'p', settings: {},
      settingsSchema: { size: { type: 'number', label: 'Size', default: 160, min: 16, max: 512 } },
    })] });

    usePluginStore.getState().updatePluginSettings('p', { size: 9000 });

    expect(usePluginStore.getState().plugins[0].settings.size).toBe(512);
    expect(bridge.setSettings).toHaveBeenCalledWith({ size: 512 });
  });

  it('passes on settings that arrive another way, and new slots start with them', () => {
    resetStore();
    bridge.setSettings.mockClear();
    const plugin = mockPlugin({ id: 'synced', settings: { zone: 'Europe/Berlin' } });
    usePluginStore.setState({ plugins: [plugin] });
    registerActive({ plugin, code: '', tier: 'untrusted', background: {}, slotOffers: [], hookDisposables: [] } as never);
    try {
      // A server sync replaces the plugin list without updatePluginSettings.
      usePluginStore.setState({ plugins: [{ ...plugin, settings: { zone: 'Asia/Tokyo' } }] });

      expect(bridge.setSettings).toHaveBeenCalledWith(expect.objectContaining({ zone: 'Asia/Tokyo' }));
      expect(getActive('synced')?.plugin.settings).toEqual({ zone: 'Asia/Tokyo' });
    } finally {
      deregisterActive('synced');
    }
  });
});

describe('plugins the admin removed', () => {
  it('lose what they stored, like an uninstalled plugin', async () => {
    // Their data used to survive and come back when the admin re-added them.
    resetStore();
    localStorage.setItem('server-managed-plugin-ids', JSON.stringify(['gone']));
    localStorage.setItem('plugin:gone:@acct:notes', '"secret"');
    usePluginStore.setState({ plugins: [mockPlugin({ id: 'gone', managed: true })] });
    mocks.apiFetch.mockImplementation(async () => new Response(JSON.stringify({ plugins: [], themes: [] })));
    // The list a refresh earlier lacked it too: one list alone isn't enough (lib/plugin-gone.ts).
    localStorage.setItem('plugin-gone-seen', JSON.stringify({ gone: Date.now() - 2 * 60_000 }));

    await usePluginStore.getState().initializePlugins();

    expect(usePluginStore.getState().plugins.some((p) => p.id === 'gone')).toBe(false);
    expect(localStorage.getItem('plugin:gone:@acct:notes')).toBeNull();
    expect(pluginStorage.deletePreview).toHaveBeenCalledWith('gone');
    expect(forgetSlotOffers).toHaveBeenCalledWith('gone');
  });

  it('keep everything when only one list lacks them', async () => {
    resetStore();
    localStorage.setItem('server-managed-plugin-ids', JSON.stringify(['gone']));
    localStorage.setItem('plugin:gone:@acct:notes', '"secret"');
    usePluginStore.setState({ plugins: [mockPlugin({ id: 'gone', managed: true })] });
    mocks.apiFetch.mockImplementation(async () => new Response(JSON.stringify({ plugins: [], themes: [] })));

    await usePluginStore.getState().initializePlugins();

    expect(usePluginStore.getState().plugins.some((p) => p.id === 'gone')).toBe(true);
    expect(localStorage.getItem('plugin:gone:@acct:notes')).toBe('"secret"');
    // Still the server's, for the next list to decide.
    expect(JSON.parse(localStorage.getItem('server-managed-plugin-ids') ?? '[]')).toContain('gone');
  });
});

describe('a full sign-out', () => {
  // On a shared browser the next person used to run the previous user's
  // plugins with that user's grants and settings, without being asked.
  it("drops the user's grants and settings from plugins they installed and leaves them off", () => {
    usePluginStore.setState({
      plugins: [
        mockPlugin({
          id: 'mine', enabled: true, status: 'running', permissions: ['email:read', 'http:fetch'],
          grantedPermissions: ['email:read', 'http:fetch'], settings: { token: 'a-secret' },
        }),
        mockPlugin({ id: 'admins', managed: true, enabled: true, status: 'running', settings: { mode: 'dark' } }),
      ],
    });

    purgeSignedOutData();
    window.dispatchEvent(new Event('pagehide'));

    const [mine, admins] = usePluginStore.getState().plugins;
    expect(mine).toMatchObject({ id: 'mine', enabled: false, settings: {} });
    expect(mine.grantedPermissions).toBeUndefined();
    expect(deactivatePlugin).toHaveBeenCalledWith('mine');
    expect(admins).toMatchObject({ id: 'admins', enabled: true, status: 'running', settings: { mode: 'dark' } });
    const stored = JSON.parse(localStorage.getItem('plugin-storage')!).state.plugins;
    expect(stored[0]).toMatchObject({ id: 'mine', enabled: false, settings: {} });
    expect(stored[0].grantedPermissions).toBeUndefined();
    expect(pluginStorage.deleteCode).not.toHaveBeenCalled();
  });
});

describe('saving the plugin list', () => {
  const writes = (setItem: { mock: { calls: unknown[][] } }) =>
    setItem.mock.calls.filter(([key]) => key === 'plugin-storage') as [string, string][];

  it('writes once for a burst of changes, and not again when only the status changed', () => {
    // Write what the reset in beforeEach left pending, before counting.
    window.dispatchEvent(new Event('pagehide'));
    vi.useFakeTimers();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    try {
      usePluginStore.setState({ plugins: [mockPlugin({ enabled: true, status: 'enabled', locales: { de: { hello: 'Hallo' } } })] });
      // Start-up: one status change per plugin and step.
      for (let i = 0; i < 10; i++) usePluginStore.getState().setPluginStatus('test-plugin', i % 2 ? 'running' : 'enabled');
      expect(writes(setItem)).toHaveLength(0);

      vi.advanceTimersByTime(PLUGIN_PERSIST_DELAY_MS);
      expect(writes(setItem)).toHaveLength(1);
      expect(JSON.parse(writes(setItem)[0][1]).state.plugins[0]).toMatchObject({ id: 'test-plugin', status: 'enabled' });
      // The translations are kept apart (plugin-locales.ts), not in the list parsed at start.
      expect(JSON.parse(writes(setItem)[0][1]).state.plugins[0]).not.toHaveProperty('locales');
      expect(JSON.parse(localStorage.getItem('plugin-locales:test-plugin') ?? '{}').locales).toEqual({ de: { hello: 'Hallo' } });

      // The status is not stored, so the text is the same: nothing to write.
      usePluginStore.getState().setPluginStatus('test-plugin', 'error', 'boom');
      vi.advanceTimersByTime(PLUGIN_PERSIST_DELAY_MS);
      expect(writes(setItem)).toHaveLength(1);

      usePluginStore.setState((s) => ({ plugins: s.plugins.map((p) => ({ ...p, settings: { theme: 'dark' } })) }));
      vi.advanceTimersByTime(PLUGIN_PERSIST_DELAY_MS);
      expect(writes(setItem)).toHaveLength(2);
      expect(JSON.parse(writes(setItem)[1][1]).state.plugins[0].settings).toEqual({ theme: 'dark' });
    } finally {
      setItem.mockRestore();
      vi.useRealTimers();
    }
  });

  it('writes a pending change right away when the page is hidden', () => {
    window.dispatchEvent(new Event('pagehide'));
    vi.useFakeTimers();
    const setItem = vi.spyOn(Storage.prototype, 'setItem');
    try {
      usePluginStore.setState({ plugins: [mockPlugin({ id: 'hidden-test', enabled: true })] });
      expect(writes(setItem)).toHaveLength(0);
      window.dispatchEvent(new Event('pagehide'));
      expect(writes(setItem)).toHaveLength(1);
      expect(JSON.parse(writes(setItem)[0][1]).state.plugins[0].id).toBe('hidden-test');
    } finally {
      setItem.mockRestore();
      vi.useRealTimers();
    }
  });
});

describe('a plugin an admin installed, and the certificates on this computer', () => {
  const serverSmime = {
    id: 'smime', name: 'S/MIME', version: '1.5.0', author: 'a', description: '', type: 'hook', tier: 'privileged',
    permissions: ['crypto:full', 'keystore'], entrypoint: 'index.js', forceEnabled: true, bundleHash: 'h',
  };
  const local = (overrides: Partial<InstalledPlugin> = {}) => mockPlugin({
    id: 'smime', name: 'S/MIME', version: '1.5.0', tier: 'privileged', managed: true, enabled: true, status: 'enabled', adminApproved: true, bundleHash: 'h',
    permissions: ['crypto:full', 'keystore'], ...overrides,
  });
  const answerConsent = (answer: boolean) => {
    const seen: string[][] = [];
    const stop = subscribeConsent(() => {
      const request = consentHead();
      if (!request) return;
      seen.push(request.permissions);
      queueMicrotask(() => resolveConsent(answer));
    });
    return { seen, stop };
  };
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  beforeEach(() => {
    localStorage.clear();
    resetStore();
    (window as { bulwarkDesktop?: unknown }).bulwarkDesktop = { version: 1, keystore: {} };
    vi.mocked(pluginStorage.codeIds).mockResolvedValue(['smime']);
    mocks.apiFetch.mockImplementation(async (url: string) => (String(url).startsWith('/api/plugins')
      ? new Response(JSON.stringify({ plugins: [serverSmime], themes: [] }))
      : new Response(JSON.stringify({}))));
  });
  afterEach(() => { delete (window as { bulwarkDesktop?: unknown }).bulwarkDesktop; });

  it('asks this person, for that alone, and keeps a yes', async () => {
    usePluginStore.setState({ plugins: [local()] });
    const { seen, stop } = answerConsent(true);
    await usePluginStore.getState().initializePlugins();
    await settle();
    stop();
    expect(seen).toEqual([['keystore']]);
    expect(usePluginStore.getState().plugins[0].grantedPermissions).toEqual(['keystore']);
  });

  it('asks when an update adds it to a plugin that had none', async () => {
    usePluginStore.setState({ plugins: [local({ permissions: ['crypto:full'], version: '1.4.0' })] });
    vi.mocked(mocks.downloadManagedBundle).mockResolvedValue('code');
    const { seen, stop } = answerConsent(true);
    await usePluginStore.getState().initializePlugins();
    await settle();
    stop();
    expect(seen).toEqual([['keystore']]);
  });

  it('runs it either way, and a no is not asked again', async () => {
    const { loadPlugin } = await import('@/lib/plugin-loader');
    vi.mocked(loadPlugin).mockClear();
    usePluginStore.setState({ plugins: [local()] });
    const first = answerConsent(false);
    await usePluginStore.getState().initializePlugins();
    await settle();
    first.stop();
    expect(first.seen).toHaveLength(1);
    expect(loadPlugin).toHaveBeenCalledTimes(1);
    expect(usePluginStore.getState().plugins[0].grantedPermissions ?? []).not.toContain('keystore');
    usePluginStore.setState({ initialized: false });
    const second = answerConsent(true);
    await usePluginStore.getState().initializePlugins();
    await settle();
    second.stop();
    expect(second.seen).toEqual([]);
  });

  it('starts the plugin again after a yes, so it sees what it was given', async () => {
    const { loadPlugin } = await import('@/lib/plugin-loader');
    vi.mocked(loadPlugin).mockClear();
    vi.mocked(deactivatePlugin).mockClear();
    usePluginStore.setState({ plugins: [local()] });
    const { stop } = answerConsent(true);
    await usePluginStore.getState().initializePlugins();
    await settle();
    stop();
    expect(deactivatePlugin).toHaveBeenCalledWith('smime');
    expect(vi.mocked(loadPlugin).mock.lastCall?.[0]).toMatchObject({ grantedPermissions: ['keystore'] });
  });

  it('asks nothing in a browser, where there is no such thing', async () => {
    delete (window as { bulwarkDesktop?: unknown }).bulwarkDesktop;
    usePluginStore.setState({ plugins: [local()] });
    const { seen, stop } = answerConsent(true);
    await usePluginStore.getState().initializePlugins();
    await settle();
    stop();
    expect(seen).toEqual([]);
  });

  it('asks nothing for a plugin that does not want it', async () => {
    mocks.apiFetch.mockImplementation(async (url: string) => (String(url).startsWith('/api/plugins')
      ? new Response(JSON.stringify({ plugins: [{ ...serverSmime, permissions: ['crypto:full'] }], themes: [] }))
      : new Response(JSON.stringify({}))));
    usePluginStore.setState({ plugins: [local({ permissions: ['crypto:full'] })] });
    const { seen, stop } = answerConsent(true);
    await usePluginStore.getState().initializePlugins();
    await settle();
    stop();
    expect(seen).toEqual([]);
  });

  it('asks when someone turns it on themselves, and its other permissions stay the admin\'s call', async () => {
    usePluginStore.setState({ plugins: [local({ enabled: false, status: 'installed', forceEnabled: false })] });
    const { seen, stop } = answerConsent(true);
    await usePluginStore.getState().enablePlugin('smime');
    stop();
    expect(seen).toEqual([['keystore']]);
    expect(usePluginStore.getState().plugins[0]).toMatchObject({ enabled: true, grantedPermissions: ['keystore'] });
  });

  it('forgets the answer once everyone has signed out: the next person gets asked', async () => {
    usePluginStore.setState({ plugins: [local({ grantedPermissions: ['keystore'], declinedPermissions: ['keystore'] })] });
    await purgeSignedOutData();
    const [plugin] = usePluginStore.getState().plugins;
    expect(plugin.grantedPermissions ?? []).toEqual([]);
    expect(plugin.declinedPermissions ?? []).toEqual([]);
    expect(plugin.managed).toBe(true);
  });
});

// #2274: like the keystore, but in a browser, never in the desktop app.
describe("a plugin an admin installed, and this person's microphone, camera and screen", () => {
  const MEDIA = ['media:microphone', 'media:camera'];
  const local = (overrides: Partial<InstalledPlugin> = {}) => mockPlugin({
    id: 'calls', name: 'Calls', tier: 'privileged', managed: true, enabled: true, status: 'running', permissions: ['crypto:full', ...MEDIA], ...overrides,
  });
  const record = () => usePluginStore.getState().plugins[0];
  const answer = (yes: boolean) => {
    const seen: string[][] = [];
    const stop = subscribeConsent(() => {
      const request = consentHead();
      if (!request) return;
      seen.push(request.permissions);
      queueMicrotask(() => resolveConsent(yes));
    });
    return { seen, stop };
  };
  const loads = async () => vi.mocked((await import('@/lib/plugin-loader')).loadPlugin);

  beforeEach(() => localStorage.clear());
  afterEach(() => { delete (window as { bulwarkDesktop?: unknown }).bulwarkDesktop; });

  it('asks in one question, and not in the desktop app', async () => {
    usePluginStore.setState({ plugins: [local({ enabled: false, status: 'installed' })] });
    const yes = answer(true);
    await usePluginStore.getState().enablePlugin('calls');
    yes.stop();
    expect(yes.seen).toEqual([MEDIA]);
    expect(record().grantedPermissions).toEqual(MEDIA);

    (window as { bulwarkDesktop?: unknown }).bulwarkDesktop = { version: 1 };
    usePluginStore.setState({ plugins: [local({ enabled: false, status: 'installed' })] });
    const desktop = answer(true);
    await usePluginStore.getState().enablePlugin('calls');
    desktop.stop();
    expect(desktop.seen).toEqual([]);
    expect(record()).toMatchObject({ enabled: true });
    expect(record().grantedPermissions ?? []).toEqual([]);
  });

  it('closes the open frames at once when one is taken back, and starts it again without', async () => {
    const loadPlugin = await loads();
    // The runtime is there once a plugin has started.
    usePluginStore.setState({ plugins: [local({ enabled: false })] });
    const { stop } = answer(true);
    await usePluginStore.getState().enablePlugin('calls');
    stop();
    vi.clearAllMocks();

    await usePluginStore.getState().setUserPermission('calls', 'media:microphone', false);
    expect(bridge.destroy).toHaveBeenCalledTimes(1);
    expect(deactivatePlugin).toHaveBeenCalledWith('calls');
    expect(record()).toMatchObject({ grantedPermissions: ['media:camera'], declinedPermissions: ['media:microphone'] });
    await vi.waitFor(() => expect(loadPlugin).toHaveBeenCalledTimes(1));
    expect(loadPlugin.mock.lastCall![0].grantedPermissions).toEqual(['media:camera']);
  });

  it('asks before giving one, and a no changes nothing', async () => {
    usePluginStore.setState({ plugins: [local({ declinedPermissions: MEDIA })] });
    const no = answer(false);
    await usePluginStore.getState().setUserPermission('calls', 'media:camera', true);
    no.stop();
    expect(no.seen).toEqual([['media:camera']]);
    expect(record().grantedPermissions ?? []).toEqual([]);
    const yes = answer(true);
    await usePluginStore.getState().setUserPermission('calls', 'media:camera', true);
    yes.stop();
    expect(record()).toMatchObject({ grantedPermissions: ['media:camera'], declinedPermissions: ['media:microphone'] });
  });

  it('gives nothing the user is not asked about', async () => {
    usePluginStore.setState({ plugins: [local()] });
    const { seen, stop } = answer(true);
    await usePluginStore.getState().setUserPermission('calls', 'media:screen', true);
    await usePluginStore.getState().setUserPermission('calls', 'email:read', true);
    stop();
    expect(seen).toEqual([]);
    expect(record().grantedPermissions ?? []).toEqual([]);
  });

  it('takes back what another tab took back, and takes no grant from there', () => {
    const inOtherTab = (plugin: InstalledPlugin) => window.dispatchEvent(new StorageEvent('storage', {
      key: 'plugin-storage', newValue: JSON.stringify({ state: { plugins: [plugin] }, version: 0 }),
    }));
    usePluginStore.setState({ plugins: [local({ grantedPermissions: MEDIA })] });
    inOtherTab(local({ grantedPermissions: ['media:camera'], declinedPermissions: ['media:microphone'] }));
    expect(record()).toMatchObject({ grantedPermissions: ['media:camera'], declinedPermissions: ['media:microphone'] });
    inOtherTab(local({ grantedPermissions: MEDIA, declinedPermissions: [] }));
    expect(record().grantedPermissions).toEqual(['media:camera']);
  });
});

describe('the order plugins start in', () => {
  const server = (id: string) => ({
    id, name: id, version: '1.0.0', author: 'admin', description: '', type: 'hook',
    permissions: [], entrypoint: 'index.js', forceEnabled: true, bundleHash: `hash-${id}`,
  });
  beforeEach(async () => {
    localStorage.clear();
    mocks.apiFetch.mockResolvedValue({ ok: true, json: async () => ({ plugins: [server('reader'), server('rows')], themes: [] }) });
    vi.mocked(pluginStorage.codeIds).mockResolvedValue(['reader', 'rows']);
    mocks.downloadManagedBundle.mockResolvedValue('code');
    // Their last start: 'reader' draws only a line in the composer and listens to messages
    // opening (a plugin that draws in the reader starts right after the list).
    const { rememberDeclaredHooks } = await import('@/lib/plugin-send-guards');
    localStorage.setItem('plugin-slot-offers:reader', JSON.stringify({ hash: 'hash-reader', slots: [{ name: 'composer-below-body', order: 100, hasShouldShow: false }] }));
    rememberDeclaredHooks({ id: 'reader', version: '1.0.0' }, 'hash-reader', ['onEmailOpen']);
    localStorage.setItem('plugin-slot-offers:rows', JSON.stringify({ hash: 'hash-rows', slots: [{ name: 'sidebar-section', order: 100, hasShouldShow: false }] }));
    rememberDeclaredHooks({ id: 'rows', version: '1.0.0' }, 'hash-rows', []);
  });

  it('starts a plugin needed only around a message after the others, as soon as a message opens', async () => {
    const { loadPlugin } = await import('@/lib/plugin-loader');
    const { useEmailStore } = await import('@/stores/email-store');
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await usePluginStore.getState().initializePlugins();
      const started = () => vi.mocked(loadPlugin).mock.calls.map(([p]) => p.id);
      expect(started()).toEqual(['rows']);
      useEmailStore.setState({ selectedEmail: { id: 'm1' } as never });
      await vi.waitFor(() => expect(started()).toEqual(['rows', 'reader']));
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      useEmailStore.setState({ selectedEmail: null });
    }
  });

  it('starts it at the latest when the page is idle', async () => {
    const { loadPlugin } = await import('@/lib/plugin-loader');
    vi.stubGlobal('requestIdleCallback', undefined);
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    try {
      await usePluginStore.getState().initializePlugins();
      const started = () => vi.mocked(loadPlugin).mock.calls.map(([p]) => p.id);
      expect(started()).toEqual(['rows']);
      await vi.advanceTimersByTimeAsync(ON_DEMAND_IDLE_TIMEOUT_MS);
      expect(started()).toEqual(['rows', 'reader']);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
    }
  });
});

describe('settings sync', () => {
  // A user's `secret` setting (an API key typed into a plugin's settings)
  // went up with Settings Sync like any other value, to the server and to
  // every browser the account signs in on.
  it("keeps a plugin's secret settings in this browser", async () => {
    const { exportPluginSync, importPluginSync, setPluginSyncAccount } = await import('@/lib/plugin-sandbox/synced-prefs');
    const { pluginSyncKey } = await import('@/lib/plugin-sync');
    localStorage.clear();
    setPluginSyncAccount(() => 'acc-sync');
    try {
      usePluginStore.setState({
        plugins: [mockPlugin({
          id: 'keyed',
          settingsSchema: {
            apiKey: { type: 'secret', label: 'API key', default: '' },
            zone: { type: 'string', label: 'Zone', default: '' },
          } as InstalledPlugin['settingsSchema'],
        })],
      });
      usePluginStore.getState().updatePluginSettings('keyed', { apiKey: 'sk-live-123', zone: 'Europe/Berlin' });

      const sent = JSON.stringify(exportPluginSync('acc-sync'));
      expect(sent).toContain('Europe/Berlin');
      expect(sent).not.toContain('sk-live-123');

      // Another browser (or an older version) sends settings with a secret in them.
      importPluginSync('acc-sync', {
        [pluginSyncKey.settings('keyed')]: { at: Date.now() + 60_000, v: { zone: 'Asia/Tokyo', apiKey: 'from-elsewhere' } },
      });
      expect(usePluginStore.getState().plugins[0].settings).toEqual({ zone: 'Asia/Tokyo', apiKey: 'sk-live-123' });
    } finally {
      setPluginSyncAccount(() => null);
    }
  });
});
// A plugin started on demand (only reader or composer parts) wasn't running
// when the user disconnected one of its accounts in Settings, and never heard
// onDisconnect: what it made on the other service stayed.
describe('a disconnect for a plugin that has not started yet', () => {
  beforeEach(() => {
    resetStore();
    localStorage.clear();
  });

  it('starts it first when it registered onDisconnect last time', async () => {
    const { loadPlugin } = await import('@/lib/plugin-loader');
    const { rememberDeclaredHooks } = await import('@/lib/plugin-send-guards');
    const plugin = mockPlugin({ id: 'immich', enabled: true, status: 'enabled', bundleHash: 'hash-immich' });
    usePluginStore.setState({ plugins: [plugin] });
    rememberDeclaredHooks(plugin, 'hash-immich', ['onDisconnect']);
    await usePluginStore.getState().startForHook('immich', 'onDisconnect');
    expect(vi.mocked(loadPlugin).mock.calls.map(([p]) => p.id)).toContain('immich');
  });

  it('leaves alone one that is off or never listened', async () => {
    const { loadPlugin } = await import('@/lib/plugin-loader');
    const { rememberDeclaredHooks } = await import('@/lib/plugin-send-guards');
    const off = mockPlugin({ id: 'off', enabled: false, status: 'installed', bundleHash: 'hash-off' });
    const deaf = mockPlugin({ id: 'deaf', enabled: true, status: 'enabled', bundleHash: 'hash-deaf' });
    usePluginStore.setState({ plugins: [off, deaf] });
    rememberDeclaredHooks(off, 'hash-off', ['onDisconnect']);
    rememberDeclaredHooks(deaf, 'hash-deaf', ['onAppReady']);
    vi.mocked(loadPlugin).mockClear();
    await usePluginStore.getState().startForHook('off', 'onDisconnect');
    await usePluginStore.getState().startForHook('deaf', 'onDisconnect');
    expect(loadPlugin).not.toHaveBeenCalled();
  });
});
