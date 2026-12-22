import React from 'react';
import { act, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// #1819: automatic SSO went quiet in a tab for good after one round trip, and
// after a sign-out that left through an outside page.

const search = vi.hoisted(() => ({ current: '' }));
const servers = vi.hoisted(() => ({ current: [] as unknown[] }));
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
vi.mock('@/hooks/use-config', () => ({
  useConfig: () => ({
    appName: 'Webmail',
    isLoading: false,
    error: null,
    jmapServerUrl: 'https://mail.example.org',
    jmapServers: servers.current,
    oauthEnabled: true,
    oauthOnly: true,
    oauthClientId: 'webmail',
    autoSsoEnabled: true,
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

const startedSso = () => fetched.some((url) => url.includes('/api/auth/sso/start'));
const ssoButton = () => screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 });

/**
 * The page has its provider's metadata and made up its mind: a start would
 * have turned the button into its loading state at once.
 */
async function settled() {
  const button = await ssoButton();
  await act(async () => {});
  expect(button).not.toBeDisabled();
}

describe('automatic SSO in a tab that used it before', () => {
  it('starts again after an earlier round trip in the same tab', async () => {
    sessionStorage.setItem('sso_attempted', String(Date.now() - 60_000));
    render(<LoginPage />);
    await waitFor(() => expect(startedSso()).toBe(true), { timeout: 10000 });
  });

  it('stays on the page when the last attempt was a moment ago, so it cannot loop', async () => {
    sessionStorage.setItem('sso_attempted', String(Date.now() - 1_000));
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
  });

  it('stays on the page right after a sign-out', async () => {
    sessionStorage.setItem('signed_out', String(Date.now() - 5_000));
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
  });

  it('starts on a visit long after a sign-out that left through another site', async () => {
    sessionStorage.setItem('signed_out', String(Date.now() - 30 * 60_000));
    render(<LoginPage />);
    await waitFor(() => expect(startedSso()).toBe(true), { timeout: 10000 });
  });
});

// #2273: /api/config gives a host bound to a server that server as its only one.
describe('automatic SSO on a host bound to one of several servers', () => {
  const ORG1 = { id: 'org1', label: 'Org 1', url: 'https://jmap.org1.example', domains: [] };
  const ORG2 = { id: 'org2', label: 'Org 2', url: 'https://jmap.org2.example', domains: [] };

  it('goes to that server without a click', async () => {
    servers.current = [ORG2];
    render(<LoginPage />);
    await waitFor(() => expect(startedSso()).toBe(true), { timeout: 10000 });
    expect(fetched.some((url) => url.includes('metadata?server_id=org2'))).toBe(true);
  });

  it('leaves a host with the whole list on the picker (#799)', async () => {
    servers.current = [ORG1, ORG2];
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
    expect(screen.getByLabelText('jmap_server_label')).toBeInTheDocument();
  });

  it.each([
    ['after a failed sign-in', 'sso_error=access_denied', {}],
    ['with a second account being added', 'mode=add-account', {}],
    ['after a sign-out', '', { signed_out: 5_000 }],
    ['right after the last attempt', '', { sso_attempted: 1_000 }],
  ])('stays on the page %s, with that server only', async (_, query, notes) => {
    servers.current = [ORG2];
    search.current = query;
    for (const [key, age] of Object.entries(notes)) sessionStorage.setItem(key, String(Date.now() - age));
    render(<LoginPage />);
    await settled();
    expect(startedSso()).toBe(false);
    expect(screen.queryByLabelText('jmap_server_label')).toBeNull();
  });
});
