/**
 * #1327: an admin's plugin turned on or off, and plugin settings, follow the
 * account to its other browsers through Settings Sync.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';

vi.mock('@/lib/plugin-storage', async () => (await import('./helpers/plugin-storage')).emptyPluginStorage());
vi.mock('@/lib/plugin-runtime', () => ({
  loadPlugin: vi.fn().mockResolvedValue(undefined),
  deactivatePlugin: vi.fn(),
  runUninstallHook: vi.fn().mockResolvedValue(undefined),
  setPluginStoreAccessor: vi.fn(),
  setupAutoDisable: vi.fn(),
  setSandboxLocale: vi.fn(),
  forgetSlotOffers: vi.fn(),
  unwatchPluginConfig: vi.fn(),
  watchServerRemovals: vi.fn(),
  forEachInstance: vi.fn(),
}));
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn(), downloadManagedBundle: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
vi.mock('@/lib/plugin-sandbox/bundle-fetch', () => ({
  downloadManagedBundle: (...args: unknown[]) => mocks.downloadManagedBundle(...args),
  checkManagedShape: async () => ({ kind: 'unsigned' }),
}));

import { usePluginStore } from '@/stores/plugin-store';
import { useAccountStore } from '@/stores/account-store';
import { useSettingsStore } from '@/stores/settings-store';
import { generateAccountId } from '@/lib/account-utils';

const USER = 'alice@example.com';
const SERVER = 'https://mail.example.com';
const ACCOUNT = generateAccountId(USER, SERVER);

function adminPlugin(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'paperless', name: 'Paperless', version: '1.0.0', author: 'x', description: '', type: 'hook',
    entrypoint: 'index.js', permissions: [], enabled: true, status: 'enabled', managed: true, forceEnabled: false,
    adminApproved: true, autoEnabled: true, settings: {},
    settingsSchema: { url: { type: 'string', label: 'Address', default: '' } },
    ...overrides,
  };
}

function pushed(): Record<string, { at: number; v?: unknown }> {
  return JSON.parse(useSettingsStore.getState().exportSettings({ forSync: true })).pluginSync;
}

function pull(pluginSync: unknown): void {
  useSettingsStore.getState().importSettings(JSON.stringify({ pluginSync }), { serverAccountId: ACCOUNT });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
  useAccountStore.setState({ accounts: [], activeAccountId: null });
  usePluginStore.setState({ plugins: [adminPlugin()], settingsAccount: null, initialized: true });
  useSettingsStore.getState().enableSync(USER, SERVER);
});

describe('managed mailbox labels', () => {
  it.each([
    [{}, 'Счета'],
    [{ mailboxDisplayNamesV1: '{"ru":{"Bills":"К оплате"}}' }, 'К оплате'],
    [{ mailboxDisplayNamesV1: '{}' }, undefined],
  ] as const)('uses only public config and honours admin overrides %j', async (saved, expected) => {
    usePluginStore.setState({ plugins: [], initialized: false });
    mocks.downloadManagedBundle.mockResolvedValue('export default {}');
    const provider = {
      ...adminPlugin({ id: 'labels', permissions: ['admin:config'], forceEnabled: true }),
      mailboxLabelDefault: '{"ru":{"Bills":"Счета"}}',
    };
    mocks.apiFetch.mockImplementation(async (path: string) => {
      if (path === '/api/plugins') return Response.json({ plugins: [provider], themes: [] });
      if (path === '/api/admin/plugins/labels/config?public=1') return Response.json(saved);
      throw new Error('Unexpected config URL');
    });
    await usePluginStore.getState().initializePlugins();
    const [plugin] = usePluginStore.getState().plugins;
    expect(plugin).toMatchObject({ id: 'labels', managed: true, enabled: true });
    expect(plugin.mailboxLabels?.[0]?.[2]).toBe(expected);
    expect(mocks.apiFetch.mock.calls.map(args => args[0])).toContain('/api/admin/plugins/labels/config?public=1');
  });
});

describe('what goes up with the settings', () => {
  it("an admin's plugin the user turned off here", () => {
    usePluginStore.getState().disablePlugin('paperless');
    const entry = pushed()['paperless|on'];
    expect(entry.v).toBe(false);
    expect(entry.at).toBeGreaterThan(1);
  });

  it("a plugin's settings changed here", () => {
    usePluginStore.getState().updatePluginSettings('paperless', { url: 'https://docs.example.com' });
    expect(pushed()['paperless|settings'].v).toEqual({ url: 'https://docs.example.com' });
  });

  it('choices made before this browser synced them, as the oldest change', () => {
    usePluginStore.setState({ plugins: [adminPlugin({ enabled: false, chosen: true, settings: { url: 'https://a.example' } })] });
    const entries = pushed();
    expect(entries['paperless|on']).toEqual({ at: 1, v: false });
    expect(entries['paperless|settings']).toEqual({ at: 1, v: { url: 'https://a.example' } });
  });

  it('nothing for an admin plugin nobody chose', () => {
    expect(pushed()).toEqual({});
  });
});

describe("another browser's choices", () => {
  it('turn the plugin off here and bring its settings', () => {
    pull({ 'paperless|on': { at: 5, v: false }, 'paperless|settings': { at: 5, v: { url: 'https://docs.example.com' } } });
    const plugin = usePluginStore.getState().plugins[0];
    expect(plugin.enabled).toBe(false);
    expect(plugin.chosen).toBe(true);
    expect(plugin.settings).toEqual({ url: 'https://docs.example.com' });
  });

  it("don't replace a newer change made here", () => {
    usePluginStore.getState().updatePluginSettings('paperless', { url: 'https://mine.example' });
    pull({ 'paperless|settings': { at: 5, v: { url: 'https://older.example' } } });
    expect(usePluginStore.getState().plugins[0].settings).toEqual({ url: 'https://mine.example' });
  });

  it('wait for an admin plugin this browser has not fetched yet', async () => {
    usePluginStore.setState({ plugins: [], initialized: false });
    pull({ 'paperless|on': { at: 5, v: false }, 'paperless|settings': { at: 5, v: { url: 'https://docs.example.com' } } });
    mocks.downloadManagedBundle.mockResolvedValue('export default {}');
    mocks.apiFetch.mockImplementation(async () => new Response(JSON.stringify({
      plugins: [{
        id: 'paperless', name: 'Paperless', version: '1.0.0', author: 'x', description: '', type: 'hook',
        permissions: [], entrypoint: 'index.js', forceEnabled: false, defaultOn: true,
      }],
      themes: [],
    })));

    await usePluginStore.getState().initializePlugins();

    const plugin = usePluginStore.getState().plugins.find((p) => p.id === 'paperless');
    expect(plugin?.enabled).toBe(false);
    expect(plugin?.chosen).toBe(true);
    expect(plugin?.settings).toEqual({ url: 'https://docs.example.com' });
  });

  it("don't turn off a plugin the admin forces on", () => {
    usePluginStore.setState({ plugins: [adminPlugin({ forceEnabled: true })] });
    pull({ 'paperless|on': { at: 5, v: false } });
    expect(usePluginStore.getState().plugins[0].enabled).toBe(true);
  });

  it('are not pushed back as changes made here', () => {
    pull({ 'paperless|on': { at: 5, v: false } });
    expect(pushed()['paperless|on']).toEqual({ at: 5, v: false });
  });
});

describe('several accounts', () => {
  const OTHER_USER = 'bob@example.com';
  const OTHER = generateAccountId(OTHER_USER, SERVER);
  const shown = () => usePluginStore.getState().plugins[0].settings;
  const signedIn = (activeAccountId: string) => useAccountStore.setState({ accounts: [{ id: ACCOUNT }, { id: OTHER }] as never, activeAccountId });

  /** The order of a switch: sync goes off, the other account is active, its settings are loaded, sync goes on. */
  function switchTo(user: string, server: unknown = {}): void {
    const accountId = generateAccountId(user, SERVER);
    useSettingsStore.getState().disableSync();
    useAccountStore.setState({ activeAccountId: accountId });
    useSettingsStore.getState().importSettings(JSON.stringify({ pluginSync: server }), { serverAccountId: accountId });
    useSettingsStore.getState().enableSync(user, SERVER);
  }

  it("start a new one with the plugin's defaults, and save nothing of the other's as its own", () => {
    signedIn(ACCOUNT);
    usePluginStore.getState().updatePluginSettings('paperless', { url: 'https://alice.example' });
    usePluginStore.getState().disablePlugin('paperless');
    switchTo(OTHER_USER);
    expect(shown()).toEqual({});
    expect(pushed()).toEqual({});
  });

  it("keep a change through a switch there and back, with the other's settings in between", () => {
    signedIn(ACCOUNT);
    switchTo(OTHER_USER, { 'paperless|settings': { at: 5, v: { url: 'https://bob.example' } } });
    switchTo(USER);
    usePluginStore.getState().updatePluginSettings('paperless', { url: 'https://alice.example' });
    const saved = pushed();
    switchTo(OTHER_USER);
    expect(shown()).toEqual({ url: 'https://bob.example' });
    switchTo(USER, saved);
    expect(shown()).toEqual({ url: 'https://alice.example' });
  });

  it('keep them apart without Settings Sync, secrets too', () => {
    useSettingsStore.getState().disableSync();
    usePluginStore.setState({ plugins: [adminPlugin({ settingsSchema: { key: { type: 'secret', label: 'Key', default: '' } } })] });
    signedIn(ACCOUNT);
    usePluginStore.getState().updatePluginSettings('paperless', { key: 'of-alice' });
    useAccountStore.setState({ activeAccountId: OTHER });
    expect(shown()).toEqual({});
    useAccountStore.setState({ activeAccountId: ACCOUNT });
    expect(shown()).toEqual({ key: 'of-alice' });
  });

  it("put what comes late for one account into that one's settings, not on screen", () => {
    signedIn(OTHER);
    pull({ 'paperless|settings': { at: 5, v: { url: 'https://alice.example' } } });
    expect(shown()).toEqual({});
    useAccountStore.setState({ activeAccountId: ACCOUNT });
    expect(shown()).toEqual({ url: 'https://alice.example' });
  });
});

// Until 1.25.2 every account of a browser used the settings in the list.
describe('the first start with settings per account', () => {
  const OTHER = generateAccountId('bob@example.com', SERVER);
  const NEW = generateAccountId('carol@example.com', SERVER);
  const list = (settings: Record<string, unknown>) => localStorage.setItem('plugin-storage', JSON.stringify({ state: { plugins: [adminPlugin({ settings })] }, version: 0 }));

  /** A page load, with what storage has. */
  async function load(ids: string[], activeAccountId: string | null) {
    localStorage.setItem('account-registry', JSON.stringify({ state: { accounts: ids.map((id) => ({ id })), activeAccountId, defaultAccountId: null }, version: 1 }));
    vi.resetModules();
    const { useAccountStore: accounts } = await import('@/stores/account-store');
    const { usePluginStore: plugins } = await import('@/stores/plugin-store');
    return (id: string) => {
      accounts.setState((state) => ({ accounts: [...state.accounts.filter((a) => a.id !== id), { id }] as never, activeAccountId: id }));
      return plugins.getState().plugins[0].settings;
    };
  }

  it.each([['with one active', ACCOUNT], ['with nobody active yet', null]])('gives them to every account without its own, %s', async (_name, active) => {
    list({ url: 'https://shared.example' });
    const settingsOf = await load([ACCOUNT, OTHER], active);
    expect(settingsOf(OTHER)).toEqual({ url: 'https://shared.example' });
    expect(settingsOf(ACCOUNT)).toEqual({ url: 'https://shared.example' });
  });

  it('gives an account what it last synced instead', async () => {
    localStorage.setItem(`plugin-sync:@${encodeURIComponent(ACCOUNT)}`, JSON.stringify({ 'paperless|settings': { at: 9, v: { url: 'https://alice.example' } } }));
    list({ url: 'https://bob.example' });
    const settingsOf = await load([ACCOUNT, OTHER], ACCOUNT);
    expect(settingsOf(ACCOUNT)).toEqual({ url: 'https://alice.example' });
    expect(settingsOf(OTHER)).toEqual({ url: 'https://bob.example' });
  });

  it('starts an account that signs in for the first time after it with the defaults', async () => {
    list({ url: 'https://shared.example' });
    const settingsOf = await load([ACCOUNT], null);
    expect(settingsOf(NEW)).toEqual({});
    expect(settingsOf(ACCOUNT)).toEqual({ url: 'https://shared.example' });
  });

  it("doesn't give out a list an older version saves later", async () => {
    list({});
    await load([ACCOUNT], ACCOUNT);
    list({ url: 'https://old-tab.example' });
    const settingsOf = await load([ACCOUNT, NEW], ACCOUNT);
    expect(settingsOf(ACCOUNT)).toEqual({});
    expect(settingsOf(NEW)).toEqual({});
  });

  it('keeps them on screen when the browser stores nothing, and says so', async () => {
    list({ url: 'https://shared.example' });
    const setItem = Storage.prototype.setItem;
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const full = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
      if (key.startsWith('plugin:')) throw new Error('QuotaExceededError');
      setItem.call(this, key, value);
    });
    try {
      const settingsOf = await load([ACCOUNT, OTHER], ACCOUNT);
      expect(settingsOf(ACCOUNT)).toEqual({ url: 'https://shared.example' });
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('did not store the settings'));
    } finally {
      full.mockRestore();
      warn.mockRestore();
    }
  });
});

describe('with Settings Sync off', () => {
  it('nothing is kept for the account', () => {
    useSettingsStore.getState().disableSync();
    usePluginStore.getState().disablePlugin('paperless');
    expect(Object.keys(localStorage).some((key) => key.startsWith('plugin-sync:'))).toBe(false);
  });
});
