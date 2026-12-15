import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Every "sign in again" checks its cookie slot right before it sends the
// first request that writes there. Here T's earlier session is still being
// cleared from slot 0, and while the sign-in waits for that, another tab
// gives the slot to B (the stored list only: this tab's store hears nothing).
vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
    // The test's token is the account's address.
    static withBearer(serverUrl: string, token: string) { return new JMAPClient(serverUrl, token); }
    async connect() {}
    getSessionUsername() { return this.username; }
    getUsername() { return this.username; }
    async getIdentities() { return [{ id: `id-${this.username}`, email: this.username, name: this.username, mayDelete: false }]; }
    getAuthHeader() { return 'Basic eA=='; }
    onConnectionChange() {}
    onRateLimit() {}
    getRateLimitRemainingMs() { return 0; }
    supportsContacts() { return false; }
    supportsPrincipals() { return false; }
    supportsVacationResponse() { return false; }
    supportsCalendars() { return false; }
    supportsSieve() { return false; }
    disconnect() {}
    getAccountId() { return `acct-${this.username}`; }
  }
  return { JMAPClient };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useEmailStore } from '@/stores/email-store';
import { requireAccountSignIn } from '@/stores/auth/account-eviction';

const SERVER = 'https://mail.example.com';
const T = 't@example.com';
const B = 'b@example.com';
let requests: string[] = [];
let holdDeletes: Promise<void> | null = null;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests = [];
  holdDeletes = null;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (!url.includes('/api/config')) requests.push(`${method} ${url}`);
    if (method === 'DELETE' && holdDeletes) await holdDeletes;
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') && method === 'POST') {
      return new Response(JSON.stringify({ access_token: 'n@example.com', expires_in: 3600 }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

/** What another tab writes: T gone, B on T's slot. */
function otherTabGivesSlotToB(tId: string): void {
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  const t = stored.state.accounts.find((account: { id: string }) => account.id === tId);
  stored.state.accounts = [{ ...t, id: `${B}@mail.example.com`, username: B, email: B, awaitingSignIn: false }];
  localStorage.setItem('account-registry', JSON.stringify(stored));
}

const handoffOptions = { remember: true, rememberPassword: true, allowedServers: null, customServersAllowed: true };

/** Each flow, and the first request it would send after the check. */
const FLOWS: Record<string, { signIn: (id: string) => Promise<unknown>; failed: unknown; firstAfterCheck: string }> = {
  'password and code': {
    signIn: (id) => useAuthStore.getState().login(SERVER, T, 'fake-password', '123456', true, id),
    failed: false,
    firstAfterCheck: 'POST /api/auth/totp-token-exchange',
  },
  token: {
    signIn: (id) => useAuthStore.getState().loginWithToken(SERVER, T, true, id),
    failed: false,
    // The remembered session waits on the slot's cleanup; the context goes first.
    firstAfterCheck: 'POST /api/auth/stalwart-context',
  },
  'desktop hand-off': {
    signIn: (id) => {
      sessionStorage.setItem('oauth_reauthenticate_account', id);
      return useAuthStore.getState().loginWithDesktopHandoff('fake-code', 'fake-verifier', handoffOptions);
    },
    failed: 'failed',
    firstAfterCheck: 'POST /api/auth/desktop-handoff/redeem',
  },
  'web app hand-off': {
    signIn: (id) => {
      sessionStorage.setItem('oauth_reauthenticate_account', id);
      return useAuthStore.getState().loginWithWebAppHandoff('fake-state', 'fake-code', 'fake-verifier');
    },
    failed: { kind: 'failed' },
    firstAfterCheck: 'POST /api/auth/handoff/web-app',
  },
  'account restored from the backup': {
    signIn: (id) => useAuthStore.getState().signInRestoredAccount(id, 'fake-password', true),
    failed: false,
    firstAfterCheck: 'POST /api/auth/verify',
  },
};

it.each(Object.entries(FLOWS))('stops a %s sign-in again before it writes to a slot another tab gave away', async (_, flow) => {
  const tId = useAccountStore.getState().addAccount({
    label: T, serverUrl: SERVER, username: T, authMode: 'basic', rememberMe: true,
    displayName: T, email: T, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  let release = () => {};
  holdDeletes = new Promise<void>((resolve) => { release = resolve; });
  void requireAccountSignIn(tId, null);
  expect(useAccountStore.getState().getAccountById(tId)?.awaitingSignIn).toBe(true);

  const result = flow.signIn(tId);
  // Every flow is waiting for slot 0's cleanup by now.
  await new Promise((resolve) => setTimeout(resolve, 200));
  const sentBefore = requests.length;
  otherTabGivesSlotToB(tId);
  release();

  expect(await result).toEqual(flow.failed);
  expect(requests.slice(sentBefore)).not.toContain(flow.firstAfterCheck);
});

it('takes the next free slot when the slot an "add account" parked has an owner by the time it comes back', async () => {
  useAccountStore.getState().addAccount({
    label: B, serverUrl: SERVER, username: B, authMode: 'basic', rememberMe: true,
    displayName: B, email: B, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  sessionStorage.setItem('oauth_cookie_slot', '0');

  expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/callback`)).toBe(true);

  expect(requests).toContain('POST /api/auth/token?slot=1');
  expect(requests).not.toContain('POST /api/auth/token?slot=0');
});
