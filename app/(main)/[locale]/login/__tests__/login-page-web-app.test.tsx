import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'crypto';

const push = vi.fn();
vi.mock('next/navigation', () => ({
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
}));
vi.mock('@/i18n/navigation', () => ({
  useRouter: () => ({ push, replace: vi.fn(), prefetch: vi.fn() }),
  usePathname: () => '/login',
  Link: ({ children }: { children: React.ReactNode }) => children,
}));
const config = vi.hoisted(() => ({ autoSsoEnabled: false }));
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
    autoSsoEnabled: config.autoSsoEnabled,
  }),
}));

const { default: LoginPage } = await import('../page');
const { useAuthStore } = await import('@/stores/auth-store');

const METADATA = {
  issuer: 'https://mail.example.org',
  authorization_endpoint: 'https://mail.example.org/authorize',
  token_endpoint: 'https://mail.example.org/token',
};
const STATE = `wa.${'D'.repeat(43)}`;

let startBodies: Record<string, unknown>[];
const loginWithWebAppHandoff = vi.fn();

function homeScreenApp(on: boolean) {
  Object.defineProperty(window.navigator, 'standalone', { value: on ? true : undefined, configurable: true });
}

beforeEach(() => {
  startBodies = [];
  push.mockClear();
  sessionStorage.clear();
  localStorage.clear();
  config.autoSsoEnabled = false;
  homeScreenApp(true);
  loginWithWebAppHandoff.mockReset();
  useAuthStore.setState({ loginWithWebAppHandoff, isAuthenticated: false });
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/auth/oauth/metadata')) return new Response(JSON.stringify(METADATA), { status: 200 });
    if (url.includes('/api/auth/sso/start')) {
      startBodies.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ authorize_url: 'about:blank#sso', state: STATE }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
  homeScreenApp(false);
});

const ssoButton = () => screen.findByRole('button', { name: /sign_in_sso/ }, { timeout: 10000 });
const waitForCode = (verifier = 'v'.repeat(43)) =>
  localStorage.setItem('web_app_sign_in', JSON.stringify({ state: STATE, verifier, expiresAt: Date.now() + 60_000 }));

async function typeCode(code: string) {
  fireEvent.change(await screen.findByTestId('web-app-code-input', {}, { timeout: 10000 }), { target: { value: code } });
  fireEvent.click(screen.getByTestId('web-app-code-continue'));
}

describe('SSO in an iPhone home screen app', () => {
  it('starts a sign-in only this app can finish, then asks for the code from the browser', async () => {
    render(<LoginPage />);
    fireEvent.click(await ssoButton());
    await screen.findByTestId('web-app-code-entry', {}, { timeout: 10000 });
    expect(startBodies).toHaveLength(1);
    const saved = JSON.parse(localStorage.getItem('web_app_sign_in')!);
    expect(saved.state).toBe(STATE);
    expect(startBodies[0].web_app_code_challenge).toBe(createHash('sha256').update(saved.verifier, 'ascii').digest('base64url'));
  }, 30_000);

  it('asks for the code again when the user comes back to the app, instead of starting over', async () => {
    config.autoSsoEnabled = true;
    waitForCode();
    render(<LoginPage />);
    await screen.findByTestId('web-app-code-entry', {}, { timeout: 10000 });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(startBodies).toHaveLength(0);
  }, 30_000);

  it('signs in with the code and opens the mailbox', async () => {
    waitForCode('w'.repeat(43));
    loginWithWebAppHandoff.mockImplementation(async () => {
      useAuthStore.setState({ isAuthenticated: true });
      return { kind: 'ok' };
    });
    render(<LoginPage />);
    await typeCode('042917');
    await waitFor(() => expect(push).toHaveBeenCalledWith('/'));
    expect(loginWithWebAppHandoff).toHaveBeenCalledWith(STATE, '042917', 'w'.repeat(43));
    expect(localStorage.getItem('web_app_sign_in')).toBeNull();
    expect(push).toHaveBeenCalledTimes(1);
  }, 30_000);

  it('opens the page the user was sent to sign in from', async () => {
    waitForCode();
    sessionStorage.setItem('redirect_after_login', '/en/mail/folder/archive');
    loginWithWebAppHandoff.mockImplementation(async () => {
      useAuthStore.setState({ isAuthenticated: true });
      return { kind: 'ok' };
    });
    render(<LoginPage />);
    await typeCode('042917');
    await waitFor(() => expect(push).toHaveBeenCalledWith('/en/mail/folder/archive'));
  }, 30_000);

  it('says how many tries are left after a wrong code', async () => {
    waitForCode();
    loginWithWebAppHandoff.mockResolvedValue({ kind: 'wrong_code', triesLeft: 2 });
    render(<LoginPage />);
    await typeCode('111111');
    expect(await screen.findByTestId('web-app-code-problem')).toHaveTextContent('wrong_code');
    expect(localStorage.getItem('web_app_sign_in')).not.toBeNull();
    expect(push).not.toHaveBeenCalled();
  }, 30_000);

  it('offers to start again once the sign-in has expired', async () => {
    waitForCode();
    loginWithWebAppHandoff.mockResolvedValue({ kind: 'expired' });
    render(<LoginPage />);
    await typeCode('111111');
    await screen.findByTestId('web-app-code-problem');
    expect(screen.queryByTestId('web-app-code-continue')).toBeNull();
    expect(localStorage.getItem('web_app_sign_in')).toBeNull();
    fireEvent.click(screen.getByTestId('web-app-code-cancel'));
    expect(await ssoButton()).toBeInTheDocument();
  }, 30_000);

  it('goes back to the sign-in page on cancel and forgets the sign-in', async () => {
    waitForCode();
    render(<LoginPage />);
    fireEvent.click(await screen.findByTestId('web-app-code-cancel', {}, { timeout: 10000 }));
    expect(await ssoButton()).toBeInTheDocument();
    expect(localStorage.getItem('web_app_sign_in')).toBeNull();
  }, 30_000);
});

describe('SSO in a browser tab', () => {
  it('signs in as before, without a code', async () => {
    homeScreenApp(false);
    waitForCode();
    render(<LoginPage />);
    fireEvent.click(await ssoButton());
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(screen.queryByTestId('web-app-code-entry')).toBeNull();
    expect(startBodies.every((body) => !('web_app_code_challenge' in body))).toBe(true);
  }, 30_000);
});
