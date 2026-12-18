import React from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Lite on Stalwart has no API routes: a provider sign-in is the browser's
// own PKCE flow. What it parks, in which order, and the request it leaves with.

vi.stubEnv('NEXT_PUBLIC_BULWARK_LITE', '1');
vi.stubEnv('NEXT_PUBLIC_LITE_TARGET', 'stalwart');

vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.com',
    jmapServers: [],
    oauthEnabled: false,
    oauthOnly: false,
    autoSsoEnabled: false,
  }),
}));

const { default: LoginPage } = await import('../page');

const PROVIDER = {
  issuer: 'https://id.example.org',
  authorization_endpoint: 'https://id.example.org/authorize',
  token_endpoint: 'https://id.example.org/token',
  scopes_supported: ['openid', 'offline_access'],
};

const OWN = {
  issuer: 'https://mail.example.com',
  authorization_endpoint: 'https://mail.example.com/login',
  token_endpoint: 'https://mail.example.com/auth/token',
};

let fetched: string[];
let sessionWrites: string[];
let navigatedTo: string[];
const setItem = Storage.prototype.setItem;
const removeItem = Storage.prototype.removeItem;
const realLocation = window.location;

beforeEach(() => {
  fetched = [];
  sessionWrites = [];
  navigatedTo = [];
  sessionStorage.clear();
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
      pathname: '/login',
      search: '',
      hash: '',
      get href() { return `${realLocation.origin}/login`; },
      set href(url: string) { navigatedTo.push(url); },
    },
  });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes('/api/discover/')) return new Response(JSON.stringify(PROVIDER), { status: 200, headers: { 'Content-Type': 'application/json' } });
    // Stalwart's own metadata, which tells its own sign-in from an outside one.
    if (url.startsWith('https://mail.example.com/.well-known/')) return new Response(JSON.stringify(OWN), { status: 200, headers: { 'Content-Type': 'application/json' } });
    return new Response('not found', { status: 404 });
  }));
});

afterEach(() => {
  vi.useRealTimers();
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

afterAll(() => {
  vi.unstubAllEnvs();
});

describe('Lite: an account at an outside provider', () => {
  it('turns the form into the SSO button, parks the flow and leaves with the PKCE request', async () => {
    // Only the page's 600 ms pause in typing runs on fake time.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    render(<LoginPage />);
    fireEvent.change(document.getElementById('username')!, { target: { value: 'hana@example.com' } });
    await act(() => vi.advanceTimersByTimeAsync(600));
    const submit = screen.getByTestId('login-submit');
    await vi.waitFor(() => expect(submit).toHaveTextContent('sign_in_sso'));
    sessionWrites = [];
    fireEvent.click(submit);
    await vi.waitFor(() => expect(navigatedTo).toHaveLength(1));
    const url = new URL(navigatedTo[0]);
    expect(`${url.origin}${url.pathname}`).toBe('https://id.example.org/authorize');
    expect([...url.searchParams.keys()]).toEqual([
      'response_type', 'client_id', 'redirect_uri', 'scope', 'state', 'code_challenge', 'code_challenge_method', 'login_hint',
    ]);
    expect(url.searchParams.get('login_hint')).toBe('hana@example.com');
    expect(url.searchParams.get('state')).toBe(sessionStorage.getItem('oauth_state'));
    expect(sessionWrites).toEqual([
      'set oauth_code_verifier',
      'set oauth_state',
      'set oauth_server_url',
      'remove oauth_server_id',
      'set oauth_cookie_slot',
      'remove oauth_reauthenticate_account',
      'set oauth_lite_flow',
    ]);
    expect(sessionStorage.getItem('oauth_server_url')).toBe('https://mail.example.com');
    // Nothing went to this page's own origin: Lite has no API routes.
    expect(fetched.every((u) => u.startsWith('https://mail.example.com/'))).toBe(true);
  });
});
