import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

let pathname = '/admin';
vi.mock('next/navigation', () => ({ usePathname: () => pathname }));
const navigateAdmin = vi.fn();
vi.mock('@/hooks/use-admin-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/use-admin-navigation')>()),
  navigateAdmin: (...args: unknown[]) => navigateAdmin(...args),
}));
const railCalls: Record<string, unknown>[] = [];
const mvTopBarCalls: Record<string, unknown>[] = [];
vi.mock('@/components/layout/navigation-rail', () => ({
  NavigationRail: (props: Record<string, unknown>) => {
    railCalls.push(props);
    return <div data-testid="navigation-rail" />;
  },
}));
vi.mock('@/components/layout/mv-top-bar', () => ({
  MvTopBar: (props: Record<string, unknown>) => {
    mvTopBarCalls.push(props);
    return <div data-testid="mv-top-bar" />;
  },
}));
vi.mock('@/components/layout/sidebar-apps-modal', () => ({ SidebarAppsModal: () => null }));
vi.mock('@/components/layout/inline-app-view', () => ({ InlineAppView: () => <div data-testid="inline-app" /> }));
vi.mock('@/components/lazy-keyboard-shortcuts-modal', () => ({ LazyKeyboardShortcutsModal: () => null }));
vi.mock('@/components/settings/about-data-settings', () => ({
  AboutFooter: ({ showVersion }: { showVersion?: boolean }) => <span data-testid="about" data-version={String(showVersion)} />,
}));
vi.mock('@/lib/browser-navigation', () => ({
  apiFetch: vi.fn(() => Promise.resolve({ ok: false })),
  getPathPrefix: () => '',
  withBasePath: (href: string) => href,
}));

import { AdminShell } from '../admin-shell';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { useUpdateStore } from '@/stores/update-store';
import { apiFetch } from '@/lib/browser-navigation';

/** The admin API answering for an install without a JMAP server, or a working one. */
function answer(jmapServerUrl: string) {
  vi.mocked(apiFetch).mockImplementation(async (input: RequestInfo | URL) => {
    const path = String(input);
    const body: unknown = path === '/api/admin/config'
      ? { jmapServerUrl: { value: jmapServerUrl, source: 'admin' }, sessionSecret: { hasValue: true, source: 'env' } }
      : path === '/api/admin/themes' ? [{}, {}, {}]
        : path === '/api/admin/plugin-approvals' ? { entries: [] }
          : null;
    return { ok: body !== null, json: async () => body } as Response;
  });
}

function setDesktop(desktop: boolean) {
  window.matchMedia = vi.fn((query: string) => ({
    matches: desktop && query === '(width >= 37.5rem)',
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  })) as unknown as typeof window.matchMedia;
}

function shell(props: { authenticated: boolean; isStalwartAutoLogin: boolean }) {
  return (
    <AdminShell {...props} configReadOnly={false} onLogout={() => {}}>
      <p>page</p>
    </AdminShell>
  );
}

describe('AdminShell', () => {
  beforeEach(() => {
    setDesktop(true);
    Element.prototype.scrollTo = () => {};
    pathname = '/admin';
    navigateAdmin.mockClear();
    railCalls.length = 0;
    mvTopBarCalls.length = 0;
    vi.mocked(apiFetch).mockImplementation(() => Promise.resolve({ ok: false } as Response));
    useAccountStore.setState({ accounts: [] } as never);
    useAuthStore.setState({
      isAuthenticated: false,
      isLoading: false,
      client: null,
      activeAccountId: null,
      checkAuth: vi.fn(async () => {}),
      logout: vi.fn(async () => {}),
    } as never);
    useEmailStore.setState({
      quota: null,
      isPushConnected: false,
      fetchQuota: vi.fn(async () => {}),
      fetchMailboxes: vi.fn(async () => {}),
    } as never);
    useSettingsStore.getState().resetToDefaults();
    useUpdateStore.setState({ status: null, startPolling: () => {} } as never);
  });

  // The server can't know the width: it draws the panel's skeleton, whose
  // phone and desktop layouts CSS picks, rather than either real layout.
  it('server-renders the panel skeleton, not a real layout', () => {
    const html = renderToString(shell({ authenticated: false, isStalwartAutoLogin: false }));
    const container = document.createElement('div');
    container.innerHTML = html;
    const region = container.querySelector('[data-boot-skeleton="admin"]');
    expect(region).not.toBeNull();
    expect(region!.querySelector('[role="status"]')?.textContent).toBe('common.loading');
    expect(container.querySelectorAll('a[href], button, input')).toHaveLength(0);
    expect(html).not.toContain('<p>page</p>');
  });

  // The shell is drawn before the admin check answers, so its about card
  // names the version only once someone is signed in.
  it('keeps the version out of the about card until the admin is signed in', () => {
    const { unmount } = render(shell({ authenticated: false, isStalwartAutoLogin: false }));
    expect(screen.getAllByTestId('about').map((el) => el.dataset.version)).toEqual(['false']);
    unmount();
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(screen.getAllByTestId('about').map((el) => el.dataset.version)).toEqual(['true']);
  });

  // The shell's own names come from the translations, and the tab says
  // which admin page is open.
  it('names the page list and the search in the language of the user', () => {
    pathname = '/admin/logs';
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(screen.getByRole('navigation', { name: 'admin_pages' })).toBeTruthy();
    expect(screen.getByRole('searchbox', { name: 'admin_search' })).toHaveAttribute('placeholder', 'admin_search');
    expect(document.title).toMatch(/^.+ - admin - /);
  });

  it('draws the desktop sidebar once on the client', () => {
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(screen.getByText('back_to_mail')).toBeTruthy();
  });

  it('hides the session links until the check says which kind of admin this is', () => {
    const { rerender } = render(shell({ authenticated: false, isStalwartAutoLogin: false }));
    // Only their shapes hold the place while the check runs.
    expect(screen.queryByRole('button', { name: 'sign_out' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'change_password' })).toBeNull();
    expect(screen.getByText('sign_out').closest('[aria-hidden="true"]')).not.toBeNull();
    rerender(shell({ authenticated: true, isStalwartAutoLogin: true }));
    expect(screen.queryByText('sign_out')).toBeNull();
    rerender(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(screen.getByText('sign_out')).toBeTruthy();
    expect(screen.getByText('change_password')).toBeTruthy();
  });

  // The Updates entry says in words what the update check found.
  it('says a waiting update on the Updates entry', () => {
    useUpdateStore.setState({
      status: { updateAvailable: true, severity: 'security', current: '1.0.0', latest: '9.9.9', checkedAt: new Date().toISOString() },
      startPolling: () => {},
    } as never);
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    const state = screen.getByTestId('admin-page-version').querySelector('[data-testid="admin-page-state"]');
    expect(state?.textContent).toBe('state_update');
    expect(state?.className).toContain('text-destructive');
  });

  // There is no overview page: the sidebar starts with Server.
  it('has no overview entry', () => {
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(screen.queryByTestId('admin-page-dashboard')).toBeNull();
    expect(screen.getAllByRole('link')[1]).toHaveAttribute('data-testid', 'admin-page-settings');
  });

  it('shows the state of each page next to its entry once signed in', async () => {
    answer('https://mail.example.com');
    pathname = '/admin/branding';
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    await waitFor(() => expect(screen.getByTestId('admin-page-settings').textContent).toContain('mail.example.com'));
    expect(screen.getByTestId('admin-page-themes').textContent).toContain('3');
    expect(screen.getByTestId('admin-page-branding').querySelector('[data-testid="admin-page-state"]')).toBeNull();
  });

  it('reads nothing before the admin is signed in', () => {
    render(shell({ authenticated: false, isStalwartAutoLogin: false }));
    expect(apiFetch).not.toHaveBeenCalledWith('/api/admin/config');
  });

  // /admin and an old link to the overview open the page that needs the admin.
  it('opens the page that needs the admin at /admin', async () => {
    answer('');
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    await waitFor(() => expect(navigateAdmin).toHaveBeenCalledWith('/admin/settings', { replace: true }));
    expect(screen.getByTestId('admin-page-settings').textContent).toContain('state_not_set');
  });

  it('keeps the page list at /admin on a phone', async () => {
    setDesktop(false);
    answer('');
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    await waitFor(() => expect(screen.getByTestId('admin-page-settings').textContent).toContain('state_not_set'));
    expect(navigateAdmin).not.toHaveBeenCalled();
  });

  it('stays on a page that was asked for', async () => {
    answer('');
    pathname = '/admin/logs';
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    await waitFor(() => expect(screen.getByTestId('admin-page-settings').textContent).toContain('state_not_set'));
    expect(navigateAdmin).not.toHaveBeenCalled();
  });

  it('restores webmail session, fetches quota without mailboxes, and wires full rail props', async () => {
    const checkAuth = vi.fn(async () => {});
    const fetchQuota = vi.fn(async () => {});
    const fetchMailboxes = vi.fn(async () => {});
    const client = { supportsCalendars: () => true, supportsContacts: () => true, supportsFiles: () => true };
    const quota = { used: 100, total: 1000 };

    useAccountStore.setState({
      accounts: [{ id: 'acc-1', label: 'Alice', serverUrl: 'https://mail.example.com', username: 'alice', authMode: 'basic', rememberMe: true, isConnected: false, hasError: false, cookieSlot: 0 }],
    } as never);
    useAuthStore.setState({
      isAuthenticated: false,
      isLoading: false,
      client: null,
      activeAccountId: 'acc-1',
      checkAuth,
    } as never);
    useEmailStore.setState({
      quota: null,
      isPushConnected: true,
      fetchQuota,
      fetchMailboxes,
    } as never);

    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(checkAuth).toHaveBeenCalledTimes(1);

    useAuthStore.setState({ isAuthenticated: true, client } as never);
    useEmailStore.setState({ quota } as never);

    await waitFor(() => {
      const last = railCalls[railCalls.length - 1];
      expect(last).toMatchObject({
        collapsed: true,
        adminActive: true,
        quota,
        isPushConnected: true,
      });
      expect(last?.onLogout).toBeTypeOf('function');
      expect(last?.onCompose).toBeTypeOf('function');
      expect(last?.onManageApps).toBeTypeOf('function');
      expect(last?.onInlineApp).toBeTypeOf('function');
      expect(last?.onCloseInlineApp).toBeTypeOf('function');
    });
    expect(fetchMailboxes).not.toHaveBeenCalled();

    useEmailStore.setState({ quota: null } as never);
    await waitFor(() => expect(fetchQuota).toHaveBeenCalledWith(client));
    expect(fetchMailboxes).not.toHaveBeenCalled();
  });

  it('does not call checkAuth or expose webmail controls for password-only admins', () => {
    const checkAuth = vi.fn(async () => {});
    useAuthStore.setState({ checkAuth } as never);

    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(checkAuth).not.toHaveBeenCalled();
    const last = railCalls[railCalls.length - 1];
    expect(last?.adminActive).toBe(true);
    expect(last?.quota).toBeNull();
    expect(last?.onLogout).toBeUndefined();
    expect(last?.onCompose).toBeUndefined();
    expect(last?.onManageApps).toBeUndefined();
  });

  it('renders MvTopBar with adminActive instead of the vertical rail under Mountain View', () => {
    useSettingsStore.setState({ interfaceLayout: 'mountain-view' } as never);
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    expect(screen.getByTestId('mv-top-bar')).toBeTruthy();
    expect(screen.queryByTestId('navigation-rail')).toBeNull();
    expect(mvTopBarCalls[mvTopBarCalls.length - 1]).toMatchObject({
      showMenuButton: false,
      adminActive: true,
      showAccountSwitcher: false,
    });
  });

  it('leaves a click with a modifier key to the browser, which opens a new tab', () => {
    pathname = '/admin/logs';
    render(shell({ authenticated: true, isStalwartAutoLogin: false }));
    const entry = screen.getByTestId('admin-page-policy');
    for (const key of ['ctrlKey', 'metaKey', 'shiftKey'] as const) {
      expect(fireEvent.click(entry, { [key]: true })).toBe(true);
    }
    expect(navigateAdmin).not.toHaveBeenCalled();
    expect(fireEvent.click(entry)).toBe(false);
    expect(navigateAdmin).toHaveBeenCalledTimes(1);
  });
});
