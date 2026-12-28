import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// The callback page said "token exchange failed" for every sign-in the
// store refused, also for a server too old for Bulwark.

const router = { push: vi.fn(), replace: vi.fn() };
let query = '';

vi.mock('next/navigation', () => ({
  useRouter: () => router,
  useParams: () => ({ locale: 'en' }),
  useSearchParams: () => new URLSearchParams(query),
}));
vi.mock('@/hooks/use-config', () => ({ useConfig: () => ({ appName: 'Bulwark' }) }));

const authState: Record<string, unknown> = {};
vi.mock('@/stores/auth-store', () => {
  const useAuthStore = Object.assign(() => authState, { getState: () => authState });
  return { useAuthStore };
});

const { default: OAuthCallbackPage } = await import('../page');

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  query = 'code=abc&state=sso-state';
  Object.assign(authState, {
    isAuthenticated: false,
    error: null,
    loginWithOAuth: vi.fn(),
    loginWithWebAppHandoff: vi.fn(),
    loginWithServerSso: vi.fn(async () => {
      authState.error = refusal;
      return false;
    }),
  });
});

let refusal = 'server_too_old';

describe('the SSO return from a server the store refused', () => {
  it.each(['server_too_old', 'other_account', 'name_in_use', 'not_waiting', 'account_limit'])('names the reason when it is %s', async (reason) => {
    refusal = reason;
    render(<OAuthCallbackPage />);
    expect(await screen.findByText(`error.${reason}`)).toBeTruthy();
    expect(screen.queryByText('oauth_error.token_exchange_failed')).toBeNull();
  });

  it('keeps the failed exchange for anything else', async () => {
    refusal = 'generic';
    render(<OAuthCallbackPage />);
    expect(await screen.findByText('oauth_error.token_exchange_failed')).toBeTruthy();
  });
});
