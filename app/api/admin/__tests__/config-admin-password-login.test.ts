// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// PATCH and DELETE /api/admin/config and `adminPasswordLogin`. With the
// shared admin password turned off, mail accounts are the only way into the
// dashboard, so no change may leave them unable to open it, and only a
// session a mail account opened may turn the password off.

const session = vi.hoisted(() => ({ slot: undefined as number | undefined }));
const password = vi.hoisted(() => ({ set: true }));
vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ payload: { role: 'admin', ...(session.slot === undefined ? {} : { slot: session.slot, server: 'https://mail.example.com' }) } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));
vi.mock('@/lib/admin/password', () => ({
  initAdminPassword: vi.fn(async () => true),
  isAdminEnabled: () => password.set,
}));

import { configManager } from '@/lib/admin/config-manager';
import { DELETE, PATCH } from '@/app/api/admin/config/route';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-admin-password-login-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function start(stored: Record<string, unknown> = {}) {
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jmapServerUrl: 'https://mail.example.com', ...stored }));
  await configManager.load();
}

beforeEach(async () => {
  session.slot = undefined;
  password.set = true;
  for (const name of ['JMAP_SERVER_URL', 'JMAP_SERVERS', 'ALLOW_CUSTOM_JMAP_ENDPOINT']) vi.stubEnv(name, undefined);
  vi.stubEnv('ADMIN_PASSWORD_LOGIN', '');
  vi.stubEnv('STALWART_ADMIN_ACCESS', '');
  delete process.env.ADMIN_PASSWORD_LOGIN;
  delete process.env.STALWART_ADMIN_ACCESS;
  await start();
});

async function call(method: 'PATCH' | 'DELETE', body: Record<string, unknown>) {
  const handler = method === 'PATCH' ? PATCH : DELETE;
  const res = await handler(new NextRequest('https://webmail.example.com/api/admin/config', {
    method,
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

describe('turning the admin password off', () => {
  it('is refused from a session the password opened', async () => {
    const res = await call('PATCH', { adminPasswordLogin: false });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Sign in to the dashboard with your mail account first/);
    expect(configManager.get('adminPasswordLogin')).toBe(true);
  });

  it('works from a session a mail account opened', async () => {
    session.slot = 0;
    expect((await call('PATCH', { adminPasswordLogin: false })).status).toBe(200);
    expect(configManager.get('adminPasswordLogin')).toBe(false);
  });

  it('is refused while mail accounts cannot open the dashboard', async () => {
    session.slot = 0;
    await start({ stalwartAdminAccess: 'password' });
    expect((await call('PATCH', { adminPasswordLogin: false })).status).toBe(400);
    await start({ allowCustomJmapEndpoint: true });
    expect((await call('PATCH', { adminPasswordLogin: false })).status).toBe(400);
    expect(configManager.get('adminPasswordLogin')).toBe(true);
  });

  it('is refused together with a change that closes the mail accounts\' way in', async () => {
    session.slot = 0;
    const res = await call('PATCH', { adminPasswordLogin: false, stalwartAdminAccess: 'off' });
    expect(res.status).toBe(400);
    expect(configManager.get('adminPasswordLogin')).toBe(true);
    expect(configManager.get('stalwartAdminAccess')).toBe('auto');
  });

  it('refuses a value that is not true or false', async () => {
    session.slot = 0;
    expect((await call('PATCH', { adminPasswordLogin: 'no' })).status).toBe(400);
  });
});

describe('while the admin password is off', () => {
  beforeEach(async () => {
    await start({ adminPasswordLogin: false });
  });

  it('keeps Stalwart admin accounts on Automatic', async () => {
    const res = await call('PATCH', { stalwartAdminAccess: 'password' });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/Turn it back on before changing this/);
    expect(configManager.get('stalwartAdminAccess')).toBe('auto');
  });

  it('keeps custom JMAP endpoints off', async () => {
    expect((await call('PATCH', { allowCustomJmapEndpoint: true })).status).toBe(400);
    expect(configManager.get('allowCustomJmapEndpoint')).toBe(false);
  });

  it('does not let a revert fall back to a value that closes the way in', async () => {
    await start({ adminPasswordLogin: false, stalwartAdminAccess: 'auto' });
    process.env.STALWART_ADMIN_ACCESS = 'off';
    expect((await call('DELETE', { key: 'stalwartAdminAccess' })).status).toBe(400);
    expect(configManager.get('stalwartAdminAccess')).toBe('auto');
  });

  it('lets other settings be saved', async () => {
    expect((await call('PATCH', { appName: 'Mail' })).status).toBe(200);
  });

  it('can be turned back on from any session, both settings at once too', async () => {
    expect((await call('PATCH', { adminPasswordLogin: true, stalwartAdminAccess: 'password' })).status).toBe(200);
    expect(configManager.get('adminPasswordLogin')).toBe(true);
    expect(configManager.get('stalwartAdminAccess')).toBe('password');
  });
});

describe('reverting adminPasswordLogin', () => {
  it('follows the rule for turning it off when the environment says off', async () => {
    await start({ adminPasswordLogin: true });
    process.env.ADMIN_PASSWORD_LOGIN = 'false';
    expect((await call('DELETE', { key: 'adminPasswordLogin' })).status).toBe(400);
    session.slot = 0;
    expect((await call('DELETE', { key: 'adminPasswordLogin' })).status).toBe(200);
    expect(configManager.get('adminPasswordLogin')).toBe(false);
  });

  it('is free when it turns the password back on', async () => {
    await start({ adminPasswordLogin: false });
    expect((await call('DELETE', { key: 'adminPasswordLogin' })).status).toBe(200);
    expect(configManager.get('adminPasswordLogin')).toBe(true);
  });
});

describe('a revert without an admin password, from a session a mail account opened', () => {
  const servers = [{ id: 'own', label: 'Own', url: 'https://mail.example.com' }];

  beforeEach(() => {
    session.slot = 0;
    password.set = false;
  });

  it.each([
    ['the server URL', 'jmapServerUrl', {}, {}],
    ['the server list', 'jmapServers', { jmapServerUrl: '', jmapServers: servers }, {}],
    ['custom JMAP endpoints', 'allowCustomJmapEndpoint', { allowCustomJmapEndpoint: false }, { ALLOW_CUSTOM_JMAP_ENDPOINT: 'true' }],
    ['Stalwart admin access', 'stalwartAdminAccess', { stalwartAdminAccess: 'auto' }, { STALWART_ADMIN_ACCESS: 'off' }],
  ])('is refused for %s when it would lock the admin out', async (_what, key, stored, env) => {
    await start(stored);
    for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
    const before = configManager.get(key);
    const res = await call('DELETE', { key });
    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/admin password/i);
    expect(configManager.get(key)).toEqual(before);
  });

  it('works when the setting falls back to the same server', async () => {
    vi.stubEnv('JMAP_SERVER_URL', 'https://mail.example.com');
    expect((await call('DELETE', { key: 'jmapServerUrl' })).status).toBe(200);
  });
});

describe('reverting the server list', () => {
  it('is refused while a domain signs in to one of its servers', async () => {
    await start({
      jmapServers: [{ id: 'org1', label: 'Org 1', url: 'https://jmap.org1.example' }],
      domainBranding: [{ host: 'mail.org1.example', loginServerId: 'org1' }],
    });
    const res = await call('DELETE', { key: 'jmapServers' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('mail.org1.example');
  });
});
