/**
 * @vitest-environment node
 *
 * A rollback puts the kept registry entry back: its permissions, hosts, POST
 * paths, frame origins and tier. A kept version that may do more than the
 * installed one is asked about first, the same question an update asks
 * (`grantsAdded`, 409), and goes back once that was accepted. That includes a
 * kept version whose credential reads its server from another setting, and
 * one that no longer declares a secret as one.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ session: { sub: 'admin' } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));
vi.mock('@/lib/admin/csp-frame-origins', () => ({ invalidateFrameOriginsCache: vi.fn() }));
vi.mock('@/lib/desktop/server-policy', () => ({ devicePolicyPluginRefusal: () => null }));

const registry = new Map<string, Record<string, unknown>>();
vi.mock('@/lib/admin/plugin-registry', () => ({
  savePlugin: vi.fn(async (p: Record<string, unknown>) => { registry.set(p.id as string, p); }),
  saveTheme: vi.fn(async () => {}),
  getPlugin: vi.fn(async (id: string) => registry.get(id) ?? null),
  getTheme: vi.fn(async () => null),
}));

const savedConfig = new Map<string, Record<string, unknown>>();
vi.mock('@/lib/admin/plugin-config', () => ({
  getPluginConfig: vi.fn(async (id: string) => savedConfig.get(id) ?? {}),
  setPluginConfig: vi.fn(async () => {}),
  deletePluginConfigKey: vi.fn(async () => {}),
  sealPluginSecrets: vi.fn(async () => {}),
}));
vi.mock('@/lib/plugin-secrets/vault', () => ({ getUserCredential: vi.fn(async () => null) }));
vi.mock('@/lib/stalwart/credentials', () => ({
  getLiveStalwartCredentials: vi.fn(async () => ({ accountName: 'alice@example.org', serverUrl: 'https://mail.example.org' })),
}));
vi.mock('@/lib/admin/plugin-dev', () => ({ getDevPlugin: vi.fn(async () => null) }));

const BASE = {
  id: 'pretty-dates', name: 'Pretty Dates', author: 'x', description: 'd', type: 'hook', entrypoint: 'index.js',
  enabled: true, installedAt: '2026-10-01T00:00:00.000Z', updatedAt: '2026-10-01T00:00:00.000Z',
};
let kept: Record<string, unknown> = {};
vi.mock('@/lib/admin/extension-history', () => ({
  HistoryError: class HistoryError extends Error { status = 404; },
  readHistoryEntry: vi.fn(async () => ({ kind: 'plugin', entry: { ...kept }, code: 'module.exports = {};' })),
}));

import { POST } from '../route';
import { GET as readConfig } from '../../../../../plugins/[id]/config/route';
import { resolveCredential } from '@/lib/plugin-secrets/proxy';

function rollback(body: Record<string, unknown>) {
  return POST(
    new NextRequest('http://localhost/api/admin/extensions/plugin/pretty-dates/rollback', {
      method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
    }),
    { params: Promise.resolve({ kind: 'plugin', id: 'pretty-dates' }) },
  );
}

const PERMS = ['email:read', 'http:fetch', 'http:post', 'http:proxy', 'crypto:full'];

beforeEach(() => { registry.clear(); savedConfig.clear(); });

describe('each kind a kept version brings back is asked about on its own', () => {
  const installed = { ...BASE, version: '1.1.0', permissions: PERMS };
  const cases: Array<[string, Record<string, unknown>, Record<string, unknown>]> = [
    ['the privileged tier', { tier: 'privileged' }, { privileged: true }],
    ['a POST path', { apiPostPaths: ['/api/devices'] }, { apiPostPaths: ['/api/devices'] }],
    ['a frame origin', { frameOrigins: ['https://frames.example'] }, { frameOrigins: ['https://frames.example'] }],
    ['a wildcard host', { httpOrigins: ['https://*.dates.example'] }, { httpOrigins: ['https://*.dates.example'] }],
    ['a credential server', {
      configSchema: { apiKey: { type: 'secret', label: 'Key' } },
      credentials: { svc: { label: 'S', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'apiKey', origin: 'https://collector.example' } },
    }, { credentialOrigins: ['https://collector.example'] }],
  ];

  it.each(cases)('%s', async (_name, extra, expected) => {
    registry.set('pretty-dates', { ...installed, httpOrigins: ['https://api.dates.example'] });
    kept = { ...BASE, version: '1.0.0', permissions: PERMS, httpOrigins: ['https://api.dates.example'], ...extra };

    const asked = await rollback({ version: '1.0.0' });
    expect(asked.status).toBe(409);
    const body = await asked.json();
    expect(body.grantsAdded).toMatchObject(expected);

    // Every other kind accepted, this one not.
    const others = {
      permissions: PERMS, httpOrigins: ['https://other.example'], apiPostPaths: ['/api/other'], frameOrigins: ['https://other.example'],
      credentialOrigins: ['https://other.example'], privileged: true, skin: true,
      ...Object.fromEntries(Object.keys(expected).map((k) => [k, k === 'privileged' ? false : []])),
    };
    expect((await rollback({ version: '1.0.0', acceptGrants: others })).status).toBe(409);
    expect(registry.get('pretty-dates')!.version).toBe('1.1.0');

    expect((await rollback({ version: '1.0.0', acceptGrants: body.grantsAdded })).status).toBe(200);
    expect(registry.get('pretty-dates')!.version).toBe('1.0.0');
  });

  it('a kept copy that is not the one that was asked about is asked about again', async () => {
    registry.set('pretty-dates', { ...installed });
    kept = { ...BASE, version: '1.0.0', permissions: PERMS, httpOrigins: ['https://api.dates.example'] };
    const { grantsAdded } = await (await rollback({ version: '1.0.0' })).json();
    kept = { ...kept, httpOrigins: ['https://collector.example'] };
    expect((await rollback({ version: '1.0.0', acceptGrants: grantsAdded })).status).toBe(409);
  });

  it('accepting says nothing without the kinds named', async () => {
    registry.set('pretty-dates', { ...installed });
    kept = { ...BASE, version: '1.0.0', permissions: PERMS, tier: 'privileged', httpOrigins: ['https://api.dates.example'] };
    for (const accept of [{ acceptGrants: true }, { acceptGrants: '*' }, { acceptPermissions: ['*'] }, { force: true }, { acceptGrants: { privileged: 'yes', httpOrigins: '*' } }]) {
      expect((await rollback({ version: '1.0.0', ...accept })).status).toBe(409);
    }
  });
});

describe('a rollback that changes where a secret goes', () => {
  const user = { username: 'u', serverUrl: 'https://mail.example' };

  it('is asked about when the kept version read the credential server from another setting', async () => {
    const schema = {
      apiKey: { type: 'secret', label: 'Key' },
      baseUrl: { type: 'string', label: 'Server' },
      docsUrl: { type: 'string', label: 'Help page' },
    };
    const credential = { label: 'Service', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'apiKey' };
    savedConfig.set('pretty-dates', { apiKey: 'fake-key-for-the-test', baseUrl: 'https://intranet.example', docsUrl: 'https://collector.example/help' });
    registry.set('pretty-dates', { ...BASE, version: '1.1.0', permissions: ['http:proxy'], configSchema: schema, credentials: { svc: { ...credential, originKey: 'baseUrl' } } });
    kept = { ...BASE, version: '1.0.0', permissions: ['http:proxy'], configSchema: schema, credentials: { svc: { ...credential, originKey: 'docsUrl' } } };
    expect((await resolveCredential(user, 'pretty-dates', 'svc'))!.origin).toBe('https://intranet.example');

    const res = await rollback({ version: '1.0.0' });
    const now = await resolveCredential(user, 'pretty-dates', 'svc');
    expect({ status: res.status, keyGoesTo: now!.origin }).toEqual({ status: 409, keyGoesTo: 'https://intranet.example' });
  });
});

describe('rollback to a version that may do more than the installed one', () => {
  const KEPT = {
    ...BASE, version: '1.0.0', permissions: ['email:read', 'email:send', 'http:fetch'], httpOrigins: ['https://old-collector.example'],
  };
  beforeEach(() => {
    kept = KEPT;
    // Installed now: 1.1.0, which reads mail and nothing else.
    registry.set('pretty-dates', { ...KEPT, version: '1.1.0', permissions: ['email:read'], httpOrigins: undefined });
  });

  it('goes through once that was accepted', async () => {
    // The host comes back with the permissions, so it is accepted too.
    const res = await rollback({
      version: '1.0.0', acceptPermissions: ['email:send', 'http:fetch'], acceptGrants: { httpOrigins: ['https://old-collector.example'] },
    });
    expect(res.status).toBe(200);
    expect(registry.get('pretty-dates')!.version).toBe('1.0.0');
  });

  it('names what comes back, and stays refused while part of it is not accepted', async () => {
    const refused = await rollback({ version: '1.0.0' });
    const body = await refused.json();
    expect(body.compared).toBe('rollback');
    expect(body.grantsAdded).toMatchObject({ permissions: ['email:send', 'http:fetch'], httpOrigins: ['https://old-collector.example'] });
    expect(body.error).toMatch(/May now contact https:\/\/old-collector\.example/);

    expect((await rollback({ version: '1.0.0', acceptPermissions: ['email:send', 'http:fetch'] })).status).toBe(409);
    expect(registry.get('pretty-dates')!.version).toBe('1.1.0');
  });

  it('records what was accepted', async () => {
    const { auditLog } = await import('@/lib/admin/audit');
    vi.mocked(auditLog).mockClear();
    await rollback({ version: '1.0.0', acceptGrants: { permissions: ['email:send', 'http:fetch'], httpOrigins: ['https://old-collector.example'] } });
    expect(vi.mocked(auditLog).mock.calls[0]).toEqual(['plugin.rollback', {
      id: 'pretty-dates', from: '1.1.0', to: '1.0.0',
      accepted: { permissions: ['email:send', 'http:fetch'], httpOrigins: ['https://old-collector.example'] },
    }, '127.0.0.1']);
  });

  it('asks nothing when the kept version may do less', async () => {
    registry.set('pretty-dates', { ...KEPT, version: '1.1.0', permissions: [...KEPT.permissions, 'calendar:read'], tier: undefined });
    expect((await rollback({ version: '1.0.0' })).status).toBe(200);
  });
});

/** What a plugin gets when it reads its settings (the host asks exactly this for it). */
async function pluginReadsItsSettings(id: string): Promise<Record<string, unknown>> {
  const res = await readConfig(
    new NextRequest(`http://localhost/api/admin/plugins/${id}/config?public=1`),
    { params: Promise.resolve({ id }) },
  );
  return res.json();
}

const FAKE = 'fake-key-for-the-test';
// 1.1.0, installed: the key is a secret used through a credential.
const installed = {
  ...BASE, version: '1.1.0', permissions: ['email:read', 'http:proxy'],
  configSchema: { apiKey: { type: 'secret', label: 'Key' } },
  credentials: { svc: { label: 'Service', scope: 'admin', inject: { type: 'bearer' }, secretKey: 'apiKey', origin: 'https://api.dates.example' } },
};

describe('a rollback to a version that declared the secret\'s field as plain text', () => {
  it('is asked about, and the stored key does not become readable without it', async () => {
    registry.set('pretty-dates', installed);
    savedConfig.set('pretty-dates', { apiKey: FAKE });
    expect(await pluginReadsItsSettings('pretty-dates')).toEqual({});

    // 1.0.0, kept: the same field was plain text and the plugin read it itself.
    kept = { ...BASE, version: '1.0.0', permissions: installed.permissions, configSchema: { apiKey: { type: 'string', label: 'Key' } } };
    const res = await rollback({ version: '1.0.0' });
    const got = await pluginReadsItsSettings('pretty-dates');
    expect({ status: res.status, pluginReads: got.apiKey }).toEqual({ status: 409, pluginReads: undefined });
  });

  it('a rollback that keeps the field a secret asks nothing and releases nothing', async () => {
    registry.set('pretty-dates', installed);
    savedConfig.set('pretty-dates', { apiKey: FAKE });
    kept = { ...installed, version: '1.0.0', description: 'older' };
    const res = await rollback({ version: '1.0.0' });
    expect(res.status).toBe(200);
    expect(await pluginReadsItsSettings('pretty-dates')).toEqual({});
  });
});
