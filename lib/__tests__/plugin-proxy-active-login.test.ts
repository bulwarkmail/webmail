import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

// With two logins in one browser, a plugin's proxied requests and the host's
// credential requests must name the login on screen: without a cookie slot
// the server answers as the first signed-in login.

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('@/lib/browser-navigation', async (orig) => ({
  ...(await orig<typeof import('@/lib/browser-navigation')>()),
  apiFetch: (...args: unknown[]) => apiFetch(...args),
}));

import { proxyFetch } from '../plugin-sandbox/proxy-client';
import { credentialOverview, forgetCredentials, forgetCredentialsOfAllAccounts, saveCredential } from '../plugin-sandbox/connect-dialog';
import { useAccountStore, type AccountEntry } from '@/stores/account-store';
import { useAuthStore } from '@/stores/auth-store';

const proxied: InstalledPlugin = {
  id: 'nextcloud', name: 'Nextcloud', version: '1.0.0', author: '', description: '', type: 'hook',
  permissions: ['http:proxy'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  credentials: { cloud: { label: 'Nextcloud', scope: 'user', inject: { type: 'basic' } } },
};

function account(username: string, cookieSlot: number): AccountEntry {
  return {
    id: `${username}@mail.example`, label: username, serverUrl: 'https://mail.example', username,
    authMode: 'basic', cookieSlot, rememberMe: true, displayName: username, email: `${username}@mail.example`,
    isConnected: true, hasError: false, isDefault: cookieSlot === 0,
  } as AccountEntry;
}

/** Signs in alice (slot 0) and bob (slot 1), with bob on screen. */
function secondLoginOnScreen() {
  useAccountStore.setState({ accounts: [account('alice', 0), account('bob', 1)], activeAccountId: 'bob@mail.example' });
  useAuthStore.setState({ activeAccountId: 'bob@mail.example' });
}

function slotOf(init: RequestInit | undefined): string | undefined {
  const headers = (init?.headers ?? {}) as Record<string, string>;
  const names = Object.keys(headers).filter((n) => n.toLowerCase() === 'x-jmap-cookie-slot');
  expect(names.length).toBeLessThanOrEqual(1);
  return names.length ? headers[names[0]] : undefined;
}

beforeEach(() => {
  apiFetch.mockReset();
  apiFetch.mockImplementation(async () => new Response('{"credentials":[],"admin":[]}', { status: 200 }));
  secondLoginOnScreen();
});
afterEach(() => {
  useAccountStore.setState({ accounts: [], activeAccountId: null });
  useAuthStore.setState({ activeAccountId: null });
  vi.unstubAllGlobals();
});

describe('api.proxy.fetch', () => {
  it('sends the cookie slot of the login on screen', async () => {
    await proxyFetch(proxied, ['cloud', 'https://cloud.example.org/x', {}], null);

    expect(slotOf(apiFetch.mock.calls[0][1])).toBe('1');
  });

  it('drops a cookie slot the plugin sets itself, in any spelling', async () => {
    await proxyFetch(proxied, ['cloud', 'https://cloud.example.org/x', { headers: { 'X-JMAP-Cookie-Slot': '0', depth: '1' } }], null);
    await proxyFetch(proxied, ['cloud', 'https://cloud.example.org/x', { headers: { 'x-jmap-cookie-slot': '0' } }], null);

    expect(slotOf(apiFetch.mock.calls[0][1])).toBe('1');
    expect((apiFetch.mock.calls[0][1].headers as Record<string, string>).depth).toBe('1');
    expect(slotOf(apiFetch.mock.calls[1][1])).toBe('1');
  });

  it('sends no slot the plugin chose when no login has one', async () => {
    useAccountStore.setState({ accounts: [], activeAccountId: null });
    useAuthStore.setState({ activeAccountId: null });

    await proxyFetch(proxied, ['cloud', 'https://cloud.example.org/x', { headers: { 'X-JMAP-Cookie-Slot': '0' } }], null);

    expect(slotOf(apiFetch.mock.calls[0][1])).toBeUndefined();
  });

  it('sends the slot on an upload with progress too', async () => {
    const set: Record<string, string> = {};
    class FakeXhr {
      upload = { onprogress: null };
      responseType = '';
      status = 200;
      response = new ArrayBuffer(0);
      onload: (() => void) | null = null;
      open() {}
      setRequestHeader(name: string, value: string) { set[name] = value; }
      getAllResponseHeaders() { return ''; }
      send() { queueMicrotask(() => this.onload?.()); }
    }
    vi.stubGlobal('XMLHttpRequest', FakeXhr);

    await proxyFetch(proxied, ['cloud', 'https://cloud.example.org/up', { method: 'PUT', body: 'data', headers: { 'X-JMAP-Cookie-Slot': '0' } }], { sendStream: () => {} });

    expect(apiFetch).not.toHaveBeenCalled();
    expect(slotOf({ headers: set })).toBe('1');
  });
});

describe('plugin credential requests', () => {
  it('connect, list and forget as the login on screen', async () => {
    apiFetch.mockResolvedValueOnce(new Response('{}', { status: 200 }));
    await saveCredential({ pluginId: 'nextcloud', credentialId: 'cloud', label: 'Nextcloud', origin: 'https://cloud.example.org', inject: { type: 'basic' }, secret: 'pw' });
    await credentialOverview('nextcloud');
    await forgetCredentials('nextcloud', 'cloud');

    expect(apiFetch.mock.calls.map(([url, init]) => [url, slotOf(init)])).toEqual([
      ['/api/plugin-secrets', '1'],
      ['/api/plugin-secrets?plugin=nextcloud', '1'],
      ['/api/plugin-secrets?plugin=nextcloud&credential=cloud', '1'],
    ]);
  });
});

describe('removing a plugin', () => {
  it("forgets what every login in this browser connected for it, not only the one on screen's", async () => {
    await forgetCredentialsOfAllAccounts('nextcloud');
    const calls = apiFetch.mock.calls.map(([url, init]) => [url, (init as RequestInit).method, slotOf(init)]);
    expect(calls).toEqual([
      ['/api/plugin-secrets?plugin=nextcloud', 'DELETE', '1'],
      ['/api/plugin-secrets?plugin=nextcloud', 'DELETE', '0'],
    ]);
  });
});
