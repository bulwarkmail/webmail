import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// What every way into and out of a session leaves behind: the store updates
// in their order (the mail page and the composer re-render on each), the
// account entry, the clients the registry hands out, the requests made and
// the browser storage keys. Values that are credentials are never recorded,
// only the names of the fields that changed.

vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    authHeader: string;
    constructor(public serverUrl: string, public username: string, password: string) {
      this.authHeader = `Basic ${password ? 'x' : ''}`;
    }
    // The test's token is the account's address.
    static withBearer(serverUrl: string, token: string) {
      const client = new JMAPClient(serverUrl, token, '');
      client.authHeader = 'Bearer x';
      return client;
    }
    static withSharedAuth(serverUrl: string, username: string) { return new JMAPClient(serverUrl, username, ''); }
    async connect() {}
    getSessionUsername() { return this.username; }
    getUsername() { return this.username; }
    async getIdentities() {
      return [
        { id: `${this.username}-alias`, email: `alias.${this.username}`, name: 'Alias', mayDelete: true },
        { id: `${this.username}-main`, email: this.username, name: `Name of ${this.username}`, mayDelete: false },
      ];
    }
    getAuthHeader() { return this.authHeader; }
    onConnectionChange() {}
    onRateLimit() {}
    getRateLimitRemainingMs() { return 0; }
    supportsContacts() { return false; }
    supportsPrincipals() { return false; }
    supportsVacationResponse() { return false; }
    supportsCalendars() { return false; }
    supportsSieve() { return false; }
    disconnect() {}
    updateAccessToken() {}
    isOfflineOnly() { return false; }
    getAccountId() { return `acct-${this.username}`; }
  }
  return { JMAPClient };
});
vi.mock('@/lib/stalwart/principal', () => ({ fetchPrincipalDisplayName: async () => null }));
vi.mock('@/lib/web-push', () => ({ endWebPushForSignOut: async () => {}, dropAllWebPushRegistrations: async () => {} }));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';
import { useIdentityStore } from '@/stores/identity-store';
import { useEmailStore } from '@/stores/email-store';
import { useSettingsStore } from '@/stores/settings-store';
import { getClientByLocalAccountId } from '@/stores/client-registry';
import { generateAccountId } from '@/lib/account-utils';

const SERVER = 'https://mail.example.com';
const A = 'a@example.com';
const B = 'b@example.com';
const idOf = (user: string) => generateAccountId(user, SERVER);

let log: string[] = [];
let requests: string[] = [];
const unsubscribers: Array<() => void> = [];

function changedKeys(state: object, prev: object): string {
  const keys = Object.keys(state).filter((key) => !Object.is((state as Record<string, unknown>)[key], (prev as Record<string, unknown>)[key]));
  return keys.filter((key) => typeof (state as Record<string, unknown>)[key] !== 'function').sort().join(',');
}

function record(): void {
  log = [];
  requests = [];
}

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  window.history.pushState({}, '', '/en');
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({
    isAuthenticated: false, isLoading: false, error: null, client: null, activeAccountId: null,
    serverUrl: null, username: null, identities: [], primaryIdentity: null, authMode: 'basic',
    rememberMe: false, accessToken: null, tokenExpiresAt: null, isDemoMode: false,
  });
  useIdentityStore.setState({ identities: [], preferredPrimaryId: null, preferredPrimaryAccountId: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  useSettingsStore.setState({
    loadFromServer: async (username: string) => { log.push(`settings:load ${username}`); },
    enableSync: (username: string) => { log.push(`settings:sync ${username}`); },
    disableSync: () => { log.push('settings:off'); },
    flushSync: async () => {},
  } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? 'GET';
    if (!url.includes('/api/config')) requests.push(`${method} ${url}`);
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig({ settingsSyncEnabled: true })), { status: 200 });
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url.startsWith('/api/auth/token') && method !== 'DELETE') {
      return new Response(JSON.stringify({ access_token: B, expires_in: 3600 }), { status: 200 });
    }
    if (url === '/api/auth/sso/complete') {
      return new Response(JSON.stringify({ access_token: B, expires_in: 3600, remember: true }), { status: 200 });
    }
    if (url.startsWith('/api/auth/session') && method === 'PUT') {
      return new Response(JSON.stringify({ serverUrl: SERVER, username: A, password: 'fake-password' }), { status: 200 });
    }
    return new Response('{}', { status: 200 });
  }));
  unsubscribers.push(
    useAuthStore.subscribe((state, prev) => { log.push(`auth:${changedKeys(state, prev)}`); }),
    useIdentityStore.subscribe((state, prev) => { log.push(`identity:${changedKeys(state, prev)}`); }),
    useAccountStore.subscribe((state, prev) => { log.push(`account:${changedKeys(state, prev)}`); }),
  );
  record();
});

afterEach(() => {
  while (unsubscribers.length) unsubscribers.pop()!();
  vi.restoreAllMocks();
});

/** Lets the fire-and-forget work (settings sync, display name) finish. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setTimeout(resolve, 0));
}

function outcome() {
  const auth = useAuthStore.getState();
  return {
    log,
    requests,
    auth: {
      isAuthenticated: auth.isAuthenticated,
      activeAccountId: auth.activeAccountId,
      username: auth.username,
      authMode: auth.authMode,
      rememberMe: auth.rememberMe,
      hasAccessToken: auth.accessToken !== null,
      identities: auth.identities.map((identity) => identity.id),
      primaryIdentity: auth.primaryIdentity?.id ?? null,
      error: auth.error,
    },
    identityStore: useIdentityStore.getState().identities.map((identity) => identity.id),
    accounts: useAccountStore.getState().accounts.map((account) => ({
      id: account.id,
      username: account.username,
      email: account.email,
      authMode: account.authMode,
      rememberMe: account.rememberMe,
      cookieSlot: account.cookieSlot,
      providerSession: account.providerSession,
      isConnected: account.isConnected,
      hasError: account.hasError,
      awaitingSignIn: account.awaitingSignIn,
      serverIdentifiers: account.serverIdentifiers,
    })),
    activeInAccountStore: useAccountStore.getState().activeAccountId,
    clients: [...auth.getAllConnectedClients().keys()],
    registryMatchesStore: auth.activeAccountId ? getClientByLocalAccountId(auth.activeAccountId) === auth.client : null,
    sessionStorage: Object.keys(sessionStorage).sort(),
    localStorage: Object.keys(localStorage).sort(),
  };
}

async function signInWithPassword(user: string, remember = true): Promise<void> {
  expect(await useAuthStore.getState().login(SERVER, user, 'fake-password', undefined, remember)).toBe(true);
}

describe('sign-in', () => {
  it('password', async () => {
    await signInWithPassword(A);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('password without remember me', async () => {
    await signInWithPassword(A, false);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('OAuth', async () => {
    sessionStorage.setItem('oauth_cookie_slot', '0');
    sessionStorage.setItem('oauth_remember', 'true');
    expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/en/auth/callback`)).toBe(true);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('server-side SSO', async () => {
    expect(await useAuthStore.getState().loginWithServerSso('fake-code', 'fake-state')).toBe(true);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('token', async () => {
    expect(await useAuthStore.getState().loginWithToken(SERVER, `Bearer ${B}`, true)).toBe(true);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });
});

describe('add account', () => {
  it('password while another account is active', async () => {
    await signInWithPassword(A);
    await settle();
    record();
    await signInWithPassword(B);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('OAuth while another account is active', async () => {
    await signInWithPassword(A);
    await settle();
    record();
    expect(await useAuthStore.getState().loginWithOAuth(SERVER, 'fake-code', 'fake-verifier', `${SERVER}/en/auth/callback`)).toBe(true);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('token while another account is active', async () => {
    await signInWithPassword(A);
    await settle();
    record();
    expect(await useAuthStore.getState().loginWithToken(SERVER, B, true)).toBe(true);
    await settle();
    expect(outcome()).toMatchSnapshot();
  });
});

describe('restore', () => {
  function rememberAccounts() {
    const store = useAccountStore.getState();
    store.addAccount({
      label: A, serverUrl: SERVER, username: A, authMode: 'basic', rememberMe: true,
      displayName: A, email: A, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
    });
    store.addAccount({
      label: B, serverUrl: SERVER, username: B, authMode: 'oauth', rememberMe: true,
      displayName: B, email: B, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false,
    });
    store.setActiveAccount(idOf(A));
    useAuthStore.setState({ activeAccountId: idOf(A) });
  }

  it('from the remembered slots after a reload', async () => {
    rememberAccounts();
    record();
    await useAuthStore.getState().checkAuth();
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('the legacy single-account Basic session', async () => {
    useAuthStore.setState({ isAuthenticated: true, authMode: 'basic', serverUrl: SERVER, username: A, rememberMe: true });
    record();
    await useAuthStore.getState().checkAuth();
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('the legacy single-account OAuth session', async () => {
    useAuthStore.setState({ isAuthenticated: true, authMode: 'oauth', serverUrl: SERVER, username: B, rememberMe: true });
    record();
    await useAuthStore.getState().checkAuth();
    await settle();
    expect(outcome()).toMatchSnapshot();
  });
});

describe('switch', () => {
  it('to a connected account', async () => {
    await signInWithPassword(A);
    await signInWithPassword(B);
    await settle();
    record();
    await useAuthStore.getState().switchAccount(idOf(A));
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('to an account that has to be restored first', async () => {
    const store = useAccountStore.getState();
    await signInWithPassword(A);
    store.addAccount({
      label: B, serverUrl: SERVER, username: B, authMode: 'oauth', rememberMe: true,
      displayName: B, email: B, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: false,
    });
    await settle();
    record();
    await useAuthStore.getState().switchAccount(idOf(B));
    await settle();
    expect(outcome()).toMatchSnapshot();
  });
});

describe('sign-out', () => {
  it('of the only account', async () => {
    await signInWithPassword(A);
    await settle();
    record();
    await useAuthStore.getState().logout();
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('of one of two accounts', async () => {
    await signInWithPassword(A);
    await signInWithPassword(B);
    await settle();
    record();
    await useAuthStore.getState().logout();
    await settle();
    expect(outcome()).toMatchSnapshot();
  });

  it('of all accounts', async () => {
    await signInWithPassword(A);
    await signInWithPassword(B);
    await settle();
    record();
    await useAuthStore.getState().logoutAll();
    await settle();
    expect(outcome()).toMatchSnapshot();
  });
});
