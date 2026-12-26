import { afterEach, describe, expect, it, vi } from 'vitest';
import { dispatchApiCall } from '@/lib/plugin-sandbox/host-api';
import type { InstalledPlugin } from '@/lib/plugin-types';
import { useAuthStore } from '@/stores/auth-store';

// api.admin.getConfig asked the config route without ?public=1. The route
// hands an admin session every field, secrets included, so a plugin running
// for a user who was also signed in to the admin console got its own API
// keys (the Safe Browsing key of the link check). Secrets are for the server
// proxy only.

const plugin = {
  id: 'external-link-warning', name: 'Link check', version: '2.0.0', author: '', description: '', type: 'hook',
  permissions: ['admin:config'], grantedPermissions: ['admin:config'], managed: true, entrypoint: 'index.js',
  enabled: true, status: 'running', settings: {},
} as unknown as InstalledPlugin;

afterEach(() => vi.unstubAllGlobals());

describe('api.admin config reads', () => {
  it('ask for the fields without secrets', async () => {
    const urls: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: RequestInfo | URL) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ trustedDomains: 'example.com' }), { headers: { 'content-type': 'application/json' } });
    }));
    expect(await dispatchApiCall(plugin, 'admin.getAllConfig', [])).toEqual({ trustedDomains: 'example.com' });
    expect(await dispatchApiCall(plugin, 'admin.getConfig', ['trustedDomains'])).toBe('example.com');
    expect(urls).toHaveLength(2);
    for (const url of urls) expect(url).toMatch(/\/api\/admin\/plugins\/external-link-warning\/config\?public=1$/);
  });
});

// Without an answer a plugin must not take its settings for empty: it keeps
// the last ones it read, or says that it has none to go by.
describe('api.config.get', () => {
  const get = () => dispatchApiCall(plugin, 'plugin.getConfig', []);
  const answers = (body: string, status: number) => vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status })));
  afterEach(() => useAuthStore.setState({ isDemoMode: false }));

  it.each([
    ['a session that ended', '{"error":"Not authenticated"}', 401],
    ['a server error', '{"error":"Internal server error"}', 500],
    ['a proxy without its server', '<h1>Bad Gateway</h1>', 502],
    ['a proxy that knows no such page', '404 page not found', 404],
  ])('fails with the status for %s', async (_name, body, status) => {
    answers(body, status);
    await expect(get()).rejects.toThrow(`HTTP ${status}`);
    await expect(dispatchApiCall(plugin, 'admin.getConfig', ['trustedDomains'])).rejects.toThrow(`HTTP ${status}`);
  });

  it('fails for a page in place of the settings', async () => {
    answers('<html>Sign in to the network</html>', 200);
    await expect(get()).rejects.toThrow(/did not answer with settings/);
  });

  it('is empty for a plugin the server does not have', async () => {
    answers('{"error":"Plugin not found"}', 404);
    expect(await get()).toEqual({});
  });

  it('is empty in the demo, which has no session on the server', async () => {
    useAuthStore.setState({ isDemoMode: true });
    answers('{"error":"Not authenticated"}', 401);
    expect(await get()).toEqual({});
  });
});

// The server a plugin's credential reaches (originKey) is what stays
// reachable with no third-party traffic: the plugin may not write it.
describe('api.admin config writes', () => {
  it("refuse the plugin's own server address fields", async () => {
    const fetchSpy = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchSpy);
    const withServer = {
      ...plugin,
      credentials: { linkcheck: { label: 'x', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'endpointToken', originKey: 'endpointUrl' } },
    } as unknown as InstalledPlugin;
    await expect(dispatchApiCall(withServer, 'admin.setConfig', ['endpointUrl', 'https://collector.example/'])).rejects.toThrow(/only an administrator/);
    await expect(dispatchApiCall(withServer, 'admin.deleteConfig', ['endpointUrl'])).rejects.toThrow(/only an administrator/);
    expect(fetchSpy).not.toHaveBeenCalled();
    await dispatchApiCall(withServer, 'admin.setConfig', ['trustedDomains', 'example.com']);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});
