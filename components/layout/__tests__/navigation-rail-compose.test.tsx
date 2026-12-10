import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// Compose heads the navigation rail, above the apps, on every page with the
// desktop rail, and starts the phone's tab bar.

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
const { useUpdateStore } = await import('@/stores/update-store');
const { useSettingsStore } = await import('@/stores/settings-store');
const { consumePendingMailto } = await import('@/lib/protocol-handlers/session');

beforeEach(() => {
  push.mockReset();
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

  it('starts the phone tab bar, before Mail', () => {
    const onCompose = vi.fn();
    render(<NavigationRail orientation="horizontal" onCompose={onCompose} />);
    const button = compose()!;
    expect(button.compareDocumentPosition(screen.getByRole('link', { name: 'mail' })) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    fireEvent.click(button);
    expect(onCompose).toHaveBeenCalledTimes(1);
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
});
