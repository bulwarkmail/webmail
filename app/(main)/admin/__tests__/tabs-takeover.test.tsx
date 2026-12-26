import type { ReactNode } from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// With Tabs on, an address of the console opens it as a tab of the Pro shell.
// The console has to stay reachable when the webmail is not.

const adminReplace = vi.hoisted(() => vi.fn());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: adminReplace, push: vi.fn() }), usePathname: () => window.location.pathname }));
const replace = vi.hoisted(() => vi.fn());
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ replace }) }));
const device = vi.hoisted(() => ({ desktop: true }));
vi.mock('@/hooks/use-media-query', async (original) => ({ ...(await original<typeof import('@/hooks/use-media-query')>()), useIsDesktop: () => device.desktop }));
const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (original) => ({ ...(await original<typeof import('@/lib/browser-navigation')>()), apiFetch }));
vi.mock('@/components/admin/admin-shell', () => ({ AdminShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

import { AdminLayoutClient } from '../_layout-client';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useProTabStore } from '@/stores/pro-tab-store';
import { useSettingsStore } from '@/stores/settings-store';

const HOME = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
const json = (body: Record<string, unknown>) => new Response(JSON.stringify(body));
const adminTab = () => useProTabStore.getState().tabs.find((tab) => tab.kind === 'admin');
const visit = (path: string) => {
  window.history.replaceState(null, '', path);
  render(<AdminLayoutClient><p>page</p></AdminLayoutClient>);
};
const signedIn = () => useAuthStore.setState({ isAuthenticated: true, client: {} } as never);

describe('an address of the console with Tabs on', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    device.desktop = true;
    apiFetch.mockImplementation(async () => json({ authenticated: true }));
    useSettingsStore.setState({ proInterface: true });
    useAccountStore.setState({ accounts: [{ id: 'a', cookieSlot: 0 }] } as never);
    useAuthStore.setState({ isAuthenticated: false, isLoading: false, client: null, activeAccountId: 'a', checkAuth: vi.fn(async () => signedIn()) } as never);
    useProTabStore.setState({ tabs: [HOME], activeTabId: HOME.id, activeSplitTabId: null, focusedPaneId: 'main' });
  });

  it('opens that page in the tab, its query too', async () => {
    visit('/admin/marketplace/notes?version=1.2.0');
    await waitFor(() => expect(replace).toHaveBeenCalledWith('/pro'));
    expect(adminTab()?.adminPath).toBe('/admin/marketplace/notes?version=1.2.0');
    expect(useProTabStore.getState().activeTabId).toBe(adminTab()?.id);
    expect(screen.queryByText('page')).toBeNull();
  });

  it('opens no tab for a user without the right', async () => {
    apiFetch.mockImplementation(async () => json({ authenticated: false, stalwartAdmin: false }));
    visit('/admin/branding');
    await waitFor(() => expect(adminReplace).toHaveBeenCalledWith('/'));
    expect(adminTab()).toBeUndefined();
    expect(replace).not.toHaveBeenCalled();
  });

  it.each([
    ['without a webmail account', () => useAccountStore.setState({ accounts: [] })],
    ['when the webmail cannot sign in', () => useAuthStore.setState({ checkAuth: vi.fn(async () => {}) } as never)],
    ['on a phone', () => { device.desktop = false; }],
    ['in the other layouts', () => useSettingsStore.setState({ proInterface: false })],
  ])('stays a page of its own %s', async (_when, arrange) => {
    act(() => { arrange(); });
    visit('/admin/branding');
    expect(await screen.findByText('page')).toBeTruthy();
    expect(replace).not.toHaveBeenCalled();
    expect(adminTab()).toBeUndefined();
  });
});
