// On a page load the plugins start after the mail page has drawn its list:
// their start (the plugin list from the server, the bundles, the checks, the
// frames) used to begin with the page and slowed the list by 0.2-0.5 s on a
// desktop with all official plugins (bench, perf-after.md).
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('@/lib/plugin-storage', () => ({
  pluginStorage: {
    saveCode: vi.fn().mockResolvedValue(undefined),
    getCode: vi.fn().mockResolvedValue(null),
    codeIds: vi.fn().mockResolvedValue([]),
    deleteCode: vi.fn().mockResolvedValue(undefined),
    savePreview: vi.fn().mockResolvedValue(undefined),
    getPreview: vi.fn().mockResolvedValue(null),
    deletePreview: vi.fn().mockResolvedValue(undefined),
  },
  fileStorage: { clearFiles: vi.fn().mockResolvedValue(undefined) },
}));
const mocks = vi.hoisted(() => ({ apiFetch: vi.fn() }));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: (...args: unknown[]) => mocks.apiFetch(...args),
}));
vi.mock('@/lib/plugin-sandbox/bundle-fetch', () => ({
  downloadManagedBundle: vi.fn(),
  checkManagedShape: async () => ({ kind: 'unsigned' }),
}));

import { usePluginStore } from '@/stores/plugin-store';
import { expectMailContent, noteMailContentPainted, resetStartGate, whenPluginsMayStart } from '@/lib/plugin-sandbox/start-gate';

const askedForPlugins = () => mocks.apiFetch.mock.calls.some(([url]) => String(url).startsWith('/api/plugins'));
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

beforeEach(() => {
  resetStartGate();
  localStorage.clear();
  mocks.apiFetch.mockReset().mockImplementation(async () => new Response(JSON.stringify({ plugins: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } }));
  usePluginStore.setState({ plugins: [], initialized: false });
});

describe('the plugins on a page load', () => {
  it('wait for the mail page to draw its list before asking the server for anything', async () => {
    expectMailContent();
    const started = usePluginStore.getState().initializePlugins();
    await settle();
    expect(askedForPlugins()).toBe(false);

    noteMailContentPainted();
    await started;
    expect(askedForPlugins()).toBe(true);
  });

  it('start at once on a page without a mail list', async () => {
    await usePluginStore.getState().initializePlugins();
    expect(askedForPlugins()).toBe(true);
  });

  it('wait no longer once the list was drawn before they were asked for', async () => {
    expectMailContent();
    noteMailContentPainted();
    await settle();
    let open = false;
    void whenPluginsMayStart().then(() => { open = true; });
    await settle();
    // The list drew before anyone waited: nothing to wait for (the gate stays open).
    expect(open).toBe(true);
  });
});

// The provider that starts the plugins after a sign-in or a reload can run
// before the mail page's segment has mounted; it tells the gate by the route.
describe('the mail page by its route', () => {
  it('is the root and /mail, also under a locale', async () => {
    const { isMailPath } = await import('@/lib/plugin-sandbox/start-gate');
    for (const path of ['/', '/de', '/en/', '/mail/inbox', '/de/mail/inbox/abc', '/zh-TW/mail']) expect(isMailPath(path), path).toBe(true);
    for (const path of ['/calendar', '/de/calendar', '/settings/plugins', '/login', '/de/login', '/apps/paperless', '/pro', '/de/pro']) expect(isMailPath(path), path).toBe(false);
  });
});
