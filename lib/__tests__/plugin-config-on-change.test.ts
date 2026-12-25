/**
 * api.config.onChange: a plugin hears about the administrator's change of its
 * settings when the app next refreshes the policy, without polling and
 * without a connection of its own; and at once for its own admin.setConfig.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { cleanup, render, waitFor } from '@testing-library/react';
import { usePolicyStore } from '@/stores/policy-store';
import { markTestHostMessage } from './helpers/host-message';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

const plugin = { id: 'guard', name: 'Guard', version: '1.0.0', permissions: ['admin:config'], grantedPermissions: ['admin:config'], managed: true, settings: {}, settingsSchema: {} } as never;

// The bridge is a large module: its first import is slow under a loaded test run.
describe('host side', { timeout: 30_000 }, () => {
  let sent: unknown[];
  let destroy: () => void;
  let revision: string;
  let config: Record<string, unknown>;
  const fetchSpy = vi.fn();

  beforeEach(async () => {
    const { resetConfigWatch } = await import('@/lib/plugin-sandbox/config-events');
    resetConfigWatch();
    revision = 'r1';
    config = { threshold: 5 };
    fetchSpy.mockReset().mockImplementation(async (url: string, init?: RequestInit) => {
      if (String(url).includes('/api/plugins/revisions')) return Response.json({ plugins: { guard: { config: revision } } });
      if (String(url).includes('/config?public=1')) return Response.json(config);
      if (init?.method === 'PUT') return new Response('{}', { status: 200 });
      return new Response('{}', { status: 404 });
    });
    vi.stubGlobal('fetch', fetchSpy);
    const { createBackgroundInstance } = await import('@/lib/plugin-sandbox/host-bridge');
    const instance = createBackgroundInstance({ plugin, tier: 'privileged', code: '', locale: 'en' });
    sent = [];
    (instance as unknown as { pendingInit: unknown }).pendingInit = null;
    (instance as unknown as { send: (m: unknown) => void }).send = (m) => sent.push(m);
    destroy = () => instance.destroy();
  }, 30_000);

  afterEach(() => {
    destroy();
    vi.unstubAllGlobals();
    document.body.innerHTML = '';
  });

  const configChanges = () => sent.filter((m) => (m as { type: string }).type === 'config-change');
  const policyRefreshLands = () => {
    usePolicyStore.setState({ fetching: true });
    usePolicyStore.setState({ fetching: false });
  };
  const revisionCalls = () => fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/api/plugins/revisions')).length;

  it('pushes the new settings when a policy refresh finds a new revision', async () => {
    const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
    const { checkConfigRevisions } = await import('@/lib/plugin-sandbox/config-events');
    await dispatchApiCall(plugin, 'plugin.watchConfig', []);
    await checkConfigRevisions();
    expect(configChanges()).toEqual([]);

    // Nothing changed: nothing goes out.
    policyRefreshLands();
    await checkConfigRevisions();
    expect(configChanges()).toEqual([]);

    revision = 'r2';
    config = { threshold: 10 };
    policyRefreshLands();
    await waitFor(() => expect(configChanges()).toEqual([{ type: 'config-change', config: { threshold: 10 } }]));
  });

  it('keeps the settings when the server fails, and brings the new ones at the next check', async () => {
    const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
    const { checkConfigRevisions } = await import('@/lib/plugin-sandbox/config-events');
    await dispatchApiCall(plugin, 'plugin.watchConfig', []);
    await checkConfigRevisions();

    revision = 'r2';
    config = { threshold: 10 };
    const answer = fetchSpy.getMockImplementation()!;
    fetchSpy.mockImplementation(async (url: string, init?: RequestInit) => (
      String(url).includes('/config?public=1') ? new Response('{}', { status: 502 }) : answer(url, init)));
    await checkConfigRevisions();
    expect(configChanges()).toEqual([]);

    fetchSpy.mockImplementation(answer);
    await checkConfigRevisions();
    expect(configChanges()).toEqual([{ type: 'config-change', config: { threshold: 10 } }]);
  });

  it('asks the server nothing while no plugin listens', async () => {
    policyRefreshLands();
    const { checkConfigRevisions } = await import('@/lib/plugin-sandbox/config-events');
    await checkConfigRevisions();
    expect(revisionCalls()).toBe(0);
  });

  it('pushes at once after the plugin changed a setting itself', async () => {
    const { dispatchApiCall } = await import('@/lib/plugin-sandbox/host-api');
    await dispatchApiCall(plugin, 'plugin.watchConfig', []);
    config = { threshold: 7 };
    await dispatchApiCall(plugin, 'admin.setConfig', ['threshold', 7]);
    await waitFor(() => expect(configChanges()).toEqual([{ type: 'config-change', config: { threshold: 7 } }]));
  });
});

// ─── Runtime ─────────────────────────────────────────────────

const HOST_ORIGIN = window.location.origin;

function post(source: unknown, data: unknown): void {
  const ev = new MessageEvent('message', { data, origin: HOST_ORIGIN });
  Object.defineProperty(ev, 'source', { value: source });
  window.dispatchEvent(markTestHostMessage(ev));
}

describe('api.config.onChange in the runtime', () => {
  let hostWindow: { postMessage: ReturnType<typeof vi.fn> };
  const realParent = Object.getOwnPropertyDescriptor(window, 'parent');
  const g = globalThis as { __api?: { config: { onChange: (fn: (c: unknown) => void) => () => void }; admin: { onConfigChange: (fn: (c: unknown) => void) => () => void } } };

  beforeEach(() => {
    vi.resetModules();
    hostWindow = { postMessage: vi.fn() };
    Object.defineProperty(window, 'parent', { configurable: true, get: () => hostWindow as unknown as Window });
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    delete g.__api;
    if (realParent) Object.defineProperty(window, 'parent', realParent);
  });

  it('tells the host once that it listens and calls listeners with the new settings', async () => {
    const { SandboxRuntime } = await import('@/lib/plugin-sandbox/runtime');
    render(React.createElement(SandboxRuntime));
    post(hostWindow, {
      type: 'init',
      payload: {
        mode: 'background', pluginId: 'guard', tier: 'privileged', locale: 'en',
        manifest: { id: 'guard', version: '1.0.0', permissions: [], settings: {} },
        code: 'module.exports = { activate: function (api) { globalThis.__api = api; } };',
      },
    });
    await waitFor(() => expect(g.__api).toBeDefined());
    const seen: unknown[] = [];
    const stop = g.__api!.config.onChange((c) => seen.push(c));
    g.__api!.admin.onConfigChange((c) => seen.push(['admin', c]));
    const watchCalls = hostWindow.postMessage.mock.calls.filter((c) => (c[0] as { method?: string }).method === 'plugin.watchConfig');
    expect(watchCalls).toHaveLength(1);

    post(hostWindow, { type: 'config-change', config: { threshold: 3 } });
    stop();
    post(hostWindow, { type: 'config-change', config: { threshold: 4 } });
    expect(seen).toEqual([{ threshold: 3 }, ['admin', { threshold: 3 }], ['admin', { threshold: 4 }]]);
  }, 30_000);
});
