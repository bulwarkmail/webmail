import React from 'react';
import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// What the rail learns late (the logo, the admin entry, the storage ring)
// keeps the place the last session's rail gave it until the answer is in.

vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/components/plugins/plugin-slot', () => ({ PluginSlot: () => null }));
vi.mock('@/components/keyboard-shortcuts-modal', () => ({ KeyboardShortcutsModal: () => null }));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({ appName: 'Mail', appLogoLightUrl: '', appLogoDarkUrl: '', isLoading: true }),
}));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => <a href={href} {...rest}>{children}</a>,
}));

const { NavigationRail } = await import('../navigation-rail');
const { useUpdateStore } = await import('@/stores/update-store');
const { useAuthStore } = await import('@/stores/auth-store');
const { BOOT_HINTS_KEY } = await import('@/lib/boot-skeleton/keys');
const { resetRailHintsMemo } = await import('@/lib/boot-skeleton/hints');
const { resetStalwartAdminSettled } = await import('@/lib/admin/stalwart-admin-settled');

const client = { supportsCalendars: () => false, supportsContacts: () => false, supportsFiles: () => false };
const storedRail = () => JSON.parse(localStorage.getItem(BOOT_HINTS_KEY)!).rail as string[];

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  resetRailHintsMemo();
  resetStalwartAdminSettled();
  useUpdateStore.setState({ startPolling: vi.fn() } as never);
  useAuthStore.setState({ client } as never);
});

afterEach(() => {
  vi.useRealTimers();
  useAuthStore.setState({ client: null } as never);
});

describe('places the last rail had', () => {
  it('are kept while the answers are on their way, and stay in the hints', () => {
    localStorage.setItem(BOOT_HINTS_KEY, JSON.stringify({ v: 1, rail: ['mail', 'admin', 'quota'], logo: '/branding/logo.svg' }));
    const { container } = render(<NavigationRail collapsed onLogout={vi.fn()} />);

    expect(screen.getByRole('link', { name: 'admin' })).toBeInTheDocument();
    expect(screen.getByTestId('storage-quota-held')).toBeInTheDocument();
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/branding/logo.svg');
    expect(storedRail()).toEqual(['mail', 'admin', 'quota']);
  });

  it('are given up, in the rail and in the hints, when no answer comes', () => {
    localStorage.setItem(BOOT_HINTS_KEY, JSON.stringify({ v: 1, rail: ['mail', 'admin', 'quota'] }));
    render(<NavigationRail collapsed onLogout={vi.fn()} />);
    act(() => { vi.advanceTimersByTime(8000); });

    expect(screen.queryByRole('link', { name: 'admin' })).toBeNull();
    expect(screen.queryByTestId('storage-quota-held')).toBeNull();
    expect(storedRail()).toEqual(['mail']);
  });

  it('are not made up when the last rail had none', () => {
    localStorage.setItem(BOOT_HINTS_KEY, JSON.stringify({ v: 1, rail: ['mail'] }));
    const { container } = render(<NavigationRail collapsed onLogout={vi.fn()} />);

    expect(screen.queryByRole('link', { name: 'admin' })).toBeNull();
    expect(screen.queryByTestId('storage-quota-held')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });
});
