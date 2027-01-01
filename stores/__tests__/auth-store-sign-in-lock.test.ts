import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';
import { installFakeLocks } from '@/lib/app-lock/__tests__/fake-locks';

// Another window and this one write sign-in cookies at the same moment.

vi.mock('@/lib/jmap/client', async () => ({ JMAPClient: (await import('./helpers/login-client')).TokenLoginClient }));
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import { generateAccountId } from '@/lib/account-utils';
import { useAccountStore } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';
import { clients } from '@/stores/auth/connected-clients';
import { clearSlotCredentials, syncStalwartAuthContext } from '@/stores/auth/slot-credentials';
import { useEmailStore } from '@/stores/email-store';

const SERVER = 'https://mail.example.com';
const NAME = 'a@example.com';
const LOCK = 'bulwark-sign-in';
const SIGN_IN = /^\/api\/auth\/(totp-token-exchange|token|sso\/complete|desktop-handoff\/redeem|handoff\/web-app)/;

let locks: ReturnType<typeof installFakeLocks>;
/** The writes of sign-in cookies, as they went out, and the slots of the sign-ins. */
let sent: string[] = [];
let slots: number[] = [];
/** Holds back the server's answers to them. */
let answers: Promise<void> | null = null;

const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  clients.clear();
  sent = [];
  slots = [];
  answers = null;
  locks = installFakeLocks();
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, isLoading: false, error: null, client: null, activeAccountId: null });
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (url.includes('/api/config')) return json(createConfig({ jmapServerUrl: SERVER }));
    if (init?.method === 'POST' && SIGN_IN.test(url)) {
      sent.push('sign-in');
      slots.push((JSON.parse(String(init.body)) as { slot: number }).slot);
      await answers;
      return json({ access_token: NAME, expires_in: 3600, remember: true, server_url: SERVER, flow: 'provider' });
    }
    if (url === '/api/auth/stalwart-context') {
      sent.push('context');
      await answers;
      return json({ ok: true });
    }
    return json({});
  }));
});
afterEach(() => {
  vi.useRealTimers();
  locks.uninstall();
});

const settle = async () => { for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0)); };
const auth = () => useAuthStore.getState();
const writeContext = (slot = 0) => syncStalwartAuthContext(SERVER, NAME, 'Bearer fake-token', slot);
const signIn = () => auth().loginWithServerSso('fake-code', 'fake-state');

const ways: [string, () => Promise<unknown>][] = [
  ['password and code', () => auth().login(SERVER, NAME, 'fake-password', '123456', true, sessionStorage.getItem('oauth_reauthenticate_account') ?? undefined)],
  ['the provider\'s page', () => auth().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/en/auth/callback`)],
  ['server-side sign-in', signIn],
  ['the desktop app\'s hand-off', () => auth().loginWithDesktopHandoff('fake-code', 'fake-verifier', { remember: true, rememberPassword: true, allowedServers: [], customServersAllowed: true } as never)],
  ['the web app\'s hand-off', () => auth().loginWithWebAppHandoff('fake-state', 'fake-code', 'fake-verifier')],
];

it.each(ways)('a sign-in waits until another window has written its context: %s', async (_way, start) => {
  let written = () => {};
  void navigator.locks.request(LOCK, { mode: 'shared' }, () => new Promise<void>((resolve) => { written = resolve; }));
  const signingIn = start();
  await settle();
  expect(sent).toEqual([]);
  written();
  await signingIn;
  expect(auth().isAuthenticated).toBe(true);
  expect(sent).toEqual(['sign-in', 'context']);
});

it.each(ways)('a sign-in leaves the slot alone that another window gave away while it waited: %s', async (_way, start) => {
  const waiting = generateAccountId(NAME, SERVER);
  useAccountStore.getState().addAccount({
    label: NAME, serverUrl: SERVER, username: NAME, authMode: 'oauth', rememberMe: true, displayName: NAME, email: NAME,
    lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  useAccountStore.getState().updateAccount(waiting, { cookieSlot: 1, awaitingSignIn: true });
  sessionStorage.setItem('oauth_reauthenticate_account', waiting);
  let done = () => {};
  void navigator.locks.request(LOCK, {}, () => new Promise<void>((resolve) => { done = resolve; }));
  const signingIn = start();
  await settle();
  const other = { id: generateAccountId('b@example.com', SERVER), serverUrl: SERVER, username: 'b@example.com' };
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  stored.state.accounts = [{ ...stored.state.accounts[0], ...other, label: other.username, email: other.username, awaitingSignIn: false }];
  localStorage.setItem('account-registry', JSON.stringify(stored));
  localStorage.setItem('account-sign-ins', JSON.stringify([{ ...other, cookieSlot: 1, authMode: 'oauth', signInId: 'theirs' }]));
  done();
  await signingIn;
  expect(auth().isAuthenticated).toBe(false);
  expect(sent).toEqual([]);
});

it.each(ways)('a new account whose slot another window took while it waited gets the next one: %s', async (_way, start) => {
  let done = () => {};
  void navigator.locks.request(LOCK, {}, () => new Promise<void>((resolve) => { done = resolve; }));
  const signingIn = start();
  await settle();
  localStorage.setItem('account-sign-ins', JSON.stringify([{ id: generateAccountId('b@example.com', SERVER), serverUrl: SERVER, username: 'b@example.com', cookieSlot: 0, authMode: 'oauth', signInId: 'theirs' }]));
  done();
  await signingIn;
  expect(slots).toEqual([1]);
  expect(useAccountStore.getState().accounts).toMatchObject([{ username: NAME, cookieSlot: 1 }]);
});

it('a context waits for the answer to a sign-in, and others are written along with it', async () => {
  let answer = () => {};
  answers = new Promise((resolve) => { answer = resolve; });
  const signingIn = signIn();
  await vi.waitFor(() => expect(sent).toEqual(['sign-in']));
  const contexts = [writeContext(1), writeContext(2)];
  await settle();
  expect(sent).toEqual(['sign-in']);
  answer();
  answers = new Promise((resolve) => { answer = resolve; });
  await vi.waitFor(() => expect(sent.slice(1)).toEqual(['context', 'context', 'context']));
  answer();
  expect(await Promise.all(contexts)).toEqual([true, true]);
  expect(await signingIn).toBe(true);
});

it('a context isn\'t written any more when its account signs out while it waits', async () => {
  let signedIn = () => {};
  void navigator.locks.request(LOCK, {}, () => new Promise<void>((resolve) => { signedIn = resolve; }));
  const writing = writeContext(1);
  await settle();
  const signingOut = clearSlotCredentials(1);
  signedIn();
  expect(await writing).toBe(false);
  await signingOut;
  expect(sent).toEqual([]);
});

it('neither waits for ever for a window that hangs', async () => {
  locks.holdForever(LOCK);
  vi.useFakeTimers();
  const both = Promise.all([signIn(), writeContext(1)]);
  await vi.advanceTimersByTimeAsync(9_000);
  expect(sent).toEqual([]);
  await vi.advanceTimersByTimeAsync(12_000);
  expect(await both).toEqual([true, true]);
});
