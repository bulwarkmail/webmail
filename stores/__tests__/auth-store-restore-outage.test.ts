import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A reload during a server outage must keep a remembered account. Only a real
// rejection may clear its saved credentials and require sign-in. (#1167)
const connectError = vi.hoisted(() => ({ current: null as (() => Error) | null }));

vi.mock('@/lib/jmap/client', async () => {
  const { JMAPClient } = await import('./helpers/login-client');
  class Client extends JMAPClient {
    async connect() { if (connectError.current) throw connectError.current(); }
  }
  return { JMAPClient: Client };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { LoginTurnedAwayError, RequestTimeoutError } from '@/lib/jmap/core/errors';
import { SESSION_TOO_OLD } from '@/lib/session-policy/constants';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';

const account = {
  id: 'bob@x.test@mail.x.test', label: 'Bob', serverUrl: 'https://mail.x.test', username: 'bob@x.test', authMode: 'basic' as const,
  rememberMe: true, cookieSlot: 0, displayName: 'Bob', email: 'bob@x.test', isConnected: false, hasError: false,
  lastLoginAt: 1, avatarColor: '#000000', isDefault: true,
};
const fetchMock = vi.fn(async (input: unknown, _init?: RequestInit) => {
  const url = String(input);
  if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
  return new Response('{}', { status: 200 });
});

function credentialsCleared() {
  return fetchMock.mock.calls.some(([input, init]) => String(input).includes('/api/auth/session') && init?.method === 'DELETE');
}

beforeAll(() => {
  vi.stubGlobal('fetch', fetchMock);
});

beforeEach(() => {
  fetchMock.mockClear();
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  useAccountStore.setState({ accounts: [account] as never, activeAccountId: account.id, defaultAccountId: account.id });
});

it.each([
  ['a request timeout', () => new RequestTimeoutError(30_000)],
  ['a CORS_ERROR from a failed fetch', () => new Error('CORS_ERROR')],
  ['a network TypeError', () => new TypeError('Failed to fetch')],
  ['a 502 from the session endpoint', () => new Error('Failed to get session: 502')],
  // Traefik answers so while the server behind it restarts.
  ['a 404 from the session endpoint', () => new Error('Failed to get session: 404')],
  ['a 403 of a proxy', () => new Error('Failed to get session: 403')],
  ['a page instead of the session', () => new SyntaxError('Unexpected token <')],
  ['an answer broken off', () => new DOMException('The operation was aborted.', 'AbortError')],
])('keeps the account through %s', async (_label, error) => {
  connectError.current = error;
  await useAuthStore.getState().checkAuth();
  expect(useAccountStore.getState().getAccountById(account.id)).toMatchObject({ hasError: true, errorMessage: 'Server unreachable' });
  expect(credentialsCleared()).toBe(false);
});

const page = (status: number) => new Response('<html>404 page not found</html>', { status });
const says = (status: number, error: string) => new Response(JSON.stringify({ error }), { status });
/** The web server's answer to the request for the slot's session or token. */
function slotAnswers(answer: (slot: number) => Response | null) {
  const usual = fetchMock.getMockImplementation()!;
  fetchMock.mockImplementation(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const slot = /\/api\/auth\/(?:session|token)\?slot=(\d)/.exec(url);
    return (slot && init?.method === 'PUT' && answer(Number(slot[1]))) || usual(input, init);
  });
  return () => { fetchMock.mockImplementation(usual); };
}
const tokensCleared = () => fetchMock.mock.calls.some(([input, init]) => String(input).includes('/api/auth/token') && init?.method === 'DELETE');

describe.each(['basic', 'oauth'] as const)('the web server at a reload, %s', (authMode) => {
  beforeEach(() => {
    connectError.current = null;
    useAccountStore.setState({ accounts: [{ ...account, authMode }] as never });
  });

  it.each([
    ['404 page', () => page(404)], ['403 page', () => page(403)], ['408 page', () => page(408)], ['401 page of a proxy', () => page(401)],
    ['page with a 200', () => page(200)], ['answer cut short', () => new Response('{"serverUrl":"ht', { status: 200 })], ['502', () => page(502)],
  ])('keeps the account through a %s', async (_label, answer) => {
    const usual = slotAnswers(answer);
    await useAuthStore.getState().checkAuth();
    usual();
    expect(useAccountStore.getState().getAccountById(account.id)).toMatchObject({ hasError: true, errorMessage: 'Server unreachable' });
    expect(useAccountStore.getState().getAccountById(account.id)?.awaitingSignIn).toBeFalsy();
    expect(credentialsCleared() || tokensCleared()).toBe(false);
  });

  it.each([
    ['no session', () => says(401, authMode === 'oauth' ? 'No refresh token' : 'No session')],
    ['one it cannot read', () => says(401, 'Invalid session')],
    ['a provider that takes the token no longer', () => says(401, 'invalid_grant')],
    ["a session past the organisation's limit", () => says(401, SESSION_TOO_OLD)],
    ["another account's sign-in", () => says(409, 'other_account')],
  ])('ends it at once: %s', async (_label, answer) => {
    const usual = slotAnswers(answer);
    await useAuthStore.getState().checkAuth();
    usual();
    expect(useAccountStore.getState().getAccountById(account.id)).toMatchObject({ awaitingSignIn: true, isConnected: false });
    expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: false, client: null });
  });
});

it('of two logins, only the one whose server is away waits', async () => {
  connectError.current = null;
  const other = { ...account, id: 'eve@y.test@mail.y.test', username: 'eve@y.test', email: 'eve@y.test', serverUrl: 'https://mail.y.test', cookieSlot: 1, isDefault: false };
  useAccountStore.setState({ accounts: [account, other] as never });
  const usual = slotAnswers((slot) => (slot === 0 ? page(404) : new Response(JSON.stringify({ serverUrl: other.serverUrl, username: other.username, password: 'fake' }), { status: 200 })));
  await useAuthStore.getState().checkAuth();
  usual();
  expect(useAuthStore.getState()).toMatchObject({ isAuthenticated: true, activeAccountId: other.id });
  expect(useAccountStore.getState().getAccountById(account.id)).toMatchObject({ hasError: true, errorMessage: 'Server unreachable' });
  expect(credentialsCleared()).toBe(false);
});

it.each([
  ['a password changed elsewhere', () => new Error('Invalid username or password')],
  ['a token the mail server takes no longer', () => new Error('Authentication failed - token may be expired')],
  ['a login the mail server turned away itself', () => new LoginTurnedAwayError('Failed to get session: 403')],
  ['a 401 for the session', () => new Error('Failed to get session: 401')],
])('keeps account metadata but clears credentials on a real rejection: %s', async (_label, error) => {
  connectError.current = error;
  await useAuthStore.getState().checkAuth();
  expect(useAccountStore.getState().getAccountById(account.id)).toMatchObject({ awaitingSignIn: true, isConnected: false, hasError: false });
  await vi.waitFor(() => expect(credentialsCleared()).toBe(true));
});
