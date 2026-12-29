import React from 'react';
import { fireEvent, render, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const nav = vi.hoisted(() => ({ push: vi.fn() }));
const connection = vi.hoisted(() => ({ offline: true, canChangeMail: false }));
const shell = vi.hoisted(() => ({ canOpenSettingsOffline: vi.fn(async () => false) }));

vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/hooks/use-connection-state', () => ({ useConnectionState: () => connection }));
vi.mock('@/lib/offline/shell', () => ({ canOpenSettingsOffline: shell.canOpenSettingsOffline }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: nav.push, back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/mail',
  Link: ({ children, href, onClick, ...rest }: { children: React.ReactNode; href: string; onClick?: React.MouseEventHandler<HTMLAnchorElement> }) => (
    <a href={href} onClick={onClick} {...rest}>{children}</a>
  ),
}));

const { NavigationRail } = await import('../navigation-rail');
const { useToastStore } = await import('@/stores/toast-store');
const { useUpdateStore } = await import('@/stores/update-store');
useUpdateStore.setState({ startPolling: vi.fn() } as never);

describe('NavigationRail Settings link while offline', () => {
  beforeEach(() => {
    nav.push.mockClear();
    shell.canOpenSettingsOffline.mockReset();
    connection.offline = true;
    useToastStore.setState({ toasts: [] });
  });

  it('stays in the app and shows the translated offline notice when Settings has no cached copy', async () => {
    shell.canOpenSettingsOffline.mockResolvedValueOnce(false);
    render(<NavigationRail orientation="vertical" collapsed />);
    const settingsLink = document.querySelector('a[data-tour="nav-settings"]')!;
    const allowed = fireEvent.click(settingsLink);
    expect(allowed).toBe(false);
    await waitFor(() => {
      expect(useToastStore.getState().toasts.map((t) => t.title)).toContain('action_offline');
    });
    expect(nav.push).not.toHaveBeenCalled();
  });

  it('navigates to Settings when an offline copy is available', async () => {
    shell.canOpenSettingsOffline.mockResolvedValueOnce(true);
    render(<NavigationRail orientation="vertical" collapsed />);
    const settingsLink = document.querySelector('a[data-tour="nav-settings"]')!;
    fireEvent.click(settingsLink);
    await waitFor(() => {
      expect(nav.push).toHaveBeenCalledWith('/settings');
    });
    expect(useToastStore.getState().toasts).toHaveLength(0);
  });
});
