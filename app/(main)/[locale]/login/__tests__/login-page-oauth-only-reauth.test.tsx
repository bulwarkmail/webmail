import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #1934: with OAUTH_ONLY there is no password form, so "Sign in again" on a
// kept account only filled in a form nobody could see, and nothing happened.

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
    jmapServerUrl: 'https://mail.example.org',
    jmapServers: [],
    oauthEnabled: true,
    oauthOnly: true,
    oauthClientId: 'webmail',
    oauthPasswordFallbackEnabled: true,
    autoSsoEnabled: false,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');
const { useAccountStore } = await import('@/stores/account-store');

const METADATA = {
  issuer: 'https://mail.example.org',
  authorization_endpoint: 'https://mail.example.org/authorize',
  token_endpoint: 'https://mail.example.org/token',
};

const kept = {
  id: 'sam@example.org@mail.example.org', label: 'sam@example.org', serverUrl: 'https://mail.example.org',
  username: 'sam@example.org', email: 'sam@example.org', authMode: 'oauth', cookieSlot: 3, rememberMe: true,
  displayName: '', avatarColor: '#000', lastLoginAt: 0, isConnected: false, hasError: false, isDefault: false,
  awaitingSignIn: true,
};

beforeEach(() => {
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/auth/oauth/metadata')) return new Response(JSON.stringify(METADATA), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  useAuthStore.setState({ isAuthenticated: false } as never);
  useAccountStore.setState({ accounts: [] } as never);
});

describe('"Sign in again" with OAUTH_ONLY', () => {
  it('returns a kept password account to the password form', async () => {
    const basic = {
      ...kept,
      id: 'pat@example.org@mail.example.org',
      label: 'pat@example.org',
      username: 'pat@example.org',
      email: 'pat@example.org',
      authMode: 'basic',
    };
    useAccountStore.setState({ accounts: [basic] } as never);
    useAuthStore.setState({ isAuthenticated: false, activeAccountId: null } as never);
    render(<LoginPage />);
    await screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 });

    const list = await screen.findByTestId('pending-accounts');
    fireEvent.click(list.querySelector('[data-testid="pending-account-sign-in"]')!);

    await waitFor(() => expect(document.getElementById('password')).not.toBeNull(), { timeout: 10000 });
    expect((document.getElementById('username') as HTMLInputElement).value).toBe('pat@example.org');
    await waitFor(() => expect(document.activeElement?.id).toBe('password'));
    // The password account never goes near the provider.
    expect(sessionStorage.getItem('oauth_state')).toBeNull();
    expect(sessionStorage.getItem('oauth_reauthenticate_account')).toBeNull();
  }, 30_000);

  it('starts SSO for the kept account', async () => {
    useAccountStore.setState({ accounts: [kept] } as never);
    useAuthStore.setState({ isAuthenticated: false, activeAccountId: null } as never);
    render(<LoginPage />);
    await screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 });
    expect(sessionStorage.getItem('oauth_state')).toBeNull();

    const list = await screen.findByTestId('pending-accounts');
    fireEvent.click(list.querySelector('[data-testid="pending-account-sign-in"]')!);

    await waitFor(() => expect(sessionStorage.getItem('oauth_reauthenticate_account')).toBe(kept.id), { timeout: 10000 });
    expect(sessionStorage.getItem('oauth_state')).not.toBeNull();
    expect(sessionStorage.getItem('oauth_cookie_slot')).toBe('3');
    expect(sessionStorage.getItem('oauth_server_url')).toBe(kept.serverUrl);
  }, 30_000);
});
