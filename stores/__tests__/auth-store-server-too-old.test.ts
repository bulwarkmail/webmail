import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';
import { JMAPClient } from '@/lib/jmap/client';
import { STALWART_TOO_OLD } from '@/lib/jmap/core/server-floor';
import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '../auth-store';
import { useAccountStore } from '../account-store';
import { useEmailStore } from '../email-store';

// A Stalwart older than Bulwark supports is told apart when the session
// loads (connect) or, for a sign-in with a code, when its login refuses the
// request. Every way to sign in ends on the same `server_too_old` error, not
// on a failed token exchange or a refused OAuth client.

const SERVER = 'https://mail.example.com';
const TOKENS = { access_token: 'a@example.com', expires_in: 3600, remember: true };

let totpAnswer: { status: number; body: unknown };

beforeEach(() => {
  vi.restoreAllMocks();
  sessionStorage.clear();
  localStorage.clear();
  window.history.pushState({}, '', '/en/login');
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, isLoading: false, error: null, serverUrl: null, username: null, client: null, activeAccountId: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.spyOn(JMAPClient.prototype, 'connect').mockRejectedValue(new Error(STALWART_TOO_OLD));
  totpAnswer = { status: 409, body: { error: 'server_too_old' } };
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
    const url = String(input);
    if (url.includes('/api/config')) return Response.json(createConfig());
    if (url.includes('/api/auth/totp-token-exchange')) return Response.json(totpAnswer.body, { status: totpAnswer.status });
    if (url.startsWith('/api/auth/token') || url === '/api/auth/sso/complete') return Response.json(TOKENS);
    if (url.includes('/api/auth/desktop-handoff/redeem')) return Response.json({ flow: 'tokens', server_url: SERVER, ...TOKENS });
    if (url.includes('/api/auth/handoff/web-app')) return Response.json({ server_url: SERVER, ...TOKENS });
    return Response.json({});
  }));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

const error = () => useAuthStore.getState().error;

describe('signing in to a Stalwart older than 1.0.3', () => {
  it('names it after an OAuth sign-in', async () => {
    expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'code', 'verifier', `${SERVER}/callback`)).toBe(false);
    expect(error()).toBe('server_too_old');
  });

  it('names it after a server-side SSO sign-in', async () => {
    expect(await useAuthStore.getState().loginWithServerSso('code', 'state')).toBe(false);
    expect(error()).toBe('server_too_old');
  });

  it('names it after the desktop hand-off', async () => {
    const options = { remember: true, rememberPassword: true, allowedServers: null, customServersAllowed: true };
    expect(await useAuthStore.getState().loginWithDesktopHandoff('c', 'v', options)).toBe('failed');
    expect(error()).toBe('server_too_old');
  });

  it('names it after the web-app hand-off, in the outcome too', async () => {
    expect(await useAuthStore.getState().loginWithWebAppHandoff('state', '123456', 'verifier')).toEqual({ kind: 'failed', reason: 'server_too_old' });
    expect(error()).toBe('server_too_old');
  });

  it('names it after a sign-in with a code that the server refused as too old', async () => {
    expect(await useAuthStore.getState().login(SERVER, 'a@example.com', 'pw', '123456', false)).toBe(false);
    expect(error()).toBe('server_too_old');
  });
});
