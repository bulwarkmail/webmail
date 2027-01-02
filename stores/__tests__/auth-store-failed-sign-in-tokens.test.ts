import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// A sign-in whose tokens are in the slot already and whose mail server then doesn't answer.

const lite = vi.hoisted(() => ({ on: false }));
vi.mock('@/lib/lite', async (original) => ({
  ...(await original<typeof import('@/lib/lite')>()),
  get IS_LITE() { return lite.on; },
}));
const mail = vi.hoisted(() => ({ up: true, before: null as (() => void) | null }));
vi.mock('@/lib/jmap/client', async () => {
  const { TokenLoginClient } = await import('./helpers/login-client');
  return { JMAPClient: class extends TokenLoginClient { async connect() { mail.before?.(); if (!mail.up) throw new TypeError('Failed to fetch'); } } };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));
vi.mock('@/lib/web-push', () => ({ endWebPushForSignOut: async () => {}, dropAllWebPushRegistrations: async () => {} }));
const config = vi.hoisted(() => ({ fails: false }));
vi.mock('@/hooks/use-config', async (original) => {
  const real = await original<typeof import('@/hooks/use-config')>();
  return { ...real, fetchConfig: () => (config.fails ? Promise.reject(new TypeError('Failed to fetch')) : real.fetchConfig()) };
});
const liteTokens = vi.hoisted(() => ({ login: vi.fn() }));
vi.mock('@/lib/auth/lite-tokens', async (original) => ({ ...(await original<typeof import('@/lib/auth/lite-tokens')>()), liteTokenLogin: liteTokens.login }));

import { generateAccountId } from '@/lib/account-utils';
import { readLiteRefreshToken } from '@/lib/auth/lite-tokens';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { clients } from '@/stores/auth/connected-clients';
import { useEmailStore } from '@/stores/email-store';

const SERVER = 'https://mail.example.com';
const NAME = 'a@example.com';
const ID = generateAccountId(NAME, SERVER);

/** The refresh-token cookies, by slot, and the slots whose session was asked for again. */
const tokens = new Map<number, string>();
let restored: number[] = [];
let issued = 0;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  clients.clear();
  tokens.clear();
  restored = [];
  issued = 0;
  mail.up = true;
  mail.before = null;
  lite.on = false;
  config.fails = false;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, isLoading: false, error: null, client: null, activeAccountId: null });
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body = typeof init?.body === 'string' ? JSON.parse(init.body) as { slot?: number } : {};
    const slot = Number(new URL(url, SERVER).searchParams.get('slot') ?? body.slot ?? 0);
    if (url.includes('/api/config')) return json(createConfig({ jmapServerUrl: SERVER }));
    if (url === '/api/auth/verify') return json({ result: 'ok' });
    if (url.startsWith('/api/auth/token') && init?.method === 'DELETE') { tokens.delete(slot); return json({}); }
    if (url.startsWith('/api/auth/session') && init?.method === 'PUT') { restored.push(slot); return json({ serverUrl: SERVER, username: NAME, password: 'fake-password' }); }
    if (/^\/api\/auth\/(totp-token-exchange|token|sso\/complete|desktop-handoff\/redeem|handoff\/web-app)/.test(url)) {
      tokens.set(slot, `refresh-${++issued}`);
      return json({ access_token: NAME, expires_in: 3600, remember: true, server_url: SERVER, flow: 'provider' });
    }
    return json({});
  }));
});

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const auth = () => useAuthStore.getState();
/** The mail server doesn't answer, and `meanwhile` happens after the tokens came. */
const failWith = (meanwhile: () => void) => { mail.up = false; mail.before = meanwhile; };
const withCode = () => auth().login(SERVER, NAME, 'fake-password', '123456', true);

const ways: [string, () => Promise<unknown>][] = [
  ['password and code', withCode],
  ['the provider\'s page', () => auth().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/en/auth/callback`)],
  ['server-side sign-in', () => auth().loginWithServerSso('fake-code', 'fake-state')],
  ['the desktop app\'s hand-off', () => auth().loginWithDesktopHandoff('fake-code', 'fake-verifier', { remember: true, rememberPassword: true, allowedServers: [], customServersAllowed: true } as never)],
  ['the web app\'s hand-off', () => auth().loginWithWebAppHandoff('fake-state', 'fake-code', 'fake-verifier')],
];

/** An entry that waits for its sign-in, on slot 1. */
function waitingAccount(): void {
  useAccountStore.getState().addAccount({
    label: NAME, serverUrl: SERVER, username: NAME, authMode: 'oauth', rememberMe: true, displayName: NAME, email: NAME,
    lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  useAccountStore.getState().updateAccount(ID, { cookieSlot: 1, awaitingSignIn: true });
  sessionStorage.setItem('oauth_reauthenticate_account', ID);
}

describe.each(ways)('a sign-in that fails after its tokens: %s', (_way, signIn) => {
  it('leaves none for a new account', async () => {
    mail.up = false;
    await signIn();
    expect(issued).toBe(1);
    await settle();
    expect([...tokens]).toEqual([]);
    expect(useAccountStore.getState().accounts).toEqual([]);
  });

  it('leaves none for an account that waits for its sign-in, and the account goes on waiting', async () => {
    waitingAccount();
    mail.up = false;
    await signIn();
    expect(issued).toBe(1);
    await settle();
    expect([...tokens]).toEqual([]);
    expect(useAccountStore.getState().getAccountById(ID)).toMatchObject({ cookieSlot: 1, awaitingSignIn: true });
  });

  it('a second try right after it keeps its own', async () => {
    mail.up = false;
    await signIn();
    mail.up = true;
    await signIn();
    await settle();
    expect([...tokens.values()]).toEqual(['refresh-2']);
    expect(auth().isAuthenticated).toBe(true);
  });
});

it('leaves none when the configuration doesn\'t load for a server-side sign-in', async () => {
  const answer = vi.mocked(fetch).getMockImplementation()!;
  let exchanged = () => {};
  const waiting = new Promise<void>((resolve) => { exchanged = resolve; });
  vi.mocked(fetch).mockImplementation(async (input, init) => {
    if (String(input) === '/api/auth/sso/complete') await waiting;
    return answer(input, init);
  });
  config.fails = true;
  const signingIn = auth().loginWithServerSso('fake-code', 'fake-state');
  // The configuration has failed before the tokens come.
  await settle();
  exchanged();
  expect(await signingIn).toBe(false);
  await settle();
  expect(issued).toBe(1);
  expect([...tokens]).toEqual([]);
});

it('an account that is open gets its former sign-in back', async () => {
  expect(await auth().login(SERVER, NAME, 'fake-password', undefined, true)).toBe(true);
  await settle();
  mail.up = false;
  expect(await withCode()).toBe(false);
  await settle();
  expect(restored).toEqual([0]);
  expect([...tokens]).toEqual([[0, 'refresh-1']]);
});

it('leaves an account alone that another tab signed in meanwhile', async () => {
  waitingAccount();
  mail.up = false;
  const failing = withCode();
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  stored.state.accounts[0].awaitingSignIn = false;
  localStorage.setItem('account-registry', JSON.stringify(stored));
  await failing;
  await settle();
  expect([...tokens]).toEqual([[1, 'refresh-1']]);
});

/** What another tab leaves in the storage they share while this one's sign-in runs: `entry` in place of the waiting account, and the record of its sign-in. */
function signedInByAnotherTab(entry: { id: string; serverUrl: string; username: string }): void {
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  stored.state.accounts = [{ ...stored.state.accounts[0], ...entry, label: entry.username, email: entry.username, awaitingSignIn: false }];
  localStorage.setItem('account-registry', JSON.stringify(stored));
  localStorage.setItem('account-sign-ins', JSON.stringify([{ ...entry, cookieSlot: 1, authMode: 'oauth', signInId: 'theirs' }]));
}

describe.each(ways)('another tab signs in to the slot while it runs: %s', (_way, signIn) => {
  beforeEach(() => {
    waitingAccount();
    localStorage.setItem('account-sign-ins', JSON.stringify([{ id: ID, serverUrl: SERVER, username: NAME, cookieSlot: 1, authMode: 'oauth', signInId: 'earlier' }]));
  });

  it('leaves the slot to another account it was given to', async () => {
    failWith(() => signedInByAnotherTab({ id: generateAccountId('x@example.com', SERVER), serverUrl: SERVER, username: 'x@example.com' }));
    await signIn();
    await settle();
    expect([...tokens]).toEqual([[1, 'refresh-1']]);
  });

  it('leaves the slot to the same account signed in at a second server on that host', async () => {
    failWith(() => signedInByAnotherTab({ id: ID, serverUrl: `${SERVER}:8443`, username: NAME }));
    await signIn();
    await settle();
    expect([...tokens]).toEqual([[1, 'refresh-1']]);
  });
});

it('leaves none for an account only the stored list still has waiting there', async () => {
  waitingAccount();
  sessionStorage.clear();
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  stored.state.accounts[0] = { ...stored.state.accounts[0], id: generateAccountId('w@example.com', SERVER), username: 'w@example.com', cookieSlot: 0 };
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  localStorage.setItem('account-registry', JSON.stringify(stored));
  mail.up = false;
  await withCode();
  await settle();
  expect(issued).toBe(1);
  expect([...tokens]).toEqual([]);
});

it('leaves none in Lite either', async () => {
  lite.on = true;
  liteTokens.login.mockResolvedValue({ accessToken: NAME, refreshToken: 'fake-refresh', expiresIn: 3600 });
  mail.up = false;
  expect(await withCode()).toBe(false);
  await settle();
  expect(liteTokens.login).toHaveBeenCalledOnce();
  expect(readLiteRefreshToken(0)).toBeNull();
});
