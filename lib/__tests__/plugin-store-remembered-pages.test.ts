import { describe, it, expect, vi, beforeEach } from 'vitest';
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
  loadPlugin: vi.fn().mockResolvedValue(undefined),
  deactivatePlugin: vi.fn(),
  setPluginStoreAccessor: vi.fn(),
  setupAutoDisable: vi.fn(),
  setSandboxLocale: vi.fn(),
  forgetSlotOffers: vi.fn(),
}));

vi.mock('@/lib/plugin-hooks', () => ({
  removeAllPluginHooks: vi.fn(),
}));

const mocks = vi.hoisted(() => ({
  apiFetch: vi.fn(),
  downloadManagedBundle: vi.fn(),
}));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
const bridge = vi.hoisted(() => ({ setSettings: vi.fn() }));
vi.mock('@/lib/plugin-sandbox/host-bridge', () => ({
  forEachInstance: (_id: string, fn: (i: { setSettings: typeof bridge.setSettings }) => void) => fn({ setSettings: bridge.setSettings }),
  snapshotRegionalSettings: vi.fn((locale: string) => ({
    locale,
    dateLocale: locale,
    hour12: false,
    timeZone: 'UTC',
    firstDayOfWeek: 1,
  })),
}));
vi.mock('@/lib/plugin-sandbox/bundle-fetch', () => ({
  downloadManagedBundle: (...args: unknown[]) => mocks.downloadManagedBundle(...args),
  checkManagedShape: async () => ({ kind: 'unsigned' }),
}));


// The rail's plugin entries from the first render: the store draws the pages
// each enabled plugin declared at the last page load as soon as it reads the
// plugin list from storage, and takes them down for a plugin that won't run.

const HASH = 'a'.repeat(64);

function record(overrides: Partial<InstalledPlugin> = {}): InstalledPlugin {
  return {
    id: 'notes', name: 'Notes', version: '1.0.0', author: 'admin', description: '', type: 'ui-extension',
    entrypoint: 'index.js', permissions: ['ui:app-page'], enabled: true, status: 'enabled', settings: {},
    managed: true, adminApproved: true, forceEnabled: true, bundleHash: HASH,
    ...overrides,
  };
}

async function freshStore(plugins: InstalledPlugin[], pages: Record<string, unknown>) {
  vi.resetModules();
  localStorage.clear();
  localStorage.setItem('plugin-storage', JSON.stringify({ state: { plugins }, version: 0 }));
  for (const [id, list] of Object.entries(pages)) {
    localStorage.setItem(`plugin-pages:${id}`, JSON.stringify({ hash: HASH, pages: list }));
  }
  const pagesModule = await import('@/lib/plugin-sandbox/pages');
  const loader = await import('@/lib/plugin-loader');
  const { usePluginStore } = await import('@/stores/plugin-store');
  return { usePluginStore, loader, ...pagesModule };
}

const ids = (all: Array<{ pluginId: string; id: string }>) => all.map((p) => `${p.pluginId}/${p.id}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.downloadManagedBundle.mockResolvedValue('bundle-code');
});

describe('remembered plugin pages', { timeout: 30_000 }, () => {
  it('are drawn as soon as the plugin list is read, before any plugin starts', async () => {
    const { allPages } = await freshStore(
      [record({ id: 'notes', name: 'Notes' }), record({ id: 'off', name: 'Off', enabled: false, status: 'installed' }), record({ id: 'polls', name: 'Polls' })],
      { notes: [{ id: 'list', title: 'Notes', icon: 'users' }], off: [{ id: 'x', title: 'X' }], polls: [{ id: 'open', title: 'Polls' }] },
    );
    expect(ids(allPages())).toEqual(['notes/list', 'polls/open']);
  });

  it('are taken down for a plugin that fails or is turned off', async () => {
    const { usePluginStore, allPages } = await freshStore(
      [record({ id: 'notes' }), record({ id: 'polls', name: 'Polls', forceEnabled: false })],
      { notes: [{ id: 'list', title: 'Notes' }], polls: [{ id: 'open', title: 'Polls' }] },
    );
    usePluginStore.getState().setPluginStatus('notes', 'error', 'boom');
    expect(ids(allPages())).toEqual(['polls/open']);
    usePluginStore.getState().disablePlugin('polls');
    expect(ids(allPages())).toEqual([]);
  });

  it('are taken down, and forgotten, for a plugin the server no longer has', async () => {
    const { usePluginStore, allPages } = await freshStore(
      [record({ id: 'notes' }), record({ id: 'gone', name: 'Gone' })],
      { notes: [{ id: 'list', title: 'Notes' }], gone: [{ id: 'x', title: 'X' }] },
    );
    // Its sidebar section, badges and buttons are drawn from the last start too.
    const { useAccountStore } = await import('@/stores/account-store');
    const { sidebarSectionOf, showRememberedSidebarSectionsOf } = await import('@/lib/plugin-sandbox/sidebar-sections');
    const { allKeywordBadges, showRememberedKeywordBadgesOf } = await import('@/lib/plugin-sandbox/keyword-badges');
    const { actionsFor, restoreRememberedActions } = await import('@/lib/plugin-sandbox/actions');
    const { writeAccountRecord } = await import('@/lib/plugin-sandbox/account-records');
    useAccountStore.setState({ activeAccountId: 'acc-1' });
    writeAccountRecord('gone', 'sidebar-rows', JSON.stringify({ hash: HASH, section: { rows: [{ id: 'a', label: 'Ada' }] } }));
    writeAccountRecord('gone', 'keyword-badges', JSON.stringify({ hash: HASH, badges: [{ keyword: '$a', label: 'A' }] }));
    writeAccountRecord('gone', 'actions', JSON.stringify({ hash: HASH, surfaces: { 'reader-actions': [{ id: 'go', label: 'Go' }] } }));
    const gone = [record({ id: 'gone' })];
    showRememberedSidebarSectionsOf(gone);
    showRememberedKeywordBadgesOf(gone);
    restoreRememberedActions('gone', 'Gone', HASH);
    const drawn = () => [sidebarSectionOf('gone') !== undefined, allKeywordBadges().length, actionsFor('reader-actions').length];
    expect(drawn()).toEqual([true, 1, 1]);
    localStorage.setItem('server-managed-plugin-ids', JSON.stringify(['notes', 'gone']));
    // The list a refresh earlier lacked it too: one list alone isn't enough (lib/plugin-gone.ts).
    localStorage.setItem('plugin-gone-seen', JSON.stringify({ gone: Date.now() - 2 * 60_000 }));
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ plugins: [{ ...record({ id: 'notes' }), forceEnabled: true }], themes: [] }),
    });
    await usePluginStore.getState().initializePlugins();
    expect(ids(allPages()).filter((id) => id.startsWith('gone/'))).toEqual([]);
    expect(localStorage.getItem('plugin-pages:gone')).toBeNull();
    expect(drawn()).toEqual([false, 0, 0]);
  });

  it('are taken down once the plugins have started, for one that did not start', async () => {
    const { usePluginStore, allPages } = await freshStore(
      [record({ id: 'notes' })],
      { notes: [{ id: 'list', title: 'Notes' }] },
    );
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ plugins: [{ ...record({ id: 'notes' }), forceEnabled: true }], themes: [] }),
    });
    // The loader is mocked: the plugin never reaches "running".
    await usePluginStore.getState().initializePlugins();
    expect(usePluginStore.getState().initialized).toBe(true);
    expect(ids(allPages())).toEqual([]);
  });

  it('stay for a plugin that is running, until it declares its pages', async () => {
    const { usePluginStore, allPages, setPluginPages, loader } = await freshStore(
      [record({ id: 'notes' })],
      { notes: [{ id: 'list', title: 'Notes' }] },
    );
    mocks.apiFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ plugins: [{ ...record({ id: 'notes' }), forceEnabled: true }], themes: [] }),
    });
    vi.mocked(loader.loadPlugin).mockImplementation(async (p: InstalledPlugin) => {
      usePluginStore.getState().setPluginStatus(p.id, 'running');
    });
    await usePluginStore.getState().initializePlugins();
    expect(ids(allPages())).toEqual(['notes/list']);
    setPluginPages('notes', 'Notes', [{ id: 'list', title: 'Notes' }]);
    expect(ids(allPages())).toEqual(['notes/list']);
  });
});
