import { act, cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #2164: Settings > General > Open at start sends the app root to the chosen
// app on the page's first route and after signing in, never when the user
// clicks Mail (the rail links to "/"), and not for a link that names
// something in Mail.

const nav = vi.hoisted(() => ({ pathname: '/', replace: vi.fn() }));
vi.mock('@/i18n/navigation', () => ({
  usePathname: () => nav.pathname,
  useRouter: () => ({ replace: nav.replace }),
}));
const config = vi.hoisted(() => ({ settingsSyncEnabled: false }));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({ settingsSyncEnabled: config.settingsSyncEnabled, embeddedMode: false, isLoading: false }),
}));

const ACCOUNT = 'acct-1';

// The redirect keeps which route came first in module state, as a page load does.
async function load() {
  vi.resetModules();
  const { StartAppRedirect } = await import('../start-app-redirect');
  const { useSettingsStore } = await import('@/stores/settings-store');
  const { useAuthStore } = await import('@/stores/auth-store');
  const { usePolicyStore } = await import('@/stores/policy-store');
  const owner = await import('@/stores/settings-owner');
  useSettingsStore.setState({ startApp: 'calendar', enableCalendarTasks: true, showTasksApp: true, settingsSyncDisabled: false });
  usePolicyStore.setState({ isFeatureEnabled: () => true, loaded: true, fetching: false } as never);
  const signIn = () => useAuthStore.setState({
    isAuthenticated: true,
    activeAccountId: ACCOUNT,
    client: { supportsCalendars: () => true, supportsContacts: () => true } as never,
  });
  signIn();
  return { StartAppRedirect, useSettingsStore, useAuthStore, signIn, owner };
}

function visit(path: string, search = '') {
  nav.pathname = path;
  window.history.replaceState(null, '', `${path}${search}`);
}

beforeEach(() => {
  nav.replace.mockClear();
  config.settingsSyncEnabled = false;
  visit('/');
});

afterEach(() => {
  cleanup();
  window.localStorage.clear();
});

describe('StartAppRedirect', () => {
  it('opens the chosen app when the page loads on the app root', async () => {
    const { StartAppRedirect } = await load();
    render(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledWith('/calendar');
  });

  it.each([
    ['contacts', '/contacts'],
    ['tasks', '/tasks'],
  ] as const)('opens %s', async (app, path) => {
    const { StartAppRedirect, useSettingsStore } = await load();
    useSettingsStore.setState({ startApp: app });
    render(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledWith(path);
  });

  it('stays on Mail when Mail is chosen', async () => {
    const { StartAppRedirect, useSettingsStore } = await load();
    useSettingsStore.setState({ startApp: 'mail' });
    render(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('stays on Mail when the chosen app is not shown', async () => {
    const { StartAppRedirect, useSettingsStore } = await load();
    useSettingsStore.setState({ startApp: 'tasks', showTasksApp: false });
    render(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('leaves a link with a query or hash in Mail', async () => {
    const { StartAppRedirect } = await load();
    visit('/', '?account=a1');
    render(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('leaves a mail link waiting for the composer in Mail, though the mail page takes it first', async () => {
    const { StartAppRedirect, useAuthStore, signIn } = await load();
    const session = await import('@/lib/protocol-handlers/session');
    session.savePendingMailto({ to: ['a@example.com'], cc: [], bcc: [], subject: '', body: '' });
    useAuthStore.setState({ isAuthenticated: false });
    const { rerender } = render(<StartAppRedirect />);
    session.consumePendingMailto();
    act(() => signIn());
    rerender(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('still opens the chosen app after the mail page wrote its folder address', async () => {
    const { StartAppRedirect, useAuthStore, signIn } = await load();
    useAuthStore.setState({ isAuthenticated: false });
    const { rerender } = render(<StartAppRedirect />);
    visit('/mail/folder/inbox');
    rerender(<StartAppRedirect />);
    act(() => signIn());
    rerender(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledWith('/calendar');
  });

  it('stays in Mail when the user moves on in Mail before the settings are in', async () => {
    const { StartAppRedirect, useAuthStore, signIn } = await load();
    useAuthStore.setState({ isAuthenticated: false });
    const { rerender } = render(<StartAppRedirect />);
    visit('/mail/folder/inbox');
    rerender(<StartAppRedirect />);
    visit('/mail/folder/archive');
    rerender(<StartAppRedirect />);
    act(() => signIn());
    rerender(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('does not redirect a click on Mail after the page loaded elsewhere', async () => {
    const { StartAppRedirect } = await load();
    visit('/contacts');
    const { rerender } = render(<StartAppRedirect />);
    visit('/');
    rerender(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();
  });

  it('redirects once: coming back to Mail later stays on Mail', async () => {
    const { StartAppRedirect } = await load();
    const { rerender } = render(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledTimes(1);
    visit('/calendar');
    rerender(<StartAppRedirect />);
    visit('/');
    rerender(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledTimes(1);
  });

  it('opens the chosen app after signing in on the login page', async () => {
    const { StartAppRedirect, useAuthStore, signIn } = await load();
    useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null });
    const { rerender } = render(<StartAppRedirect />);
    visit('/login');
    rerender(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();

    act(() => signIn());
    visit('/');
    rerender(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledWith('/calendar');
  });

  it('waits for the account\'s synced settings before choosing', async () => {
    config.settingsSyncEnabled = true;
    const { StartAppRedirect, owner } = await load();
    render(<StartAppRedirect />);
    expect(nav.replace).not.toHaveBeenCalled();

    act(() => owner.settleSettingsLoad(ACCOUNT, 'copy'));
    expect(nav.replace).toHaveBeenCalledWith('/calendar');
  });

  it('uses the local settings at once when they are this account\'s', async () => {
    config.settingsSyncEnabled = true;
    const { StartAppRedirect, owner } = await load();
    owner.writeSettingsOwner(ACCOUNT);
    render(<StartAppRedirect />);
    expect(nav.replace).toHaveBeenCalledWith('/calendar');
  });
});
