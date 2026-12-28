import { cleanup, render } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The Pro shell takes over the standard routes and hands their deep link to
// the tab it opens. A folder of a drive shared with the user is linked by id
// in the query (`/files?shared=<owner>:<id>`), so the query has to travel
// with the link: /pro has none left when the Files tab reads it.

const nav = vi.hoisted(() => ({ pathname: '/files', replace: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace }),
}));
const route = vi.hoisted(() => ({ segment: null as string | null }));
vi.mock('next/navigation', () => ({ useSelectedLayoutSegment: () => route.segment }));
const device = vi.hoisted(() => ({ desktop: true }));
vi.mock('@/hooks/use-media-query', () => ({ useIsDesktop: () => device.desktop }));

vi.mock('@/stores/settings-store', () => ({
  useSettingsStore: (selector: (s: { proInterface: boolean }) => unknown) => selector({ proInterface: true }),
}));
const { openTab, openPluginPageTab, setActiveTab, takeTabLeft } = vi.hoisted(() => ({ openTab: vi.fn(), openPluginPageTab: vi.fn(), setActiveTab: vi.fn(), takeTabLeft: vi.fn((): string | null => null) }));
vi.mock('@/stores/pro-tab-store', () => ({ TITLE_UNTIL_LOADED: '…', takeTabLeft, useProTabStore: { getState: () => ({ openTab, openPluginPageTab, setActiveTab }) } }));
const { setPendingDeepLink } = vi.hoisted(() => ({ setPendingDeepLink: vi.fn() }));
vi.mock('@/lib/deep-link-handoff', () => ({ setPendingDeepLink }));

const { ProInterfaceRedirect } = await import('../pro-interface-redirect');

describe('ProInterfaceRedirect', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    device.desktop = true;
  });

  function visit(path: string, search: string) {
    nav.pathname = path;
    window.history.replaceState(null, '', `${path}${search}`);
    render(<ProInterfaceRedirect />);
  }

  it('hands a shared folder\'s link, which is only a query, to the Files tab', () => {
    visit('/files', '?shared=owner1%3Ad1');

    expect(openTab).toHaveBeenCalledWith('files');
    expect(setPendingDeepLink).toHaveBeenCalledWith('files', [], '?shared=owner1%3Ad1');
    expect(nav.replace).toHaveBeenCalledWith('/pro');
  });

  it('opens the address of a plugin\'s page in a tab of its own', () => {
    visit('/apps/crm/clients/acme%20ltd/7', '');
    expect(openPluginPageTab).toHaveBeenCalledWith({ pluginId: 'crm', pageId: 'clients', path: 'acme ltd/7' }, '…');
    expect(openTab).not.toHaveBeenCalled();
    expect(nav.replace).toHaveBeenCalledWith('/pro');
  });

  it('is back on the tab that was in front before the window was too narrow for tabs', () => {
    takeTabLeft.mockReturnValueOnce('document');
    visit('/mail/folder/inbox', '');
    expect(setActiveTab).toHaveBeenCalledWith('document');
    expect(openTab).not.toHaveBeenCalled();
    expect(nav.replace).toHaveBeenCalledWith('/pro');
  });

  it('hands a path without a query as before, and parks nothing for a bare surface', () => {
    visit('/mail/message/m1', '');
    expect(setPendingDeepLink).toHaveBeenLastCalledWith('mail', ['message', 'm1'], undefined);

    setPendingDeepLink.mockClear();
    visit('/files', '');
    expect(setPendingDeepLink).not.toHaveBeenCalled();
    expect(openTab).toHaveBeenLastCalledWith('files');
  });

  it('stays on the page of Settings the address names, not the one Settings was opened on', () => {
    nav.pathname = '/settings/notifications';
    window.history.replaceState(null, '', '/en/settings/appearance');
    render(<ProInterfaceRedirect />);
    expect(openTab).toHaveBeenCalledWith('settings');
    expect(setPendingDeepLink).toHaveBeenCalledWith('settings', ['appearance'], undefined);
  });

  it('covers the standard page with the Pro skeleton until /pro renders', () => {
    visit('/calendar/week/2026-11-04', '');
    const cover = document.querySelector('[data-pro-takeover]');
    expect(cover?.querySelector('[data-boot-skeleton="pro"]')).not.toBeNull();
    expect(cover?.className).toContain('fixed');
  });

  it('covers nothing when the path changed but the shell is still up (browser Back)', () => {
    route.segment = 'pro';
    nav.pathname = '/calendar/month/2026-11-03';
    const { container } = render(<ProInterfaceRedirect />);
    expect(container.querySelector('[data-pro-takeover]')).toBeNull();
    route.segment = null;
  });

  it('draws nothing on /pro itself, below desktop width, or on other pages', () => {
    visit('/pro', '');
    expect(document.querySelector('[data-pro-takeover]')).toBeNull();
    cleanup();
    visit('/login', '');
    expect(document.querySelector('[data-pro-takeover]')).toBeNull();
    cleanup();
    device.desktop = false;
    visit('/mail', '');
    expect(document.querySelector('[data-pro-takeover]')).toBeNull();
    expect(nav.replace).not.toHaveBeenCalled();
  });
});
