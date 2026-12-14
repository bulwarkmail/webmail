import { beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Another tab removes account T and gives its cookie slot to account B while
// this tab runs a "sign in again" for T without a page load. This tab's
// account list never hears of it; the stored list does, and the sign-in
// goes by it.
vi.mock('@/lib/jmap/client', () => {
  class JMAPClient {
    constructor(public serverUrl: string, public username: string) {}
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

const SERVER = 'https://mail.example.com';
const T = 't@example.com';
const B = 'b@example.com';
let requests: string[] = [];
let onContextRequest: (() => void) | null = null;

beforeEach(() => {
  sessionStorage.clear();
  localStorage.clear();
  requests = [];
  onContextRequest = null;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
  useAuthStore.setState({ isAuthenticated: false, client: null, activeAccountId: null, error: null });
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
  useEmailStore.setState({ prefetchInitialData: async () => {} } as never);
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    if (!url.includes('/api/config')) requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url === '/api/auth/verify') return new Response(JSON.stringify({ result: 'ok' }), { status: 200 });
    if (url === '/api/auth/stalwart-context') onContextRequest?.();
    if (url === '/api/auth/desktop-handoff/redeem') {
      return new Response(JSON.stringify({ server_url: SERVER, access_token: T, expires_in: 3600, remember: true }), { status: 200 });
    }
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
});

/** T, listed and waiting for a new sign-in on slot 0, in this tab and in storage. */
function waitingT(): string {
  const id = useAccountStore.getState().addAccount({
    label: T, serverUrl: SERVER, username: T, authMode: 'basic', rememberMe: true,
    displayName: T, email: T, lastLoginAt: 1, isConnected: false, hasError: false, isDefault: true,
  });
  useAccountStore.getState().updateAccount(id, { awaitingSignIn: true });
  return id;
}

/** What another tab writes: T gone, B on T's slot. This tab's store hears nothing. */
function otherTabGivesSlotToB(tId: string): void {
  const stored = JSON.parse(localStorage.getItem('account-registry')!);
  const t = stored.state.accounts.find((account: { id: string }) => account.id === tId);
  stored.state.accounts = [{ ...t, id: `${B}@mail.example.com`, username: B, email: B, awaitingSignIn: false }];
  localStorage.setItem('account-registry', JSON.stringify(stored));
}

it('does not write a password sign-in again into a slot another tab gave away', async () => {
  const tId = waitingT();
  otherTabGivesSlotToB(tId);

  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(false);

  expect(requests.filter((r) => r.startsWith('POST /api/auth/session') || r === 'POST /api/auth/stalwart-context')).toEqual([]);
  expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
});

it('clears the slot when another tab gives it away while the password sign-in runs', async () => {
  const tId = waitingT();
  onContextRequest = () => otherTabGivesSlotToB(tId);

  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(false);

  expect(useAuthStore.getState().getClientForAccount(tId)).toBeUndefined();
  expect(useAuthStore.getState().isAuthenticated).toBe(false);
  await vi.waitFor(() => expect(requests).toContain('DELETE /api/auth/session?slot=0'));
  expect(requests).toContain('DELETE /api/auth/token?slot=0');
});

it('does not redeem a desktop hand-off into a slot another tab gave away', async () => {
  const tId = waitingT();
  sessionStorage.setItem('oauth_reauthenticate_account', tId);
  otherTabGivesSlotToB(tId);

  const outcome = await useAuthStore.getState().loginWithDesktopHandoff('fake-code', 'fake-verifier', {
    remember: true, rememberPassword: true, allowedServers: null, customServersAllowed: true,
  });

  expect(outcome).toBe('failed');
  expect(requests).not.toContain('POST /api/auth/desktop-handoff/redeem');
});

it('goes by its own list when the stored one cannot be read', async () => {
  const tId = waitingT();
  localStorage.setItem('account-registry', '{not json');

  expect(await useAuthStore.getState().login(SERVER, T, 'fake-password', undefined, true, tId)).toBe(true);
});
