import React from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { recordSessionWrites } from './helpers/leaving-the-page';

// What each way through the login form asks the auth store for, what it
// keeps in the browser, what it shows and where it goes next. The values
// typed here are obvious fakes.

const query = vi.hoisted(() => ({ value: '' }));
const nav = vi.hoisted(() => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }));
const config = vi.hoisted(() => ({ current: {} as Record<string, unknown> }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(query.value),
  useRouter: () => nav,
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => nav,
  usePathname: () => '/login',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.org',
    jmapServers: [],
    oauthEnabled: false,
    oauthOnly: false,
    ...config.current,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');

const FAKE_PASSWORD = 'fake-password-1';
const FAKE_TOKEN = 'fake-token-1';
const FAKE_CODE = '123456';

const login = vi.fn();
const loginWithToken = vi.fn();
const loginDemo = vi.fn();
const realActions = { login: useAuthStore.getState().login, loginWithToken: useAuthStore.getState().loginWithToken, loginDemo: useAuthStore.getState().loginDemo };

/** sessionStorage writes, in order. */
let sessionWrites: string[];

beforeEach(() => {
  query.value = '';
  config.current = {};
  sessionStorage.clear();
  localStorage.clear();
  sessionWrites = recordSessionWrites({ values: true });
  login.mockReset().mockImplementation(async () => {
    useAuthStore.setState({ isAuthenticated: true });
    return true;
  });
  loginWithToken.mockReset().mockImplementation(async () => {
    useAuthStore.setState({ isAuthenticated: true });
    return true;
  });
  loginDemo.mockReset().mockImplementation(async () => {
    useAuthStore.setState({ isAuthenticated: true });
    return true;
  });
  useAuthStore.setState({ login, loginWithToken, loginDemo, isAuthenticated: false, isLoading: false, error: null } as never);
  useAccountStore.setState({ accounts: [] } as never);
  vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 200 })));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  nav.push.mockClear();
  nav.replace.mockClear();
  useAuthStore.setState({ ...realActions, isAuthenticated: false, error: null } as never);
  useAccountStore.setState({ accounts: [] } as never);
});

const username = () => document.getElementById('username') as HTMLInputElement;
const password = () => document.getElementById('password') as HTMLInputElement;
const submit = () => screen.getByTestId('login-submit');

async function fillAndSubmit(user = 'alice@example.org', pass = FAKE_PASSWORD) {
  await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
  fireEvent.change(username(), { target: { value: user } });
  fireEvent.change(password(), { target: { value: pass } });
  fireEvent.click(submit());
}

const pending = (id: string, user: string, extra: Record<string, unknown> = {}) => ({
  id, label: user, serverUrl: 'https://mail.example.org', username: user, email: user, authMode: 'basic', cookieSlot: 3,
  rememberMe: true, displayName: '', avatarColor: '#000', lastLoginAt: 0, isConnected: false, hasError: false, isDefault: false,
  awaitingSignIn: true, ...extra,
});

describe('password sign-in', () => {
  it('signs in at the configured server, remembers the session without a box, and opens the mailbox', async () => {
    config.current = { rememberMeEnabled: true };
    render(<LoginPage />);
    await fillAndSubmit();
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0]).toEqual(['https://mail.example.org', 'alice@example.org', FAKE_PASSWORD, undefined, true]);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(nav.push.mock.calls.map((c) => c[0])).toEqual(['/', '/']);
    expect(JSON.parse(localStorage.getItem('webmail_usernames')!)).toEqual(['alice@example.org']);
    expect(sessionWrites.filter((w) => !w.startsWith('remove '))).toEqual([]);
  }, 30_000);

  it('passes no session to keep when the server has no remember-me', async () => {
    render(<LoginPage />);
    await fillAndSubmit();
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    // The config's missing flag, as it is: nothing to keep.
    expect(login.mock.calls[0][4]).toBeUndefined();
    // Saved for the suggestions: the server can't keep the session anyway.
    await waitFor(() => expect(localStorage.getItem('webmail_usernames')).not.toBeNull());
  }, 30_000);

  it('follows the remember-me box when the admin shows it', async () => {
    config.current = { rememberMeEnabled: true, loginShowRememberMe: true };
    render(<LoginPage />);
    await fillAndSubmit();
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][4]).toBe(false);
    // Not remembered: the address is not suggested on this browser.
    expect(localStorage.getItem('webmail_usernames')).toBeNull();

    login.mockClear();
    useAuthStore.setState({ isAuthenticated: false });
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(submit());
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][4]).toBe(true);
  }, 30_000);

  it('stays on the page and shows the store\'s error when the sign-in fails', async () => {
    login.mockImplementation(async () => {
      useAuthStore.setState({ error: 'invalid_credentials' });
      return false;
    });
    render(<LoginPage />);
    await fillAndSubmit();
    const alert = await screen.findByTestId('login-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('error.invalid_credentials');
    expect(nav.push).not.toHaveBeenCalled();
    expect(localStorage.getItem('webmail_usernames')).toBeNull();
  }, 30_000);

  it('opens the page the user was sent here from, once', async () => {
    sessionStorage.setItem('redirect_after_login', '/en/mail/folder/archive');
    sessionWrites.length = 0;
    render(<LoginPage />);
    await fillAndSubmit();
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/en/mail/folder/archive'));
    expect(sessionStorage.getItem('redirect_after_login')).toBeNull();
    expect(sessionWrites).toContain('remove redirect_after_login');
  }, 30_000);

  it('takes a parked path as it was parked, without checking it again', async () => {
    sessionStorage.setItem('redirect_after_login', '/en/contacts?x=1');
    useAuthStore.setState({ isAuthenticated: true });
    render(<LoginPage />);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/en/contacts?x=1'));
  }, 30_000);
});

describe('two-factor code', () => {
  it('opens and focuses the code field when the server asks, says so as a status, and sends the code', async () => {
    login.mockImplementationOnce(async () => {
      useAuthStore.setState({ error: 'totp_required' });
      return false;
    });
    render(<LoginPage />);
    await fillAndSubmit();
    const status = await screen.findByTestId('login-error');
    expect(status).toHaveAttribute('role', 'status');
    expect(status).toHaveTextContent('error.totp_required');
    const totp = await waitFor(() => {
      const field = document.getElementById('totp') as HTMLInputElement;
      expect(field).toBeTruthy();
      return field;
    });
    expect(totp).toHaveAttribute('autocomplete', 'one-time-code');
    await waitFor(() => expect(document.activeElement).toBe(totp));
    fireEvent.change(totp, { target: { value: '12a3456' } });
    expect(totp.value).toBe(FAKE_CODE);
    fireEvent.click(submit());
    await waitFor(() => expect(login).toHaveBeenCalledTimes(2));
    expect(login.mock.calls[1].slice(0, 4)).toEqual(['https://mail.example.org', 'alice@example.org', FAKE_PASSWORD, FAKE_CODE]);
  }, 30_000);

  it('blames the code, not the password, when a typed code was wrong', async () => {
    config.current = { loginShowTotp: true };
    login.mockImplementation(async () => {
      useAuthStore.setState({ error: 'invalid_credentials' });
      return false;
    });
    render(<LoginPage />);
    await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
    fireEvent.click(screen.getByText('totp_toggle'));
    fireEvent.change(username(), { target: { value: 'alice@example.org' } });
    fireEvent.change(password(), { target: { value: FAKE_PASSWORD } });
    fireEvent.change(document.getElementById('totp')!, { target: { value: FAKE_CODE } });
    fireEvent.click(submit());
    expect(await screen.findByTestId('login-error')).toHaveTextContent('error.totp_invalid');
    expect(document.getElementById('totp')).toHaveAttribute('aria-invalid', 'true');
    expect(password()).not.toHaveAttribute('aria-invalid');
  }, 30_000);

  it('has no toggle unless the admin shows it', async () => {
    render(<LoginPage />);
    await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
    expect(screen.queryByText('totp_toggle')).toBeNull();
  }, 30_000);
});

describe('access token sign-in', () => {
  it('signs in with the token instead of the address and password', async () => {
    config.current = { loginShowTokenLogin: true, rememberMeEnabled: true };
    render(<LoginPage />);
    await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
    fireEvent.click(screen.getByTestId('login-token-toggle'));
    const token = await waitFor(() => {
      const field = document.getElementById('access-token') as HTMLInputElement;
      expect(field).toBeTruthy();
      return field;
    });
    expect(token).toHaveAttribute('autocomplete', 'off');
    fireEvent.change(token, { target: { value: FAKE_TOKEN } });
    fireEvent.click(submit());
    await waitFor(() => expect(loginWithToken).toHaveBeenCalledTimes(1));
    expect(loginWithToken.mock.calls[0]).toEqual(['https://mail.example.org', FAKE_TOKEN, true]);
    expect(login).not.toHaveBeenCalled();
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
  }, 30_000);

  it('blames and focuses the token field for a refused token', async () => {
    config.current = { loginShowTokenLogin: true };
    loginWithToken.mockImplementation(async () => {
      useAuthStore.setState({ error: 'invalid_token' });
      return false;
    });
    render(<LoginPage />);
    await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
    fireEvent.click(screen.getByTestId('login-token-toggle'));
    await waitFor(() => expect(document.getElementById('access-token')).toBeTruthy());
    fireEvent.change(document.getElementById('access-token')!, { target: { value: FAKE_TOKEN } });
    fireEvent.click(submit());
    expect(await screen.findByTestId('login-error')).toHaveTextContent('error.invalid_token');
    const token = document.getElementById('access-token')!;
    expect(token).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(document.activeElement).toBe(token));
    expect(nav.push).not.toHaveBeenCalled();
  }, 30_000);
});

describe('several configured servers', () => {
  const servers = [
    { id: 'one', label: 'One', url: 'https://one.example.org', domains: ['one.example'] },
    { id: 'two', label: 'Two', url: 'https://two.example.org', domains: ['two.example'] },
  ];

  it('signs in at the server picked in the list', async () => {
    config.current = { jmapServers: servers };
    render(<LoginPage />);
    const select = await screen.findByLabelText('jmap_server_label', {}, { timeout: 10000 }) as HTMLSelectElement;
    expect(select.value).toBe('one');
    fireEvent.change(select, { target: { value: 'two' } });
    await fillAndSubmit('bob@anything.example');
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][0]).toBe('https://two.example.org');
  }, 30_000);

  it('picks and locks the server by the address\'s domain when the admin asks for it', async () => {
    config.current = { jmapServers: servers, jmapServerAutoPickByDomain: true };
    render(<LoginPage />);
    const select = await screen.findByLabelText('jmap_server_label', {}, { timeout: 10000 }) as HTMLSelectElement;
    fireEvent.change(username(), { target: { value: 'bob@two.example' } });
    await waitFor(() => expect(select.value).toBe('two'));
    expect(select).toBeDisabled();
    expect(screen.getByText('jmap_server_auto_picked')).toBeInTheDocument();
    fireEvent.change(username(), { target: { value: 'bob@other.example' } });
    await waitFor(() => expect(select).not.toBeDisabled());
    fireEvent.change(password(), { target: { value: FAKE_PASSWORD } });
    fireEvent.click(submit());
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][0]).toBe('https://two.example.org');
  }, 30_000);
});

describe('sign in again for a named account', () => {
  it('fills in the account, signs in at its server with it as the target, and lists it', async () => {
    useAccountStore.setState({ accounts: [pending('acc-1', 'carol@example.org', { serverUrl: 'https://kept.example.org' })] } as never);
    query.value = 'account=acc-1';
    render(<LoginPage />);
    await waitFor(() => expect(username().value).toBe('carol@example.org'), { timeout: 10000 });
    expect(screen.getByTestId('pending-accounts')).toBeInTheDocument();
    fireEvent.change(password(), { target: { value: FAKE_PASSWORD } });
    fireEvent.click(submit());
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0]).toEqual(['https://kept.example.org', 'carol@example.org', FAKE_PASSWORD, undefined, undefined, 'acc-1']);
  }, 30_000);

  it('picks the account from the list and focuses the password', async () => {
    useAccountStore.setState({ accounts: [pending('acc-2', 'dave@example.org')] } as never);
    render(<LoginPage />);
    fireEvent.click(await screen.findByTestId('pending-account-sign-in', {}, { timeout: 10000 }));
    await waitFor(() => expect(username().value).toBe('dave@example.org'));
    await waitFor(() => expect(document.activeElement).toBe(password()));
    fireEvent.change(password(), { target: { value: FAKE_PASSWORD } });
    fireEvent.click(submit());
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0][5]).toBe('acc-2');
  }, 30_000);

  /** Signs in to an account of the list with a name the mail server has for somebody else. */
  async function signInAsSomebodyElse(accounts: unknown[]) {
    login.mockImplementationOnce(async () => {
      useAuthStore.setState({ error: 'other_account' });
      return false;
    });
    useAccountStore.setState({ accounts } as never);
    query.value = 'account=acc-1';
    render(<LoginPage />);
    await waitFor(() => expect(username().value).toBe('carol@example.org'), { timeout: 10000 });
    await fillAndSubmit('dave@example.org');
    expect(await screen.findByTestId('login-error')).toHaveTextContent('error.other_account');
  }
  const carol = () => pending('acc-1', 'carol@example.org', { serverUrl: 'https://kept.example.org' });

  it('signs in as a new account with one click when it is another one', async () => {
    await signInAsSomebodyElse([carol()]);
    fireEvent.click(screen.getByTestId('login-as-new-account'));
    await waitFor(() => expect(login).toHaveBeenCalledTimes(2));
    expect(login.mock.calls[1]).toEqual(['https://kept.example.org', 'dave@example.org', FAKE_PASSWORD, undefined, undefined]);
  }, 30_000);

  it.each(['name_in_use', 'account_limit'])('no longer asks to remove an account once one was removed: %s', async (error) => {
    useAccountStore.setState({ accounts: [carol()] } as never);
    render(<LoginPage />);
    const remove = await screen.findByTestId('pending-account-remove', {}, { timeout: 10000 });
    act(() => { useAuthStore.setState({ error }); });
    expect(await screen.findByTestId('login-error')).toHaveTextContent(`error.${error}`);
    fireEvent.click(remove);
    await waitFor(() => expect(screen.queryByTestId('login-error')).toBeNull());
  }, 30_000);

  it('says to remove an account first when the list has no room for a new one', async () => {
    await signInAsSomebodyElse([carol(), ...['a', 'b', 'c', 'd'].map((name) => pending(name, `${name}@example.org`))]);
    expect(screen.getByTestId('login-error')).toHaveTextContent('error.account_limit');
    expect(screen.queryByTestId('login-as-new-account')).toBeNull();
  }, 30_000);
});

describe('add account', () => {
  it('names the page, fills a named address in, stays on a signed-in browser and cancels to the mailbox', async () => {
    query.value = 'mode=add-account&username=erin%40example.org';
    useAuthStore.setState({ isAuthenticated: true });
    render(<LoginPage />);
    expect(await screen.findByRole('heading', { name: 'add_account_title' }, { timeout: 10000 })).toBeInTheDocument();
    expect(username().value).toBe('erin@example.org');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(nav.push).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'cancel' }));
    expect(nav.push).toHaveBeenCalledWith('/');
  }, 30_000);

  it('signs the new account in and opens the mailbox', async () => {
    query.value = 'mode=add-account';
    render(<LoginPage />);
    await fillAndSubmit('frank@example.org');
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0]).toEqual(['https://mail.example.org', 'frank@example.org', FAKE_PASSWORD, undefined, undefined]);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
    expect(nav.push).toHaveBeenCalledTimes(1);
  }, 30_000);
});

describe('demo and dev mode', () => {
  it('demo mode shows only the demo button, which signs in and opens the mailbox', async () => {
    config.current = { demoMode: true };
    render(<LoginPage />);
    const button = await screen.findByRole('button', { name: /demo_login_button/ }, { timeout: 10000 });
    expect(username()).toBeNull();
    fireEvent.click(button);
    await waitFor(() => expect(loginDemo).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/'));
  }, 30_000);

  it('demo mode keeps the form when adding an account', async () => {
    config.current = { demoMode: true };
    query.value = 'mode=add-account';
    render(<LoginPage />);
    await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
    expect(screen.queryByRole('button', { name: /demo_login_button/ })).toBeNull();
  }, 30_000);

  it('dev mode signs in as the dev account in one click', async () => {
    config.current = { devMode: true, rememberMeEnabled: true };
    sessionStorage.setItem('redirect_after_login', '/en/calendar');
    render(<LoginPage />);
    fireEvent.click(await screen.findByRole('button', { name: /sign_in/ }, { timeout: 10000 }));
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(login.mock.calls[0]).toEqual(['https://mail.example.org', 'dev@localhost', 'dev', undefined, true]);
    await waitFor(() => expect(nav.push).toHaveBeenCalledWith('/en/calendar'));
  }, 30_000);
});

describe('notices', () => {
  it('says the session expired, once, and can be dismissed', async () => {
    sessionStorage.setItem('session_expired', 'true');
    render(<LoginPage />);
    const reason = await screen.findByTestId('session-expired-reason', {}, { timeout: 10000 });
    expect(reason).toHaveTextContent('session_expired');
    expect(sessionStorage.getItem('session_expired')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'dismiss' }));
    expect(screen.queryByTestId('session-expired-reason')).toBeNull();
  }, 30_000);

  it('names the organisation\'s idle timeout as the reason', async () => {
    const { rememberSessionEnd } = await import('@/lib/session-policy/sign-out-reason');
    rememberSessionEnd({ kind: 'idle', minutes: 15 });
    render(<LoginPage />);
    expect(await screen.findByTestId('session-expired-reason', {}, { timeout: 10000 })).toHaveTextContent('reason_idle');
  }, 30_000);

  it('says why when the config could not be read', async () => {
    config.current = { error: 'boom' };
    render(<LoginPage />);
    expect(await screen.findByText('config_error.fetch_failed', {}, { timeout: 10000 })).toBeInTheDocument();
    expect(username()).toBeNull();
  }, 30_000);

  it('says no server is set up when there is none and no field for one', async () => {
    config.current = { jmapServerUrl: '' };
    render(<LoginPage />);
    expect(await screen.findByText('config_error.server_not_configured', {}, { timeout: 10000 })).toBeInTheDocument();
  }, 30_000);

  it('shows the store\'s connection_failed as an alert', async () => {
    render(<LoginPage />);
    await waitFor(() => expect(username()).toBeTruthy(), { timeout: 10000 });
    act(() => useAuthStore.setState({ error: 'connection_failed' }));
    const alert = await screen.findByTestId('login-error');
    expect(alert).toHaveAttribute('role', 'alert');
    expect(alert).toHaveTextContent('error.connection_failed');
    // Typing clears it.
    fireEvent.change(username(), { target: { value: 'x' } });
    await waitFor(() => expect(screen.queryByTestId('login-error')).toBeNull());
  }, 30_000);
});

describe('SSO only', () => {
  it('has no password form, only the SSO button, and the provider\'s failure says so', async () => {
    config.current = { oauthEnabled: true, oauthOnly: true, oauthClientId: 'webmail' };
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    render(<LoginPage />);
    expect(await screen.findByText('error.oauth_discovery_failed', {}, { timeout: 10000 })).toBeInTheDocument();
    expect(username()).toBeNull();
    expect(password()).toBeNull();
    expect(screen.queryByText('password_toggle')).toBeNull();
  }, 30_000);
});
