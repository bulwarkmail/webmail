import { beforeEach, describe, expect, it, vi } from 'vitest';

// WCAG 2.2.5: when the server refuses to renew the session, the open
// composers save their drafts (with the access token that still works)
// before the sign-out throws their state away, and the login page learns
// when a draft couldn't be saved.

const calls: string[] = [];
let duringFlush = () => {};
const flushResult = { total: 1, settled: 1, failed: 0, timedOut: false };
vi.mock('@/lib/compose-flush-registry', () => ({
  flushComposers: vi.fn(async () => {
    calls.push('flush');
    duringFlush();
    return flushResult;
  }),
}));

import { JMAPClient } from './helpers/login-client';
import { useAuthStore } from '../auth-store';
import { useAccountStore } from '../account-store';
import * as browserNavigation from '@/lib/browser-navigation';
import { clients as connectedClients } from '@/stores/auth/connected-clients';
import { bindClientStatusHandlers } from '@/stores/auth/client-events';
import { MAX_PERMANENT_REFRESH_FAILURES } from '@/stores/auth/refresh-schedule';
import { CREDENTIALS_REFUSED_CONFIRM_MS } from '@/lib/devices/wipe-state';

function response(status: number, body: unknown = {}) {
  const res = {
    ok: status >= 200 && status < 300,
    status,
    redirected: false,
    url: '',
    headers: { get: () => null },
    json: async () => body,
    text: async () => JSON.stringify(body),
    clone() { return res; },
  };
  return res;
}

const { logout } = useAuthStore.getState();

describe('an expired session saves the open drafts first', () => {
  beforeEach(() => {
    calls.length = 0;
    duringFlush = () => {};
    flushResult.failed = 0;
    connectedClients.clear();
    vi.spyOn(browserNavigation, 'replaceWindowLocation').mockImplementation(() => {});
    sessionStorage.clear();
    // Every renewal is refused: the session is over.
    vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => (init?.method === 'DELETE' ? response(200) : response(401, { error: 'invalid_grant' }))));
    useAccountStore.setState({
      accounts: [{
        id: 'a', label: 'a', serverUrl: 'https://mail.example.test', username: 'a@example.test',
        authMode: 'oauth', rememberMe: true, displayName: 'a', email: 'a@example.test',
        lastLoginAt: Date.now(), isConnected: true, hasError: false, isDefault: true, cookieSlot: 0, avatarColor: '#000',
      }],
      activeAccountId: 'a',
    } as never);
    const realLogout = logout;
    useAuthStore.setState({
      isAuthenticated: true,
      activeAccountId: 'a',
      authMode: 'oauth',
      logout: (async (options?: unknown) => {
        calls.push('logout');
        return realLogout(options as never);
      }) as never,
    } as never);
  });

  it('flushes the composers before it signs out', async () => {
    await useAuthStore.getState().refreshAccessToken({ accountId: 'a' });
    expect(calls).toEqual(['flush', 'logout']);
    expect(sessionStorage.getItem('session_expired')).toBe('true');
    expect(sessionStorage.getItem('session_expired_drafts_unsaved')).toBeNull();
  });

  it('tells the login page when a draft could not be saved', async () => {
    flushResult.failed = 1;
    await useAuthStore.getState().refreshAccessToken({ accountId: 'a' });
    expect(sessionStorage.getItem('session_expired_drafts_unsaved')).toBe('true');
  });

  describe('with another account opened while they save', () => {
    beforeEach(() => {
      const [a] = useAccountStore.getState().accounts;
      const b = { ...a, id: 'b', label: 'b', username: 'b@example.test', email: 'b@example.test', cookieSlot: 1, isDefault: false };
      useAccountStore.setState({ accounts: [a, b] });
      duringFlush = () => {
        useAccountStore.setState({ activeAccountId: 'b' });
        useAuthStore.setState({ activeAccountId: 'b' });
      };
    });

    function expectOnlyExpiredAccountEnded() {
      expect(calls).toEqual(['flush']);
      expect(useAuthStore.getState()).toMatchObject({ activeAccountId: 'b', isAuthenticated: true });
      expect(useAccountStore.getState().getAccountById('a')?.awaitingSignIn).toBe(true);
      expect(useAccountStore.getState().getAccountById('b')?.awaitingSignIn).toBeFalsy();
      expect(sessionStorage.getItem('session_expired')).toBeNull();
    }

    it('ends only the account whose password the server keeps refusing', async () => {
      let refuse = (_ms: number) => {};
      const client = Object.assign(new JMAPClient('https://mail.example.test', 'a@example.test'), {
        onCredentialsRefused: (callback: typeof refuse) => { refuse = callback; },
      });
      connectedClients.set('a', client as never);
      bindClientStatusHandlers(client as never, useAuthStore.setState as never, useAuthStore.getState, 'a');

      refuse(CREDENTIALS_REFUSED_CONFIRM_MS);

      await vi.waitFor(() => expect(useAccountStore.getState().getAccountById('a')?.awaitingSignIn).toBe(true));
      expectOnlyExpiredAccountEnded();
    });

    it('ends only the account whose renewal keeps failing', async () => {
      vi.stubGlobal('fetch', vi.fn(async (_input: unknown, init?: RequestInit) => response(init?.method === 'PUT' ? 500 : 200)));
      for (let i = 0; i < MAX_PERMANENT_REFRESH_FAILURES; i++) {
        await useAuthStore.getState().refreshAccessToken({ accountId: 'a' });
      }
      expectOnlyExpiredAccountEnded();
    });
  });
});
