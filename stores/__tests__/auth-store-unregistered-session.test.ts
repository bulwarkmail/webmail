import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { createConfig } from '@/lib/__tests__/fixtures/config';

// Builds before the account registry (1.3.9) kept the signed-in login only in
// auth-storage. Upgrades start at 1.10.0, so such a session is not converted:
// the app starts, signed out, and asks to sign in again.
vi.mock('@/lib/auth/unfinished-sign-out', async (importOriginal) => ({
  ...await importOriginal<typeof import('@/lib/auth/unfinished-sign-out')>(),
  unfinishedSlots: () => [0],
  finishSignOut: async () => false,
}));

import * as nav from '@/lib/browser-navigation';
import { useAuthStore } from '@/stores/auth-store';
import { useAccountStore } from '@/stores/account-store';

const requests: string[] = [];

beforeAll(() => {
  vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: { method?: string }) => {
    const url = String(input);
    requests.push(`${init?.method ?? 'GET'} ${url}`);
    if (url.includes('/api/config')) return new Response(JSON.stringify(createConfig()), { status: 200 });
    // A server that would still hand the old session back.
    if (url.includes('/api/auth/session')) {
      return new Response(JSON.stringify({ serverUrl: 'https://mail.x.test', username: 'bob@x.test', password: 'pw' }), { status: 200 });
    }
    if (url.includes('/api/auth/token')) return new Response(JSON.stringify({ access_token: 'at', expires_in: 3600 }), { status: 200 });
    return new Response('{}', { status: 200 });
  }));
  vi.spyOn(nav, 'replaceWindowLocation').mockImplementation(() => {});
});

beforeEach(() => {
  requests.length = 0;
  useAccountStore.setState({ accounts: [], activeAccountId: null, defaultAccountId: null });
});

it.each(['basic', 'oauth'] as const)('%s: a session kept without an account entry signs out instead of being restored', async (authMode) => {
  useAuthStore.setState({
    isAuthenticated: true, client: null, activeAccountId: null, isLoading: false,
    authMode, serverUrl: 'https://mail.x.test', username: 'bob@x.test', rememberMe: true,
  });

  await expect(useAuthStore.getState().checkAuth()).resolves.toBeUndefined();

  const state = useAuthStore.getState();
  expect(state.isAuthenticated).toBe(false);
  expect(state.client).toBeNull();
  expect(state.isLoading).toBe(false);
  expect(useAccountStore.getState().accounts).toEqual([]);
  expect(requests.filter((r) => r.includes('/api/auth/session') || r.includes('/api/auth/token'))).toEqual([]);
});
