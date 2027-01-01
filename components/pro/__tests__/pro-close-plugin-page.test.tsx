import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import { onPageClose, resetPageNavigation } from '@/lib/plugin-sandbox/page-navigation';
import { resetPages } from '@/lib/plugin-sandbox/pages';
import { registerProTabCloseInterceptor, useProTabStore } from '@/stores/pro-tab-store';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

function makePlugin(id: string, permissions: InstalledPlugin['permissions'] = ['ui:app-page']): InstalledPlugin {
  return {
    id,
    name: id,
    version: '1.0.0',
    author: 'test',
    description: '',
    type: 'ui-extension',
    permissions,
    grantedPermissions: permissions,
    entrypoint: 'index.js',
    enabled: true,
    status: 'running',
    settings: {},
  };
}

const store = () => useProTabStore.getState();

function resetTabs() {
  useProTabStore.setState({
    tabs: [{ id: 'home-mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }],
    activeTabId: 'home-mail',
    activeSplitTabId: null,
    focusedPaneId: 'main',
    splitSide: 'right',
    loadedTabIds: ['home-mail'],
    tabHistory: ['home-mail'],
    closedTabs: [],
  });
}

describe('api.ui.closePage with Pro tabs (#2641)', () => {
  const erp = makePlugin('erp');
  const other = makePlugin('other');
  let unmountTabs: (() => void) | null = null;

  beforeEach(async () => {
    resetTabs();
    resetPages();
    resetPageNavigation();
    unmountTabs = onPageClose((pluginId, pageId) => {
      useProTabStore.getState().closePluginPageTab(pluginId, pageId);
    });
    await dispatchApiCall(erp, 'ui.setPages', [[{ id: 'loader', title: 'ERP Loader' }, { id: 'settings', title: 'ERP' }]]);
    await dispatchApiCall(other, 'ui.setPages', [[{ id: 'loader', title: 'Other Loader' }]]);
  });

  afterEach(() => {
    unmountTabs?.();
    unmountTabs = null;
    resetPageNavigation();
    resetPages();
  });

  it('closes a background loader tab while keeping the newly opened compose tab active (ERP workflow)', async () => {
    const loaderTabId = store().openPluginPageTab({ pluginId: 'erp', pageId: 'loader', path: 'order/42' }, 'ERP Loader');
    const composeTabId = store().openComposeTabHere({ sessionId: 1, mode: 'compose', title: 'New message' });
    expect(store().activeTabId).toBe(composeTabId);

    const result = await dispatchApiCall(erp, 'ui.closePage', ['loader']);
    expect(result).toBeUndefined();
    expect(store().tabs.map((t) => t.id)).toEqual(['home-mail', composeTabId]);
    expect(store().activeTabId).toBe(composeTabId);
    expect(store().tabHistory).not.toContain(loaderTabId);
    // Programmatic close does not pollute Recently Closed tabs.
    expect(store().closedTabs).toEqual([]);
  });

  it('activates the MRU remaining tab when closing the active plugin page tab, matching manual close', async () => {
    const calId = store().openTab('calendar');
    store().openPluginPageTab({ pluginId: 'erp', pageId: 'loader' }, 'ERP Loader');
    expect(store().activeTabId).not.toBe(calId);

    await dispatchApiCall(erp, 'ui.closePage', ['loader']);
    expect(store().activeTabId).toBe(calId);
    expect(store().tabs.map((t) => t.id)).toEqual(['home-mail', calId]);
  });

  it('collapses the split pane cleanly when closing the last tab in the split pane', async () => {
    const loaderId = store().openPluginPageTab({ pluginId: 'erp', pageId: 'loader' }, 'ERP Loader');
    store().moveTabToPane(loaderId, 'split');
    expect(store().activeSplitTabId).toBe(loaderId);
    expect(store().focusedPaneId).toBe('split');

    await dispatchApiCall(erp, 'ui.closePage', ['loader']);
    expect(store().activeSplitTabId).toBeNull();
    expect(store().focusedPaneId).toBe('main');
    expect(store().activeTabId).toBe('home-mail');
  });

  it('does nothing and resolves undefined when the page is not open or Tabs layout is inactive', async () => {
    await expect(dispatchApiCall(erp, 'ui.closePage', ['loader'])).resolves.toBeUndefined();
    expect(store().tabs.map((t) => t.id)).toEqual(['home-mail']);

    // Open the tab, then unmount the Tabs shell (simulating non-Tabs layout).
    const loaderId = store().openPluginPageTab({ pluginId: 'erp', pageId: 'loader' }, 'ERP Loader');
    unmountTabs?.();
    unmountTabs = null;

    await expect(dispatchApiCall(erp, 'ui.closePage', ['loader'])).resolves.toBeUndefined();
    expect(store().tabs.map((t) => t.id)).toEqual(['home-mail', loaderId]);
  });

  it('never closes a tab with a registered unsaved-changes close interceptor', async () => {
    const loaderId = store().openPluginPageTab({ pluginId: 'erp', pageId: 'loader' }, 'ERP Loader');
    const guard = vi.fn();
    const unregister = registerProTabCloseInterceptor(loaderId, guard);
    try {
      await expect(dispatchApiCall(erp, 'ui.closePage', ['loader'])).resolves.toBeUndefined();
      expect(store().tabs.some((t) => t.id === loaderId)).toBe(true);
      expect(guard).not.toHaveBeenCalled();
    } finally {
      unregister();
    }
  });

  it('never closes another plugin\'s page tab with the same pageId, nor mail or compose tabs', async () => {
    const otherTabId = store().openPluginPageTab({ pluginId: 'other', pageId: 'loader' }, 'Other Loader');
    const composeTabId = store().openComposeTabHere({ sessionId: 2, mode: 'compose', title: 'Draft' });

    await expect(dispatchApiCall(erp, 'ui.closePage', ['loader'])).resolves.toBeUndefined();
    expect(store().tabs.map((t) => t.id)).toEqual(['home-mail', otherTabId, composeTabId]);
  });
});
