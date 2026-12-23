import { readdirSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';
import { useAuthStore } from '@/stores/auth-store';
import { sanitizeApiPostPaths } from '@/lib/extension-origins';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall } from '../plugin-sandbox/host-api';
import { isPluginPostDenied, WEBMAIL_API_ROUTES } from '../plugin-sandbox/host-api-network';

// http.post attaches the user's Authorization header to a same-origin path
// the plugin's own manifest allowlists. A manifest listing the JMAP
// passthrough or /api/admin/ got full JMAP access (or, with an admin cookie
// present, the admin API) out of a plain http:post grant.

function plugin(apiPostPaths: string[]): InstalledPlugin {
  return {
    id: 'p1',
    name: 'Test plugin',
    version: '1.0.0',
    author: 'test',
    description: '',
    type: 'hook',
    permissions: ['http:post'],
    grantedPermissions: ['http:post'],
    entrypoint: 'index.js',
    enabled: true,
    status: 'running',
    settings: {},
    apiPostPaths,
  };
}

const fetchSpy = vi.fn();

beforeEach(() => {
  fetchSpy.mockReset().mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchSpy);
  useAuthStore.setState({
    client: { getAuthHeader: () => 'Basic dGVzdA==', getUsername: () => 'tester' } as never,
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
  useAuthStore.setState({ client: null });
});

describe('plugin http.post denied paths', () => {
  it.each([
    ['/api/account/stalwart/jmap', ['/api/account/stalwart/jmap']],
    ['/api/admin/config', ['/api/admin/']],
    ['/api/settings', ['/api/settings']],
    ['/api/wopi', ['/api/wopi']],
    ['/api/auth/session', ['/api/']],
    ['/api/%61dmin/config', ['/api/%61dmin/']],
    ['/api//admin/config', ['/api/']],
  ])('refuses %s even when the manifest lists it', async (path, allow) => {
    await expect(dispatchApiCall(plugin(allow), 'http.post', [path, {}])).rejects.toThrow(/not available to plugins/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('still reaches a plugin sidecar route', async () => {
    await dispatchApiCall(plugin(['/api/my-plugin/translate']), 'http.post', ['/api/my-plugin/translate', { text: 'hi' }]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });

  // The released Translate plugin (1.5.2) posts here with
  // apiPostPaths: ["/api/translate"]; every translation failed with
  // "Path /api/translate is not available to plugins" (#1786).
  it('lets a plugin that lists the translation route post to it', async () => {
    const res = await dispatchApiCall(plugin(['/api/translate']), 'http.post', [
      '/api/translate',
      { text: 'hallo', target: 'en', source: 'auto', provider: 'mymemory' },
    ]);
    expect(res).toMatchObject({ ok: true, status: 200 });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(String(fetchSpy.mock.calls[0][0])).toContain('/api/translate');
  });

  it('keeps the translation route closed to a plugin that does not list it', async () => {
    await expect(
      dispatchApiCall(plugin(['/api/my-plugin/']), 'http.post', ['/api/translate', { text: 'hallo' }]),
    ).rejects.toThrow(/not in plugin apiPostPaths allowlist/);
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('reaches a route that only shares a prefix with a denied one', async () => {
    await dispatchApiCall(plugin(['/api/admin-helper']), 'http.post', ['/api/admin-helper', {}]);
    expect(fetchSpy).toHaveBeenCalledTimes(1);
  });
});

// A plugin with `http:post` may POST to the same-origin routes its manifest
// lists, with the user's cookies. The denylist kept it off the passthrough,
// admin and sign-in routes but not off the plugin proxy and secrets routes:
// `/api/plugin-proxy?plugin=<other>&credential=<id>` injects another
// plugin's connected account or admin key into a request and hands the
// answer back, and `/api/plugin-secrets` re-points or deletes them. The
// fetch-ical route gave reach the plugin's own permissions would not. The translation route is open to a plugin that
// lists it, which is how the Translate plugin works (#1786). A manifest entry of the bare `/api/` prefix
// also passed validation and allowed every route at once.

describe('routes no plugin may POST to', () => {
  it.each([
    '/api/plugin-proxy',
    '/api/plugin-secrets',
    '/api/fetch-ical',
    '/api/wkd-lookup',
    '/api/account-archive',
    '/api/%70lugin-proxy',
    '/api//plugin-secrets',
    '/api/account/stalwart/jmap',
    '/api/push/action',
  ])('%s is denied', (path) => {
    expect(isPluginPostDenied(path)).toBe(true);
  });

  // A route added to the webmail has to be named here before this passes, so
  // it is closed to plugins from the start.
  it('names every route of the webmail and closes all but the translation route', () => {
    const routes = readdirSync(path.join(process.cwd(), 'app/api'), { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith('_')).map((entry) => entry.name);

    expect(routes.filter((route) => !WEBMAIL_API_ROUTES.has(route))).toEqual([]);
    expect(routes.filter((route) => !isPluginPostDenied(`/api/${route}`))).toEqual(['translate']);
    expect(routes.filter((route) => !isPluginPostDenied(`/api/${route}/x`))).toEqual(['translate']);
    expect(isPluginPostDenied('/api/Devices')).toBe(true);
    expect(isPluginPostDenied('/api//errors')).toBe(true);
  });

  it('leaves a plugin sidecar route alone', () => {
    expect(isPluginPostDenied('/api/my-plugin/webhook')).toBe(false);
    // The Jitsi Meet plugin's sidecar.
    expect(isPluginPostDenied('/api/jitsi')).toBe(false);
  });

  it('leaves the translation route to the plugin allowlist', () => {
    expect(isPluginPostDenied('/api/translate')).toBe(false);
  });
});

describe('apiPostPaths manifest entries', () => {
  it('rejects the bare API prefix and keeps named routes', () => {
    expect(sanitizeApiPostPaths(['/api/', '/api//x', '/api/my-plugin/', '/api/my-plugin/hook'])).toEqual([
      '/api/my-plugin/',
      '/api/my-plugin/hook',
    ]);
  });
});
