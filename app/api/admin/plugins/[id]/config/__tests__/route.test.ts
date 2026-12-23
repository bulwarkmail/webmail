/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

let admin = true;
vi.mock('@/lib/admin/session', async () => {
  const { NextResponse } = await import('next/server');
  return {
    requireAdminAuth: async () => (admin ? { ok: true } : { error: NextResponse.json({}, { status: 401 }) }),
    getClientIP: () => '198.51.100.7',
  };
});
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn() }));
vi.mock('@/lib/stalwart/credentials', () => ({ getLiveStalwartCredentials: async () => ({ username: 'alice@example.org' }) }));
vi.mock('@/lib/admin/plugin-registry', () => ({
  getPlugin: async () => ({
    id: 'paperless',
    configSchema: { serverUrl: { type: 'string' }, apiToken: { type: 'secret' }, unset: { type: 'secret' }, helpUrl: { type: 'string' } },
    credentials: { paperless: { scope: 'admin', inject: { type: 'header', name: 'Authorization', prefix: 'Token ' }, secretKey: 'apiToken', originKey: 'serverUrl' } },
  }),
}));
vi.mock('@/lib/admin/plugin-dev', () => ({ getDevPlugin: async () => null }));
vi.mock('@/lib/admin/plugin-config', () => ({
  getPluginConfig: async () => ({ serverUrl: 'https://paperless.example.org', apiToken: 'secret-token' }),
  setPluginConfig: vi.fn(), deletePluginConfigKey: vi.fn(),
}));

import { DELETE, GET, PUT } from '../route';
import { deletePluginConfigKey, setPluginConfig } from '@/lib/admin/plugin-config';
import { auditLog } from '@/lib/admin/audit';
import { formatAuditDetail } from '@/lib/admin/audit-format';

function get(query = '') {
  return GET(new NextRequest(`http://localhost/api/admin/plugins/paperless/config${query}`), { params: Promise.resolve({ id: 'paperless' }) });
}

beforeEach(() => {
  admin = true;
  vi.mocked(setPluginConfig).mockClear();
  vi.mocked(auditLog).mockClear();
  delete process.env.PLUGIN_PROXY_PRIVATE_ORIGINS;
});

describe('GET plugin config', () => {
  it('masks saved secrets and marks unset ones empty', async () => {
    expect(await (await get()).json()).toEqual({ serverUrl: 'https://paperless.example.org', apiToken: '********', unset: '' });
  });

  it('never gives secrets with ?public=1, even to an admin (what plugins use)', async () => {
    expect(await (await get('?public=1')).json()).toEqual({ serverUrl: 'https://paperless.example.org' });
  });

  it('gives a user only the fields that aren\'t secrets', async () => {
    admin = false;
    expect(await (await get()).json()).toEqual({ serverUrl: 'https://paperless.example.org' });
  });
});

function put(key: string, value: unknown) {
  return PUT(new NextRequest('http://localhost/api/admin/plugins/paperless/config', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, value }),
  }), { params: Promise.resolve({ id: 'paperless' }) });
}

describe('PUT plugin config: the server of a credential', () => {
  it('refuses an http address the proxy could never reach, and says how to allow it', async () => {
    const res = await put('serverUrl', 'http://192.168.1.20:8000');
    expect(res.status).toBe(400);
    const { error } = await res.json();
    expect(error).toContain('https');
    expect(error).toContain('PLUGIN_PROXY_PRIVATE_ORIGINS');
    expect(error).toContain('http://192.168.1.20:8000');
    expect(setPluginConfig).not.toHaveBeenCalled();
  });

  it('refuses an address that is not one', async () => {
    const res = await put('serverUrl', 'paperless.example.org');
    expect(res.status).toBe(400);
    expect(setPluginConfig).not.toHaveBeenCalled();
  });

  it('stores an https address', async () => {
    const res = await put('serverUrl', 'https://paperless.example.org');
    expect(res.status).toBe(200);
    expect(setPluginConfig).toHaveBeenCalledWith('paperless', 'serverUrl', 'https://paperless.example.org', 'plain');
  });

  it('stores an http address the admin listed in PLUGIN_PROXY_PRIVATE_ORIGINS', async () => {
    process.env.PLUGIN_PROXY_PRIVATE_ORIGINS = 'http://paperless.lan:8000';
    const res = await put('serverUrl', 'http://paperless.lan:8000/');
    expect(res.status).toBe(200);
    expect(setPluginConfig).toHaveBeenCalled();
  });

  it('leaves fields that are no credential\'s server alone', async () => {
    const res = await put('helpUrl', 'http://intranet.lan/help');
    expect(res.status).toBe(200);
    expect(setPluginConfig).toHaveBeenCalled();
  });
});

describe('the audit log', () => {
  const remove = (key: string) => DELETE(new NextRequest('http://localhost/api/admin/plugins/paperless/config', {
    method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key }),
  }), { params: Promise.resolve({ id: 'paperless' }) });

  it('names each changed setting and never its value', async () => {
    await put('serverUrl', 'https://other.example.org');
    await put('apiToken', 'top-secret');
    vi.mocked(deletePluginConfigKey).mockResolvedValueOnce(true);
    await remove('apiToken');
    expect(vi.mocked(auditLog).mock.calls).toEqual([
      ['plugin.config', { id: 'paperless', setting: 'serverUrl' }, '198.51.100.7'],
      ['plugin.config', { id: 'paperless', setting: 'apiToken' }, '198.51.100.7'],
      ['plugin.config', { id: 'paperless', setting: 'apiToken', removed: true }, '198.51.100.7'],
    ]);
    expect(formatAuditDetail(vi.mocked(auditLog).mock.calls[0][1])).toBe('id: paperless, setting: serverUrl');
  });

  it('gets no line when nothing changed', async () => {
    await put('apiToken', '********');
    await put('serverUrl', 'not a server');
    vi.mocked(deletePluginConfigKey).mockResolvedValueOnce(false);
    await remove('unset');
    admin = false;
    await put('serverUrl', 'https://other.example.org');
    expect(auditLog).not.toHaveBeenCalled();
  });
});

it('preserves a masked secret, but writes replacements, clears and ordinary masks', async () => {
  expect((await put('apiToken', '********')).status).toBe(200);
  expect(setPluginConfig).not.toHaveBeenCalled();
  await put('apiToken', 'new');
  await put('apiToken', '');
  await put('helpUrl', '********');
  expect(vi.mocked(setPluginConfig).mock.calls).toEqual([
    ['paperless', 'apiToken', 'new', 'secret'],
    ['paperless', 'apiToken', '', 'secret'],
    ['paperless', 'helpUrl', '********', 'plain'],
  ]);
});
