import { render, screen } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mountain View has no account line above the folders, so with more than one
// account the top bar names the active account where the brand would stand.

vi.mock('../account-switcher', () => ({ AccountSwitcher: () => null }));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Mail' }) }));
vi.mock('@/hooks/use-stalwart-admin', () => ({ useStalwartAdmin: () => false }));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), back: vi.fn(), replace: vi.fn() }),
  usePathname: () => '/',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));

const { MvTopBar } = await import('../mv-top-bar');
const { useAccountStore } = await import('@/stores/account-store');
const { useAuthStore } = await import('@/stores/auth-store');

const work = { id: 'work', email: 'nora@meridianlabs.example', username: 'nora@meridianlabs.example', isConnected: true };
const home = { id: 'home', email: 'nora@lindqvist.example', username: 'nora@lindqvist.example', isConnected: true };

beforeEach(() => {
  useAccountStore.setState({ accounts: [work, home] } as never);
  useAuthStore.setState({ activeAccountId: 'home' } as never);
});

describe('Mountain View top bar brand', () => {
  it('names the active account instead of the app when there are several', () => {
    render(<MvTopBar showMenuButton={false} />);
    expect(screen.getByTestId('mv-topbar-account').textContent).toBe('nora@lindqvist.example');
    expect(screen.queryByText('Mail')).toBeNull();
  });

  it('follows a switch to another account', () => {
    const { rerender } = render(<MvTopBar showMenuButton={false} />);
    useAuthStore.setState({ activeAccountId: 'work' } as never);
    rerender(<MvTopBar showMenuButton={false} />);
    expect(screen.getByTestId('mv-topbar-account').textContent).toBe('nora@meridianlabs.example');
  });

  it('keeps the app name with a single account', () => {
    useAccountStore.setState({ accounts: [home] } as never);
    render(<MvTopBar showMenuButton={false} />);
    expect(screen.getByText('Mail')).toBeTruthy();
    expect(screen.queryByTestId('mv-topbar-account')).toBeNull();
  });

  it('keeps the app name while the list merges several accounts', () => {
    render(<MvTopBar showMenuButton={false} spansAccounts />);
    expect(screen.getByText('Mail')).toBeTruthy();
    expect(screen.queryByTestId('mv-topbar-account')).toBeNull();
  });
});
