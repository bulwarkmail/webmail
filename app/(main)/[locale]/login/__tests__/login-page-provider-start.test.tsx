import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// How the login page leaves for a provider: the authorization request it
// builds (parameter by parameter, in order), what it parks in the tab's
// sessionStorage first and in which order, and the server-side SSO start's
// request. Mobile hand-off: what the app gets, and only after the yes.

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
    oauthEnabled: true,
    oauthOnly: false,
    oauthClientId: 'webmail',
    ...config.current,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');

const METADATA = {
  issuer: 'https://mail.example.org',
  authorization_endpoint: 'https://mail.example.org/authorize',
  token_endpoint: 'https://mail.example.org/token',
  scopes_supported: ['openid', 'email', 'profile', 'offline_access'],
};
const BRIDGE_METADATA = {
  issuer: 'https://accounts.example.com',
  authorization_endpoint: 'https://accounts.example.com/o/oauth2/auth',
  token_endpoint: 'https://accounts.example.com/token',
};
const FAKE_PASSWORD = 'fake-password-2';
const CHALLENGE = 'C'.repeat(43);

let fetched: { url: string; body: unknown }[];
let sessionWrites: string[];
let navigatedTo: string[];
const setItem = Storage.prototype.setItem;
const removeItem = Storage.prototype.removeItem;
const realLocation = window.location;

beforeEach(() => {
  query.value = '';
  config.current = {};
  sessionStorage.clear();
  localStorage.clear();
  fetched = [];
  sessionWrites = [];
  navigatedTo = [];
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(function (this: Storage, key: string, value: string) {
    if (this === sessionStorage) sessionWrites.push(`set ${key}`);
    return setItem.call(this, key, value);
  });
  vi.spyOn(Storage.prototype, 'removeItem').mockImplementation(function (this: Storage, key: string) {
    if (this === sessionStorage) sessionWrites.push(`remove ${key}`);
    return removeItem.call(this, key);
  });
  Object.defineProperty(window, 'location', {
    configurable: true,
    value: {
      origin: realLocation.origin,
      protocol: realLocation.protocol,
      host: realLocation.host,
      hostname: realLocation.hostname,
      pathname: '/en/login',
      search: '',
      hash: '',
      get href() { return `${realLocation.origin}/en/login`; },
      set href(url: string) { navigatedTo.push(url); },
      assign: (url: string) => navigatedTo.push(url),
      replace: (url: string) => navigatedTo.push(url),
    },
  });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    fetched.push({ url, body: init?.body ? JSON.parse(String(init.body)) : undefined });
    if (url.includes('/api/auth/oauth/metadata?server_id=bridge')) return new Response(JSON.stringify(BRIDGE_METADATA), { status: 200 });
    if (url.includes('/api/auth/oauth/metadata')) return new Response(JSON.stringify(METADATA), { status: 200 });
    if (url.includes('/api/auth/sso/start')) {
      return new Response(JSON.stringify({ authorize_url: 'https://mail.example.org/authorize?from=server', state: 'server-state' }), { status: 200 });
    }
    if (url.includes('/api/auth/handoff/park')) return new Response(JSON.stringify({ code: 'handoff-code' }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  useAuthStore.setState({ isAuthenticated: false, isLoading: false, error: null } as never);
  useAccountStore.setState({ accounts: [] } as never);
});

afterEach(() => {
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  nav.push.mockClear();
  useAccountStore.setState({ accounts: [] } as never);
});

const ssoButton = () => screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 });

/** The authorization request the page left for, as ordered [name, value] pairs. */
async function leftFor(): Promise<[string, string][]> {
  await waitFor(() => expect(navigatedTo).toHaveLength(1), { timeout: 10000 });
  const url = new URL(navigatedTo[0]);
  return [[`${url.origin}${url.pathname}`, ''], ...url.searchParams.entries()];
}

const pkce = (pairs: [string, string][]) => pairs.map(([name, value]) => [name, name === 'state' || name === 'code_challenge' ? '<random>' : value]);

describe('OAuth with the configured provider', () => {
  it('parks the flow, then leaves for the provider with the PKCE request', async () => {
    config.current = { oauthResource: 'https://api.example.org', oauthScopes: 'openid email offline_access' };
    render(<LoginPage />);
    fireEvent.change(document.getElementById('username')!, { target: { value: 'alice@example.org' } });
    sessionWrites = [];
    fireEvent.click(await ssoButton());
    const pairs = await leftFor();
    expect(pkce(pairs)).toEqual([
      ['https://mail.example.org/authorize', ''],
      ['response_type', 'code'],
      ['client_id', 'webmail'],
      ['redirect_uri', `${realLocation.origin}/en/auth/callback`],
      ['scope', 'openid email offline_access'],
      ['state', '<random>'],
      ['code_challenge', '<random>'],
      ['code_challenge_method', 'S256'],
      ['resource', 'https://api.example.org'],
      ['login_hint', 'alice@example.org'],
    ]);
    expect(sessionWrites).toEqual([
      'set oauth_code_verifier',
      'set oauth_state',
      'set oauth_server_url',
      'remove oauth_server_id',
      'set oauth_remember',
      'set oauth_cookie_slot',
      'remove oauth_reauthenticate_account',
    ]);
    const state = pairs.find(([name]) => name === 'state')![1];
    expect(sessionStorage.getItem('oauth_state')).toBe(state);
    expect(sessionStorage.getItem('oauth_server_url')).toBe('https://mail.example.org');
    expect(sessionStorage.getItem('oauth_remember')).toBe('true');
    expect(sessionStorage.getItem('oauth_cookie_slot')).toBe('0');
    expect(sessionStorage.getItem('oauth_code_verifier')).toMatch(/^[A-Za-z0-9_-]{43,128}$/);
  }, 30_000);

  it('asks the provider for another account when adding one, and for a fresh sign-in over that when the app wants one', async () => {
    query.value = 'mode=add-account';
    render(<LoginPage />);
    fireEvent.click(await ssoButton());
    const pairs = await leftFor();
    expect(pairs.filter(([name]) => name === 'prompt')).toEqual([['prompt', 'select_account']]);
    expect(pairs.some(([name]) => name === 'login_hint' || name === 'resource')).toBe(false);
    expect(sessionStorage.getItem('oauth_add_account_mode')).toBe('true');
  }, 30_000);

  it('signs a kept account in again on its own slot, with it as the target', async () => {
    useAccountStore.setState({ accounts: [{
      id: 'acc-9', label: 'kept', serverUrl: 'https://mail.example.org', username: 'kept@example.org', email: 'kept@example.org',
      authMode: 'oauth', cookieSlot: 4, rememberMe: true, displayName: '', avatarColor: '#000', lastLoginAt: 0,
      isConnected: false, hasError: false, isDefault: false, awaitingSignIn: true,
    }] } as never);
    query.value = 'account=acc-9';
    render(<LoginPage />);
    sessionWrites = [];
    fireEvent.click(await ssoButton());
    await leftFor();
    expect(sessionStorage.getItem('oauth_cookie_slot')).toBe('4');
    expect(sessionStorage.getItem('oauth_reauthenticate_account')).toBe('acc-9');
    expect(sessionWrites.at(-1)).toBe('set oauth_reauthenticate_account');
  }, 30_000);

  it('follows the remember-me box when it is shown', async () => {
    config.current = { rememberMeEnabled: true, loginShowRememberMe: true };
    render(<LoginPage />);
    fireEvent.click(await ssoButton());
    await leftFor();
    expect(sessionStorage.getItem('oauth_remember')).toBe('false');
  }, 30_000);
});

describe('OAuth with a server entry\'s own client', () => {
  const servers = [
    { id: 'main', label: 'Main', url: 'https://mail.example.org' },
    { id: 'bridge', label: 'Bridge', url: 'https://bridge.example.org', oauth: { clientId: 'bridge-client', buttonLabel: 'Sign in with Bridge' } },
  ];

  it('looks the entry\'s provider up, parks its id and leaves with its client and no resource', async () => {
    config.current = { oauthEnabled: false, jmapServers: servers, oauthResource: 'https://api.example.org' };
    render(<LoginPage />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sign in with Bridge' }, { timeout: 10000 }));
    const pairs = await leftFor();
    expect(pkce(pairs)).toEqual([
      ['https://accounts.example.com/o/oauth2/auth', ''],
      ['response_type', 'code'],
      ['client_id', 'bridge-client'],
      ['redirect_uri', `${realLocation.origin}/en/auth/callback`],
      ['scope', 'openid email profile'],
      ['state', '<random>'],
      ['code_challenge', '<random>'],
      ['code_challenge_method', 'S256'],
    ]);
    expect(fetched.some(({ url }) => url.includes('/api/auth/oauth/metadata?server_id=bridge'))).toBe(true);
    expect(sessionStorage.getItem('oauth_server_id')).toBe('bridge');
    expect(sessionStorage.getItem('oauth_server_url')).toBe('https://bridge.example.org');
  }, 30_000);
});

describe('server-side SSO for the mobile app', () => {
  it('parks the hand-off, then asks the server to start and leaves for its URL', async () => {
    query.value = `mobile_redirect_uri=${encodeURIComponent('bulwarkmobile://auth/callback')}&mobile_state=app-state&mobile_code_challenge=${CHALLENGE}`;
    render(<LoginPage />);
    sessionWrites = [];
    fireEvent.click(await ssoButton());
    await waitFor(() => expect(navigatedTo).toEqual(['https://mail.example.org/authorize?from=server']), { timeout: 10000 });
    expect(sessionWrites.filter((write) => !write.startsWith('remove '))).toEqual(['set mobile_redirect_uri', 'set mobile_state']);
    const start = fetched.find(({ url }) => url.includes('/api/auth/sso/start'))!;
    expect(start.body).toEqual({
      redirect_uri: `${realLocation.origin}/en/auth/callback`,
      locale: 'en',
      remember: true,
      mobile_redirect_uri: 'bulwarkmobile://auth/callback',
      mobile_state: 'app-state',
      mobile_code_challenge: CHALLENGE,
    });
  }, 30_000);

  it.each([
    ['refused', async () => new Response('{}', { status: 500 }), 'error.server_error'],
    ['cut off', async () => { throw new TypeError('Failed to fetch'); }, 'error.connection_failed'],
  ])('a start that is %s says so, stays on the page and lets the button be pressed again', async (_what, answer, message) => {
    query.value = `mobile_redirect_uri=${encodeURIComponent('bulwarkmobile://auth/callback')}&mobile_state=app-state`;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('/api/auth/oauth/metadata')) return new Response(JSON.stringify(METADATA), { status: 200 });
      if (url.includes('/api/auth/sso/start')) return answer();
      return new Response('{}', { status: 200 });
    }));
    render(<LoginPage />);
    fireEvent.click(await ssoButton());
    expect(await screen.findByTestId('login-error')).toHaveTextContent(message);
    expect(screen.getByRole('button', { name: /sign_in_sso/ })).not.toBeDisabled();
    expect(navigatedTo).toEqual([]);
  }, 30_000);
});

describe('password sign-in for the mobile app', () => {
  it('asks before it hands the sign-in to the app, and never opens the mailbox', async () => {
    query.value = `mobile_redirect_uri=${encodeURIComponent('bulwarkmobile://auth/callback')}&mobile_state=app-state`;
    config.current = { oauthEnabled: false };
    const login = vi.fn(async () => {
      useAuthStore.setState({ isAuthenticated: true });
      return true;
    });
    useAuthStore.setState({ login } as never);
    render(<LoginPage />);
    await waitFor(() => expect(document.getElementById('username')).toBeTruthy(), { timeout: 10000 });
    fireEvent.change(document.getElementById('username')!, { target: { value: 'gina@example.org' } });
    fireEvent.change(document.getElementById('password')!, { target: { value: FAKE_PASSWORD } });
    fireEvent.click(screen.getByTestId('login-submit'));
    await waitFor(() => expect(login).toHaveBeenCalledTimes(1));
    expect(await screen.findByText('mobile_handoff.title', {}, { timeout: 10000 })).toBeInTheDocument();
    expect(nav.push).not.toHaveBeenCalled();
    expect(navigatedTo).toEqual([]);
    // Nothing about the sign-in is parked in the tab for the app.
    expect(sessionWrites.some((write) => write.startsWith('set mobile_'))).toBe(false);
  }, 30_000);
});

describe('automatic SSO', () => {
  it('starts the server-side sign-in on its own with OAUTH_ONLY and AUTO_SSO', async () => {
    config.current = { oauthOnly: true, autoSsoEnabled: true };
    render(<LoginPage />);
    await waitFor(() => expect(navigatedTo).toEqual(['https://mail.example.org/authorize?from=server']), { timeout: 10000 });
    const start = fetched.find(({ url }) => url.includes('/api/auth/sso/start'))!;
    expect(start.body).toEqual({ redirect_uri: `${realLocation.origin}/en/auth/callback`, locale: 'en', remember: true });
  }, 30_000);

  it('drops what an abandoned sign-in parked in the tab, so the answer is taken for this one', async () => {
    sessionStorage.setItem('oauth_state', 'abandoned');
    sessionStorage.setItem('oauth_code_verifier', 'abandoned');
    sessionStorage.setItem('mobile_redirect_uri', 'bulwarkmobile://auth/callback');
    sessionStorage.setItem('mobile_state', 'abandoned');
    config.current = { oauthOnly: true, autoSsoEnabled: true };
    render(<LoginPage />);
    await waitFor(() => expect(navigatedTo).toHaveLength(1), { timeout: 10000 });
    for (const key of ['oauth_state', 'oauth_code_verifier', 'mobile_redirect_uri', 'mobile_state']) {
      expect(sessionStorage.getItem(key)).toBeNull();
    }
  }, 30_000);

  it('does not start after the provider sent the browser back with an error', async () => {
    config.current = { oauthOnly: true, autoSsoEnabled: true };
    query.value = 'sso_error=access_denied';
    render(<LoginPage />);
    await ssoButton();
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(fetched.some(({ url }) => url.includes('/api/auth/sso/start'))).toBe(false);
  }, 30_000);
});
