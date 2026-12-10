import React from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// "Sign in with SSO" on the admin sign-in page leads to the login page with
// ?sso=1, which starts the provider sign-in the button would, so the admin
// doesn't have to press a second button on a second page.

const search = vi.hoisted(() => ({ current: '' }));
vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(search.current),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
const servers = vi.hoisted(() => ({ current: [] as unknown[] }));
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.org',
    jmapServers: servers.current,
    oauthEnabled: true,
    oauthOnly: false,
    oauthClientId: 'webmail',
    autoSsoEnabled: false,
  }),
}));

const { default: LoginPage } = await import('../page');

const METADATA = {
  issuer: 'https://mail.example.org',
  authorization_endpoint: 'https://mail.example.org/authorize',
  token_endpoint: 'https://mail.example.org/token',
};

let fetched: string[];

beforeEach(() => {
  fetched = [];
  search.current = '';
  servers.current = [];
  sessionStorage.clear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    fetched.push(url);
    if (url.includes('/api/auth/oauth/metadata')) return new Response(JSON.stringify(METADATA), { status: 200 });
    if (url.includes('/api/auth/sso/start')) return new Response(JSON.stringify({ authorize_url: 'about:blank#sso' }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

/** The provider sign-in began: through the server, or in the browser with a PKCE state of its own. */
const startedSso = () => fetched.some((url) => url.includes('/api/auth/sso/start')) || sessionStorage.getItem('oauth_state') !== null;
const ssoButton = () => screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 });

/** The page has its provider's metadata, and had time to start if it would. */
async function settled() {
  await ssoButton();
  await waitFor(() => expect(fetched.some((url) => url.includes('/api/auth/oauth/metadata'))).toBe(true), { timeout: 10000 });
  await new Promise((resolve) => setTimeout(resolve, 500));
}

describe('the login page asked to start SSO (?sso=1)', () => {
  it('starts the provider sign-in without a click', async () => {
    search.current = 'sso=1';
    render(<LoginPage />);
    await waitFor(() => expect(startedSso()).toBe(true), { timeout: 10000 });
  }, 30_000);

  it('waits for the button on a plain visit (control)', async () => {
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
  }, 30_000);

  it('stays on the page when the last attempt was a moment ago, so a failed one cannot loop', async () => {
    search.current = 'sso=1';
    sessionStorage.setItem('sso_attempted', String(Date.now() - 1_000));
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
  }, 30_000);

  it('stays on the page when the provider sent the browser back with an error', async () => {
    search.current = 'sso=1&sso_error=access_denied';
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
  }, 30_000);
});
