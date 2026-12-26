import { act, cleanup, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SidebarAppFramesHost } from '@/components/layout/sidebar-app-frames-host';
import { ProTabBodies } from '@/components/pro/pro-tab-bodies';
import { ProSidebarAppTabBody } from '@/components/pro/pro-sidebar-app-tab-body';
import { onPageNavigation, onRouterNavigation, navigateInApp, resetPageNavigation } from '@/lib/plugin-sandbox/page-navigation';
import { usePolicyStore } from '@/stores/policy-store';
import { storedTabs, useProTabStore } from '@/stores/pro-tab-store';
import type { SidebarApp } from '@/stores/settings-state';
import { useSettingsStore } from '@/stores/settings-store';
import { MAX_LIVE_APP_FRAMES, useSidebarAppFramesStore } from '@/stores/sidebar-app-frames-store';

const app = (id: string): SidebarApp => ({ id, url: `https://${id}.example.com/`, name: id.toUpperCase(), icon: 'Globe', openMode: 'inline', showOnMobile: false });
const place = (name: string) => screen.queryByTitle(name)?.closest('[data-app-frame]') ?? null;
const store = () => useProTabStore.getState();

function Shell() {
  const s = useProTabStore();
  return (
    <>
      <ProTabBodies
        tabs={s.tabs} activeTabId={s.activeTabId} activeSplitTabId={s.activeSplitTabId} focusedPaneId={s.focusedPaneId}
        splitSide={s.splitSide} splitRatio={s.splitRatio} loadedTabIds={s.loadedTabIds} onPaneFocus={s.setFocusedPane}
        renderBody={(tab) => (tab.appData ? <ProSidebarAppTabBody tabId={tab.id} appId={tab.appData.appId} /> : null)}
      />
      <SidebarAppFramesHost />
    </>
  );
}

beforeEach(() => {
  useSidebarAppFramesStore.setState({ frames: [], shown: [], held: [], badges: {} });
  useSettingsStore.setState({ sidebarApps: ['a', 'b', 'c', 'd', 'e'].map(app), keepAppsLoaded: false });
  usePolicyStore.setState({ loaded: true });
  useProTabStore.setState({
    tabs: [{ id: 'mail', kind: 'mail', labelKey: 'mail', closeable: false, paneId: 'main' }], activeTabId: 'mail', activeSplitTabId: null,
    focusedPaneId: 'main', splitSide: 'right', loadedTabIds: ['mail'], tabHistory: ['mail'], closedTabs: [],
  });
});
afterEach(cleanup);

describe('an app from the rail in a tab', () => {
  it('keeps its frame behind other tabs, and two are on screen side by side', () => {
    render(<Shell />);
    let a = '';
    act(() => { a = store().openSidebarAppTab('a', 'A'); });
    const frame = screen.getByTitle('A');
    act(() => { store().openSidebarAppTab('b', 'B'); });
    expect(screen.getByTitle('A')).toBe(frame);
    expect(place('A')).toHaveClass('hidden');
    expect(place('B')).not.toHaveClass('hidden');
    act(() => store().moveTabToPane(a, 'split'));
    expect(screen.getByTitle('A')).toBe(frame);
    expect(place('A')).not.toHaveClass('hidden');
    expect(place('B')).not.toHaveClass('hidden');
  });

  it('opens once, and goes with its tab', () => {
    render(<Shell />);
    let id = '';
    act(() => { id = store().openSidebarAppTab('a', 'A'); });
    act(() => store().setActiveTab('mail'));
    act(() => { expect(store().openSidebarAppTab('a', 'A')).toBe(id); });
    expect(store().activeTabId).toBe(id);
    act(() => store().closeTab(id));
    expect(screen.queryByTitle('A')).toBeNull();
    act(() => { store().reopenClosedTab(); });
    expect(screen.getByTitle('A')).toBeTruthy();
  });

  it('is not ended by opening more apps than are kept without a tab', () => {
    render(<Shell />);
    const ids = ['a', 'b', 'c', 'd', 'e'];
    expect(ids.length).toBeGreaterThan(MAX_LIVE_APP_FRAMES);
    for (const id of ids) act(() => { store().openSidebarAppTab(id, id.toUpperCase()); });
    for (const id of ids) expect(screen.getByTitle(id.toUpperCase())).toBeTruthy();
  });

  it('stays when the shell gives way to the standard page', () => {
    const { unmount } = render(<Shell />);
    act(() => { store().openSidebarAppTab('a', 'A'); });
    unmount();
    expect(useSidebarAppFramesStore.getState().frames.map((frame) => frame.id)).toEqual(['a']);
  });

  it('closes its tab when the app leaves the rail', () => {
    render(<Shell />);
    act(() => { store().openSidebarAppTab('a', 'A'); });
    act(() => useSettingsStore.setState({ sidebarApps: [] }));
    expect(store().tabs.map((tab) => tab.id)).toEqual(['mail']);
  });
});

describe('a plugin page in a tab', () => {
  it('has one tab per page, which goes to the path a link names, and stores no path', () => {
    const id = store().openPluginPageTab({ pluginId: 'crm', pageId: 'clients' }, 'Clients');
    store().setActiveTab('mail');
    expect(store().openPluginPageTab({ pluginId: 'crm', pageId: 'clients', path: 'acme/7' }, 'Clients')).toBe(id);
    expect(store().tabs.at(-1)).toMatchObject({ pageData: { path: 'acme/7' } });
    expect(storedTabs(store().tabs).at(-1)).toMatchObject({ kind: 'plugin-page', title: '…', pageData: { pluginId: 'crm', pageId: 'clients' } });
    expect(JSON.stringify(storedTabs(store().tabs))).not.toContain('acme');
  });

  it('is opened by the shell while that is up, and by the router again after', () => {
    resetPageNavigation();
    const router = vi.fn();
    const shell = vi.fn();
    const leave = onPageNavigation(shell);
    // The router's part of the page loads later than the shell.
    onRouterNavigation(router);
    expect(navigateInApp('/apps/crm/clients')).toBe(true);
    leave();
    navigateInApp('/apps/crm/deals');
    expect(shell.mock.calls).toEqual([['/apps/crm/clients']]);
    expect(router.mock.calls).toEqual([['/apps/crm/deals']]);
    resetPageNavigation();
  });
});
