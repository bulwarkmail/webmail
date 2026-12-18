import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

const apiFetch = vi.hoisted(() => vi.fn());
vi.mock('../browser-navigation', async (load) => ({ ...await load<typeof import('../browser-navigation')>(), apiFetch }));
vi.mock('@/stores/toast-store', () => ({ toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() } }));

import { appLifecycleHooks } from '../plugin-hooks';
import { forgetCredentials } from '../plugin-sandbox/connect-dialog';
import { proxyDisconnect } from '../plugin-sandbox/proxy-client';
import { mayRegisterHook } from '../plugin-sandbox/permissions';

const proxied: InstalledPlugin = {
  id: 'nextcloud', name: 'Nextcloud', version: '1.0.0', author: '', description: '', type: 'hook',
  permissions: ['http:proxy'], entrypoint: 'index.js', enabled: true, status: 'running', settings: {}, managed: true,
  credentials: { cloud: { label: 'Nextcloud', scope: 'user', inject: { type: 'basic' } } },
};

let order: string[];
beforeEach(() => {
  order = [];
  apiFetch.mockReset();
  apiFetch.mockImplementation(async (url: string, init: RequestInit) => {
    order.push(`${init.method} ${url}`);
    return new Response('{}', { status: 200 });
  });
});
afterEach(() => appLifecycleHooks.onDisconnect.removePlugin('nextcloud'));

describe('onDisconnect', () => {
  it('asks the plugin first, while the credential is still there, when the user disconnects in Settings', async () => {
    appLifecycleHooks.onDisconnect.register('nextcloud', async ({ credentialId }: { credentialId: string }) => {
      order.push(`hook ${credentialId}`);
    });
    expect(await forgetCredentials('nextcloud', 'cloud')).toBe(true);
    expect(order).toEqual(['hook cloud', 'DELETE /api/plugin-secrets?plugin=nextcloud&credential=cloud']);
  });

  it('deletes the credential anyway when the plugin fails or takes too long', async () => {
    vi.useFakeTimers();
    try {
      appLifecycleHooks.onDisconnect.register('nextcloud', () => new Promise(() => {}));
      const done = forgetCredentials('nextcloud', 'cloud');
      await vi.advanceTimersByTimeAsync(5_001);
      expect(await done).toBe(true);
      expect(order).toEqual(['DELETE /api/plugin-secrets?plugin=nextcloud&credential=cloud']);
    } finally {
      vi.useRealTimers();
    }
  });

  it('is not called back when the plugin disconnects the account itself', async () => {
    const hook = vi.fn();
    appLifecycleHooks.onDisconnect.register('nextcloud', hook);
    await proxyDisconnect(proxied, ['cloud']);
    expect(hook).not.toHaveBeenCalled();
    expect(order).toEqual(['DELETE /api/plugin-secrets?plugin=nextcloud&credential=cloud']);
  });

  it('needs http:proxy', () => {
    expect(mayRegisterHook(proxied, 'onDisconnect')).toBe(true);
    expect(mayRegisterHook({ ...proxied, permissions: [] }, 'onDisconnect')).toBe(false);
  });
});
