import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { bareClient } from './helpers/bare-client';

// On the phone the tab list is a screen of its own. A link to
// /settings/<tab> (the mail drawer's folder gear, quick-rule "edit in
// settings", the OAuth redirect) must open that page, with the list one Back
// below it.

const media = vi.hoisted(() => ({ desktop: false }));

vi.mock('next-intl', () => ({
  useTranslations: (ns?: string) => (key: string) => (ns ? `${ns}.${key}` : key),
  useMessages: () => ({}),
  useLocale: () => 'en',
  useFormatter: () => ({ dateTime: String, relativeTime: String, number: String }),
}));
vi.mock('@/hooks/use-media-query', async (importOriginal) => ({
  atLeast: (await importOriginal<typeof import('@/hooks/use-media-query')>()).atLeast,
  PHONE_BELOW: (await importOriginal<typeof import('@/hooks/use-media-query')>()).PHONE_BELOW,
  useIsDesktop: () => media.desktop,
  useIsMobile: () => true,
  useMediaQuery: () => false,
  useDeviceDetection: () => ({ isMobile: true, isCompact: false, isDesktop: false }),
}));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail', stalwartFeaturesEnabled: false }) }));
vi.mock('@/components/layout/navigation-rail', () => ({ NavigationRail: () => null }));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/plugins/app-top-banner-slot', () => ({ AppTopBannerSlot: () => null }));
vi.mock('@/components/settings/appearance-settings', () => ({ AppearanceSettings: () => <div>appearance pane</div> }));
vi.mock('@/components/settings/accessibility-settings', () => ({ AccessibilitySettings: () => <div>accessibility pane</div> }));
vi.mock('@/components/settings/organize-settings', () => ({ OrganizeSettings: () => <div>organize pane</div> }));

const { SettingsApp } = await import('../settings-app');
const { useAuthStore } = await import('@/stores/auth-store');
const { usePluginStore } = await import('@/stores/plugin-store');
const { useThemeStore } = await import('@/stores/theme-store');

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('Unexpected network request')));
  try { localStorage.setItem('settings-active-tab', 'appearance'); } catch { /* ignore */ }
  useAuthStore.setState({ isAuthenticated: true, isLoading: false, client: bareClient });
  usePluginStore.setState({ initializePlugins: vi.fn().mockResolvedValue(undefined) });
  useThemeStore.setState({ syncServerThemes: vi.fn().mockResolvedValue(undefined) } as never);
});
afterEach(() => {
  media.desktop = false;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('Settings deep links on the phone', () => {
  it('opens the page a /settings/<tab> link names, with the list below it in history', () => {
    window.history.replaceState(null, '', '/settings/organize/folders');
    const push = vi.spyOn(window.history, 'pushState');

    render(<SettingsApp linkSegments={['organize', 'folders']} />);

    expect(screen.getByText('organize pane')).toBeTruthy();
    expect(screen.queryByTestId('settings-tab-appearance')).toBeNull();
    // The entry below is the list; the page sits on top under its own URL.
    expect(push).toHaveBeenCalledTimes(1);
    expect(window.location.pathname).toBe('/settings/organize');

    act(() => {
      window.history.replaceState(null, '', '/settings');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('settings-tab-appearance')).toBeTruthy();
  });

  it('opens an incoming link over the previous address and keeps its page on reload', () => {
    window.history.replaceState(null, '', '/settings/appearance');
    const first = render(<SettingsApp linkSegments={['organize', 'folders']} />);
    expect(screen.getByText('organize pane')).toBeTruthy();
    expect(window.location.pathname).toBe('/settings/organize');
    first.unmount();

    const push = vi.spyOn(window.history, 'pushState');
    render(<SettingsApp linkSegments={['organize']} />);
    expect(screen.getByText('organize pane')).toBeTruthy();
    expect(push).not.toHaveBeenCalled();
  });

  it('keeps a page opened from the phone list when the app remounts', () => {
    window.history.replaceState(null, '', '/settings');
    const first = render(<SettingsApp linkSegments={[]} />);
    fireEvent.click(screen.getByTestId('settings-tab-organize'));
    first.unmount();

    render(<SettingsApp linkSegments={[]} />);
    expect(screen.getByText('organize pane')).toBeTruthy();
    expect(window.location.pathname).toBe('/settings/organize');
  });

  // Turning the app lock on takes the app away and brings it back, on a route that still names the first page.
  it('stays on the open page when the app comes back on the route it was opened with', () => {
    window.history.replaceState(null, '', '/settings/organize/folders');
    const first = render(<SettingsApp linkSegments={['organize', 'folders']} />);
    act(() => {
      window.dispatchEvent(new CustomEvent('settings-tab-change', { detail: 'accessibility' }));
    });
    expect(window.location.pathname).toBe('/settings/accessibility');
    first.unmount();

    render(<SettingsApp linkSegments={['organize', 'folders']} />);
    expect(screen.getByText('accessibility pane')).toBeTruthy();
    expect(screen.queryByText('organize pane')).toBeNull();
  });

  it('opens the page a settings-tab-change event names', () => {
    window.history.replaceState(null, '', '/settings');
    render(<SettingsApp linkSegments={[]} />);
    expect(screen.getByTestId('settings-tab-organize')).toBeTruthy();

    act(() => {
      window.dispatchEvent(new CustomEvent('settings-tab-change', { detail: 'organize' }));
    });

    expect(screen.getByText('organize pane')).toBeTruthy();
  });

  it('still opens on the list without a link', () => {
    window.history.replaceState(null, '', '/settings');
    render(<SettingsApp linkSegments={[]} />);
    expect(screen.getByTestId('settings-tab-appearance')).toBeTruthy();
    expect(screen.queryByText('appearance pane')).toBeNull();
  });

  it('keeps the open page when a desktop window narrows to the phone layout', () => {
    window.history.replaceState(null, '', '/settings');
    media.desktop = true;
    const { rerender } = render(<SettingsApp linkSegments={[]} />);
    const pane = screen.getByText('appearance pane');

    media.desktop = false;
    rerender(<SettingsApp linkSegments={[]} />);

    expect(screen.getByText('appearance pane')).toBe(pane);
    expect(pane.isConnected).toBe(true);

    media.desktop = true;
    rerender(<SettingsApp linkSegments={[]} />);

    expect(screen.getByText('appearance pane')).toBe(pane);
    expect(pane.isConnected).toBe(true);
  });

  it('keeps the selected page and its permalink when the app remounts after narrowing', () => {
    window.history.replaceState({ router: 'settings' }, '', '/settings/appearance');
    media.desktop = true;
    const first = render(<SettingsApp linkSegments={['appearance']} />);
    fireEvent.click(screen.getByTestId('settings-tab-organize'));
    expect(window.location.pathname).toBe('/settings/organize');

    media.desktop = false;
    first.rerender(<SettingsApp linkSegments={['appearance']} />);
    expect(window.location.pathname).toBe('/settings/organize');
    expect(window.history.state.router).toBe('settings');
    first.unmount();

    render(<SettingsApp linkSegments={['appearance']} />);
    expect(screen.getByText('organize pane')).toBeTruthy();
  });

  it('adds one history entry however often the window crosses the phone breakpoint', () => {
    window.history.replaceState(null, '', '/settings');
    media.desktop = true;
    const { rerender } = render(<SettingsApp linkSegments={[]} />);
    const push = vi.spyOn(window.history, 'pushState');
    const resize = (desktop: boolean) => {
      media.desktop = desktop;
      rerender(<SettingsApp linkSegments={[]} />);
    };

    resize(false);
    expect(push).toHaveBeenCalledTimes(1);
    resize(true);
    resize(false);
    resize(true);
    resize(false);
    expect(push).toHaveBeenCalledTimes(1);
    expect(screen.getByText('appearance pane')).toBeTruthy();

    // Back from the page lands on the list...
    act(() => {
      window.history.replaceState(null, '', '/settings');
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('settings-tab-organize')).toBeTruthy();

    // ...and a page opened from there has a Back of its own.
    fireEvent.click(screen.getByTestId('settings-tab-organize'));
    expect(push).toHaveBeenCalledTimes(2);
  });

  it('opens a page at its top and keeps the place in the list', () => {
    window.history.replaceState(null, '', '/settings');
    render(<SettingsApp linkSegments={[]} />);
    const list = document.querySelector('main') as HTMLElement;
    list.scrollTop = 400;
    fireEvent.scroll(list);

    fireEvent.click(screen.getByTestId('settings-tab-organize'));
    expect(screen.getByText('organize pane')).toBeTruthy();
    const page = document.querySelector('main') as HTMLElement;
    expect(page.scrollTop).toBe(0);

    page.scrollTop = 900;
    act(() => {
      window.dispatchEvent(new PopStateEvent('popstate'));
    });
    expect(screen.getByTestId('settings-tab-organize')).toBeTruthy();
    expect((document.querySelector('main') as HTMLElement).scrollTop).toBe(400);
  });
});
