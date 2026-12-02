import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const router = { push: vi.fn(), replace: vi.fn() };
let query = '';

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(query),
}));
vi.mock('next-intl', () => {
  const t = (key: string, values?: Record<string, unknown>) => (values ? `${key} ${JSON.stringify(values)}` : key);
  return { useTranslations: () => t, useLocale: () => 'en' };
});
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Bulwark' }) }));

const apiFetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ web_app_code: '042917' }), { status: 200 }));
vi.mock('@/lib/browser-navigation', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/browser-navigation')>()),
  apiFetch: (url: string, init?: RequestInit) => apiFetch(url, init),
}));

const loginWithServerSso = vi.fn(async () => true);
const loginWithWebAppHandoff = vi.fn(async () => ({ kind: 'ok' as const }));
const authState = { isAuthenticated: false, loginWithOAuth: vi.fn(), loginWithServerSso, loginWithWebAppHandoff };
vi.mock('@/stores/auth-store', () => {
  const useAuthStore = Object.assign(() => authState, { getState: () => authState });
  return { useAuthStore };
});

const { default: OAuthCallbackPage } = await import('../page');

const STATE = `wa.${'B'.repeat(43)}`;

beforeEach(() => {
  router.push.mockClear();
  router.replace.mockClear();
  apiFetch.mockClear();
  loginWithServerSso.mockClear();
  loginWithWebAppHandoff.mockClear();
  sessionStorage.clear();
  localStorage.clear();
  query = `code=abc&state=${STATE}`;
});

describe('the SSO return of a sign-in an installed web app started', () => {
  it('shows the browser the code to type into the app, and signs the browser in nowhere', async () => {
    render(<OAuthCallbackPage />);
    expect(await screen.findByTestId('web-app-code')).toHaveTextContent('042917');
    expect(screen.getByText(/display_title/)).toHaveTextContent('Bulwark');
    // Whoever sees the code may not have started the sign-in: it says not to give it away.
    expect(screen.getByTestId('web-app-code-warning')).toHaveTextContent(/display_warning/);
    expect(JSON.parse(String(apiFetch.mock.calls[0][1]?.body))).toEqual({ code: 'abc', state: STATE });
    expect(loginWithServerSso).not.toHaveBeenCalled();
    expect(loginWithWebAppHandoff).not.toHaveBeenCalled();
    expect(router.replace).not.toHaveBeenCalled();
  });

  it('signs the app in by itself when the provider sent the user back into it', async () => {
    localStorage.setItem('web_app_sign_in', JSON.stringify({ state: STATE, verifier: 'v'.repeat(43), expiresAt: Date.now() + 60_000 }));
    render(<OAuthCallbackPage />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/en'));
    expect(loginWithWebAppHandoff).toHaveBeenCalledWith(STATE, '042917', 'v'.repeat(43));
    expect(localStorage.getItem('web_app_sign_in')).toBeNull();
    expect(screen.queryByTestId('web-app-code')).toBeNull();
  });

  it('opens the page the user was sent to sign in from', async () => {
    localStorage.setItem('web_app_sign_in', JSON.stringify({ state: STATE, verifier: 'v'.repeat(43), expiresAt: Date.now() + 60_000 }));
    sessionStorage.setItem('redirect_after_login', '/en/mail/folder/archive');
    render(<OAuthCallbackPage />);
    await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/en/mail/folder/archive'));
  });

  it('shows the code when the app waits for another sign-in', async () => {
    localStorage.setItem('web_app_sign_in', JSON.stringify({ state: `wa.${'C'.repeat(43)}`, verifier: 'v'.repeat(43), expiresAt: Date.now() + 60_000 }));
    render(<OAuthCallbackPage />);
    expect(await screen.findByTestId('web-app-code')).toHaveTextContent('042917');
    expect(loginWithWebAppHandoff).not.toHaveBeenCalled();
  });

  it('says the sign-in failed when the server has nothing for it', async () => {
    apiFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error: 'No pending SSO session' }), { status: 400 }));
    render(<OAuthCallbackPage />);
    expect(await screen.findByText('oauth_error.token_exchange_failed')).toBeInTheDocument();
    expect(screen.queryByTestId('web-app-code')).toBeNull();
  });

  it('leaves an ordinary SSO return as it was', async () => {
    query = 'code=abc&state=plain-state';
    render(<OAuthCallbackPage />);
    await waitFor(() => expect(loginWithServerSso).toHaveBeenCalledWith('abc', 'plain-state', undefined));
    expect(screen.queryByTestId('web-app-code')).toBeNull();
  });
});
