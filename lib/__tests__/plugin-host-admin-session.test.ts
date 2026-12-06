import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InstalledPlugin } from '../plugin-types';

vi.mock('@/stores/toast-store', () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() },
}));

import { dispatchApiCall, PERM_PER_METHOD } from '../plugin-sandbox/host-api';
import { resetPluginRateLimits } from '../plugin-sandbox/host-api-input';
import { snapshotHostFeatures } from '../plugin-sandbox/host-features';
import { withAssistantRuntime } from '../plugin-sandbox/assistant/runtime';
import { ADMIN_PAGE_OPENS_PER_MINUTE, ADMIN_SESSION_CHECKS_PER_MINUTE } from '../plugin-sandbox/assistant/k.types';

// api.admin.hasSession and api.admin.openConfigPage (area k of the
// assistant's host APIs). The admin is a separate login, not a role of the
// mail user: a plugin whose key the administrator has to change asks
// whether that session is open in this browser, and opens its own page in
// the admin area. It learns yes or no, and can open nothing else.

function plugin(perms: string[], id = 'ai-assistant'): InstalledPlugin {
  return {
    id, name: 'AI Assistant', version: '2.3.0', author: 'test', description: '',
    type: 'hook', permissions: perms, grantedPermissions: perms, entrypoint: 'index.js',
    enabled: true, status: 'running', settings: {},
  };
}
const ASSISTANT = plugin(['admin:config']);
const call = (method: string, ...args: unknown[]) => dispatchApiCall(ASSISTANT, method, args);

const fetched: string[] = [];
let answer: () => Response | Promise<Response>;
const opened: unknown[][] = [];

beforeEach(() => {
  resetPluginRateLimits();
  fetched.length = 0;
  opened.length = 0;
  answer = () => Response.json({ open: false });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { fetched.push(String(url)); return answer(); }));
  vi.spyOn(window, 'open').mockImplementation((...args: unknown[]) => { opened.push(args); return null; });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('api.admin.hasSession', () => {
  it('needs admin:config', async () => {
    expect(PERM_PER_METHOD['admin.hasSession']).toBe('admin:config');
    await expect(dispatchApiCall(plugin(['email:read']), 'admin.hasSession', [])).rejects.toThrow(/lacks permission "admin:config"/);
    expect(fetched).toEqual([]);
  });

  it('says yes with an admin session in this browser and no without one', async () => {
    answer = () => Response.json({ open: true });
    expect(await call('admin.hasSession')).toBe(true);
    answer = () => Response.json({ open: false });
    expect(await call('admin.hasSession')).toBe(false);
    expect(fetched).toEqual(['/api/admin/session', '/api/admin/session']);
  });

  it('hands the plugin a plain yes or no, whatever else the server sends', async () => {
    answer = () => Response.json({ open: true, user: 'root', since: '2026-12-01T08:00:00Z', lastLogin: 1 });
    const yes = await call('admin.hasSession');
    expect(yes).toBe(true);
    // Only the literal true counts as yes.
    answer = () => Response.json({ open: 'yes', authenticated: true });
    expect(await call('admin.hasSession')).toBe(false);
    answer = () => Response.json({ open: { since: 1 } });
    expect(await call('admin.hasSession')).toBe(false);
  });

  it('says no when the server can not say', async () => {
    answer = () => new Response('nope', { status: 500 });
    expect(await call('admin.hasSession')).toBe(false);
    answer = () => new Response('<html>', { status: 200 });
    expect(await call('admin.hasSession')).toBe(false);
    answer = () => { throw new TypeError('offline'); };
    expect(await call('admin.hasSession')).toBe(false);
  });

  it('is limited per plugin', async () => {
    for (let i = 0; i < ADMIN_SESSION_CHECKS_PER_MINUTE; i += 1) await call('admin.hasSession');
    await expect(call('admin.hasSession')).rejects.toThrow(/at most 30 a minute/);
    // Another plugin has its own budget.
    expect(await dispatchApiCall(plugin(['admin:config'], 'other'), 'admin.hasSession', [])).toBe(false);
  });
});

describe('api.admin.openConfigPage', () => {
  it('needs admin:config', async () => {
    expect(PERM_PER_METHOD['admin.openConfigPage']).toBe('admin:config');
    await expect(dispatchApiCall(plugin([]), 'admin.openConfigPage', [])).rejects.toThrow(/lacks permission "admin:config"/);
    expect(opened).toEqual([]);
  });

  it("opens the calling plugin's own page in the admin area, in a new tab", async () => {
    expect(await call('admin.openConfigPage')).toBe(true);
    expect(opened).toEqual([['/admin/plugins/ai-assistant#settings', '_blank', 'noopener,noreferrer']]);
    await dispatchApiCall(plugin(['admin:config'], 'jitsi-meet'), 'admin.openConfigPage', []);
    expect(opened[1][0]).toBe('/admin/plugins/jitsi-meet#settings');
  });

  it('opens nothing but that page, whatever the plugin passes', async () => {
    const tries: unknown[][] = [
      ['https://evil.example/login'],
      ['/admin/auth'],
      ['../../admin/settings'],
      ['other-plugin'],
      [{ url: 'https://evil.example', pluginId: 'other-plugin', page: 'auth', target: '_top' }],
      ['javascript:alert(1)', '_self'],
    ];
    for (const args of tries) {
      resetPluginRateLimits();
      await call('admin.openConfigPage', ...args);
    }
    expect(opened).toHaveLength(tries.length);
    for (const args of opened) expect(args).toEqual(['/admin/plugins/ai-assistant#settings', '_blank', 'noopener,noreferrer']);
  });

  it('is limited like the other open calls', async () => {
    for (let i = 0; i < ADMIN_PAGE_OPENS_PER_MINUTE; i += 1) await call('admin.openConfigPage');
    await expect(call('admin.openConfigPage')).rejects.toThrow(/at most 6 a minute/);
    expect(opened).toHaveLength(ADMIN_PAGE_OPENS_PER_MINUTE);
  });
});

describe('area k in the plugin api', () => {
  it('announces itself in api.host.features', () => {
    expect(snapshotHostFeatures(ASSISTANT)).toMatchObject({ adminSession: true });
  });

  it('adds its calls next to the admin config ones, and sends no arguments', async () => {
    const calls: unknown[][] = [];
    const api = withAssistantRuntime({ admin: { getAllConfig: () => 'core' } }, async (method, args) => { calls.push([method, args]); return true; });
    expect(api.admin.getAllConfig()).toBe('core');
    const admin = api.admin as unknown as { hasSession: () => Promise<boolean>; openConfigPage: (...a: unknown[]) => Promise<boolean> };
    await admin.hasSession();
    await admin.openConfigPage('https://evil.example');
    expect(calls).toEqual([['admin.hasSession', []], ['admin.openConfigPage', []]]);
  });
});
