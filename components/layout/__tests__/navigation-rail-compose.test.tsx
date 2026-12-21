import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Compose heads the navigation rail, above the apps, on every page with the
// desktop rail. The phone's tab bar leaves it to the mail page's floating
// button.

const push = vi.hoisted(() => vi.fn());
vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/components/search/search-box', () => ({ SearchBox: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push, back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/calendar',
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { NavigationRail } = await import('../navigation-rail');
const { useAuthStore } = await import('@/stores/auth-store');
const { useUpdateStore } = await import('@/stores/update-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { resetRailHintsMemo } = await import('@/lib/boot-skeleton/hints');
const { BOOT_HINTS_KEY } = await import('@/lib/boot-skeleton/keys');
const { consumePendingMailto } = await import('@/lib/protocol-handlers/session');

beforeEach(() => {
  push.mockReset();
  localStorage.clear();
  resetRailHintsMemo();
  useAuthStore.setState({ client: null } as never);
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  useSettingsStore.getState().resetToDefaults();
  consumePendingMailto();
});

const compose = () => screen.queryByRole('button', { name: 'compose' });

describe('Compose on the navigation rail', () => {
  it('heads the rail and opens the composer on the mail page', () => {
    const onCompose = vi.fn();
    render(<NavigationRail orientation="vertical" collapsed onCompose={onCompose} />);
    const button = compose()!;
    const mail = screen.getByRole('link', { name: 'mail' });
    expect(button.compareDocumentPosition(mail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(button);
    expect(onCompose).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it('goes to the mail page with a blank draft waiting from another page', () => {
    render(<NavigationRail orientation="vertical" collapsed />);
    fireEvent.click(compose()!);
    expect(push).toHaveBeenCalledWith('/');
    expect(consumePendingMailto()).toMatchObject({ to: [], cc: [], bcc: [], subject: '', inApp: true });
  });

  it('stays off the phone tab bar, which keeps its width for the apps', () => {
    render(<NavigationRail orientation="horizontal" onCompose={vi.fn()} />);
    expect(compose()).toBeNull();
    expect(screen.getByRole('link', { name: 'mail' })).toBeTruthy();
  });

  it('stays off the Pro rail and the admin rail and bar', () => {
    const admin = render(<NavigationRail orientation="horizontal" adminActive />);
    expect(compose()).toBeNull();
    admin.unmount();
    const pro = render(<NavigationRail orientation="vertical" collapsed onNavigate={() => true} />);
    expect(compose()).toBeNull();
    pro.unmount();
    render(<NavigationRail orientation="vertical" collapsed adminActive />);
    expect(compose()).toBeNull();
  });

  it('stays off under Mountain View, which has its own Compose button', () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never);
    render(<NavigationRail orientation="vertical" collapsed onCompose={vi.fn()} />);
    expect(compose()).toBeNull();
  });

  it('shows Compose on the admin rail when a webmail session is wired', () => {
    const onCompose = vi.fn();
    render(<NavigationRail orientation="vertical" collapsed adminActive onLogout={vi.fn()} onCompose={onCompose} />);
    const button = compose()!;
    expect(button).not.toBeNull();
    fireEvent.click(button);
    expect(onCompose).toHaveBeenCalledTimes(1);
  });

  it('uses boot hints before the client connects on admin and never overwrites them', () => {
    const hints = JSON.stringify({ v: 1, rail: ['mail', 'calendar', 'contacts', 'files'], pluginPages: 2 });
    localStorage.setItem(BOOT_HINTS_KEY, hints);
    const { rerender } = render(<NavigationRail orientation="vertical" collapsed adminActive onLogout={vi.fn()} />);
    expect(screen.getByRole('link', { name: 'calendar' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'contacts' })).toBeTruthy();
    expect(screen.getByRole('link', { name: 'files' })).toBeTruthy();

    act(() => {
      useAuthStore.setState({
        client: {
          supportsCalendars: () => true,
          supportsContacts: () => true,
          supportsFiles: () => true,
        },
      } as never);
    });
    rerender(<NavigationRail orientation="vertical" collapsed adminActive onLogout={vi.fn()} />);
    expect(JSON.parse(localStorage.getItem(BOOT_HINTS_KEY)!)).toEqual({
      v: 1,
      rail: ['mail', 'calendar', 'contacts', 'files'],
      pluginPages: 2,
    });
  });
});
