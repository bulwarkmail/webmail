import type { ReactNode } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Embedded in another site's page the console is no tab: its entries open /admin
// in a window of its own, and nothing signs in to it by itself.

const frame = vi.hoisted(() => ({ embedded: true }));
vi.mock('@/lib/iframe-bridge', async (original) => ({ ...(await original<typeof import('@/lib/iframe-bridge')>()), isEmbedded: () => frame.embedded }));
vi.mock('next-intl', async () => (await import('@/lib/__tests__/helpers/next-intl')).english());
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }), usePathname: () => window.location.pathname }));
vi.mock('@/i18n/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }) }));
const nav = vi.hoisted(() => ({ apiFetch: vi.fn(), replaceWindowLocation: vi.fn() }));
vi.mock('@/lib/browser-navigation', async (original) => ({ ...(await original<typeof import('@/lib/browser-navigation')>()), ...nav }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Bulwark' }) }));
vi.mock('@/components/admin/admin-shell', () => ({ AdminShell: ({ children }: { children: ReactNode }) => <main>{children}</main> }));

import { AdminLayoutClient } from '@/app/(main)/admin/_layout-client';
import { ConnectorClient } from '@/components/connector/connector-client';
import { onAdminLinkClick, openAdminConsole } from '@/lib/admin/open-console';
import { resetStalwartSignInsForTests, signInAsStalwartAdmin } from '@/lib/admin/stalwart-sign-in';
import { noteProShell } from '@/lib/pro-shell';
import { useProTabStore } from '@/stores/pro-tab-store';

const HOME = { id: 'home-mail', kind: 'mail' as const, labelKey: 'mail', closeable: false, paneId: 'main' as const };
const ADMIN = { id: 'console', kind: 'admin' as const, labelKey: 'admin', closeable: true, paneId: 'main' as const };
const kinds = () => useProTabStore.getState().tabs.map((tab) => tab.kind);
const open = vi.fn();
let shellGone = () => {};

describe('the admin console while the webmail is embedded', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    frame.embedded = true;
    vi.stubGlobal('open', open);
    nav.apiFetch.mockImplementation(async () => new Response(JSON.stringify({ ok: true, authenticated: true })));
    resetStalwartSignInsForTests();
    window.history.replaceState(null, '', '/pro');
    shellGone = noteProShell();
    useProTabStore.setState({ tabs: [HOME], activeTabId: HOME.id, activeSplitTabId: null, focusedPaneId: 'main' });
  });
  afterEach(() => {
    shellGone();
    vi.unstubAllGlobals();
  });

  it('opens in a window of its own from the menu and from links', () => {
    openAdminConsole('/admin/branding');
    render(<a href="/admin" onClick={onAdminLinkClick()}>Admin</a>);
    expect(fireEvent.click(screen.getByText('Admin'))).toBe(false);
    expect(open.mock.calls.map(([url]) => url)).toEqual(['/admin/branding', '/admin']);
    expect(kinds()).toEqual(['mail']);
  });

  it('is a tab when the webmail has the window to itself', () => {
    frame.embedded = false;
    openAdminConsole();
    expect(open).not.toHaveBeenCalled();
    expect(kinds()).toEqual(['mail', 'admin']);
  });

  it('becomes no tab by any other way, a stored list included', async () => {
    useProTabStore.getState().openTab('admin');
    expect(kinds()).toEqual(['mail']);
    const stored = JSON.stringify({ state: { tabs: [HOME, ADMIN], activeTabId: ADMIN.id }, version: 5 });
    sessionStorage.setItem('pro-tabs', stored);
    await useProTabStore.persist.rehydrate();
    expect(kinds()).toEqual(['mail']);
    frame.embedded = false;
    sessionStorage.setItem('pro-tabs', stored);
    await useProTabStore.persist.rehydrate();
    expect(kinds()).toEqual(['mail', 'admin']);
  });

  it('opens no admin session', async () => {
    expect((await signInAsStalwartAdmin(0)).ok).toBe(false);
    expect(nav.apiFetch).not.toHaveBeenCalled();
  });

  it.each([['its page', undefined], ['its tab', () => {}]])('shows a link instead of %s', async (_where, onClose) => {
    window.history.replaceState(null, '', '/admin/branding');
    render(<AdminLayoutClient onClose={onClose}><p>page</p></AdminLayoutClient>);
    const link = await screen.findByRole('link', { name: 'Open in new window' });
    expect(link).toHaveAttribute('href', '/admin/branding');
    expect(link).toHaveAttribute('target', '_blank');
    expect(screen.queryByText('page')).toBeNull();
    expect(nav.apiFetch).not.toHaveBeenCalled();
  });

  it('shows a link for a connector address of the console', () => {
    render(<ConnectorClient target="admin" />);
    expect(screen.getByRole('link', { name: 'Open Bulwark' })).toHaveAttribute('target', '_blank');
    expect(nav.replaceWindowLocation).not.toHaveBeenCalled();
  });
});
