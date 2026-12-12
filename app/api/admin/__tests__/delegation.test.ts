// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import { GET, PUT } from '../v1/delegation/route';
import { GET as audit } from '../v1/audit/route';
import { GET as report } from '../v1/reports/delegation/route';
import { GET as access } from '../v1/access/route';
import { GET as sessions } from '../v1/sessions/route';
import { createAdminSession, requireAdminAuth, verifyCurrentAdminSession } from '@/lib/admin/session';
import { getDelegation } from '@/lib/admin/delegation';
import { resetAdminCacheForTests } from '@/lib/admin/password';
import { setStoreForTests } from '@/lib/shared-store';
import { separateFakeStore } from '@/lib/admin/__tests__/shared-store-fake';

const issuer = 'https://mail.example.org';
const identity = { account: 'Jo', issuer, providerGroups: ['Operations'], groups: [] };
let token: string;
vi.mock('next/headers', () => ({
  cookies: async () => ({ get: () => ({ value: token }), delete: vi.fn() }),
  headers: async () => new Headers(),
}));
vi.mock('@/lib/auth/session-secret', () => ({ getSessionSecret: () => 'synthetic-only'.repeat(4) }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => key === 'jmapServerUrl' ? issuer : fallback,
  },
}));

const url = 'https://webmail.example.org/api/admin/v1/delegation';
const grant = { id: 'ops', role: 'auditor', issuer, kind: 'idp', principal: 'Operations', scope: {} };
function save(version: string | null, assignments = [grant], query = '') {
  return PUT(new Request(url + query, {
    method: 'PUT', body: JSON.stringify({ version, policy: { roles: [], assignments } }),
  }));
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'admin-access-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('ADMIN_DELEGATION', 'true');
  token = createAdminSession();
});
afterEach(async () => {
  setStoreForTests(null);
  resetAdminCacheForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

it.each(['local', 'shared'])('limits delegated sessions across permission changes in %s mode', async mode => {
  if (mode === 'shared') setStoreForTests(separateFakeStore(dir));
  const owner = token;
  const inspect = () => access(new Request('https://webmail.example.org/api/admin/v1/access'));
  expect(await (await inspect()).json()).toMatchObject({ fullAccess: true, permissions: ['*'] });
  const now = Math.floor(Date.now() / 1000);
  expect((await save(null, [grant], '?dryRun=1')).status).toBe(400);
  expect((await save(null, [grant], '?dryrun=true')).status).toBe(400);
  expect((await save(null, [grant], '?dryRun=true')).status).toBe(200);
  expect(await getDelegation(identity, now)).toBeUndefined();
  const response = await save(null);
  expect(response.status).toBe(200);
  const { version } = await response.json();
  expect((await save(null)).status).toBe(409);
  expect(await getDelegation({ ...identity, providerGroups: [] }, now)).toBeUndefined();
  const delegation = await getDelegation(identity, now);
  expect(delegation?.permissions).toEqual(['audit.view']);
  token = createAdminSession(0, { name: 'Jo', slot: 1, via: 'group', delegation });
  const reader = token;
  const current = await inspect();
  expect(current.headers.get('cache-control')).toBe('no-store');
  expect(await current.json()).toEqual({
    fullAccess: false, permissions: ['audit.view'], scope: 'installation', expires: delegation!.expires,
  });
  expect(await verifyCurrentAdminSession(token)).toBeNull();
  expect((await GET(new Request(url))).status).toBe(403);
  expect((await save(version, [])).status).toBe(403);
  expect((await sessions(new Request('https://webmail.example.org/api/admin/v1/sessions'))).status).toBe(403);
  expect((await audit(new NextRequest('https://webmail.example.org/api/admin/audit'))).status).toBe(200);
  expect((await audit(new NextRequest('https://webmail.example.org/api/admin/audit?format=csv'))).status).toBe(403);
  token = owner;
  expect((await save(version, [])).status).toBe(200);
  token = reader;
  expect((await inspect()).status).toBe(401);
  expect(await requireAdminAuth(new Request(url), 'audit.view')).toHaveProperty('error.status', 401);
  token = owner;
  expect((await GET(new Request(url))).status).toBe(200);
});

it('separates viewing and exporting grants, filters deadlines, escapes CSV and paginates reports', async () => {
  const request = (query = '') => report(new Request('https://webmail.example.org/api/admin/v1/reports/delegation' + query));
  const owner = token;
  const assignments = Array.from({ length: 60 }, (_, i) => ({
    ...grant, id: 'ops-' + i, role: 'reader', principal: i === 0 ? '=example' : 'Team ' + i,
    ...(i === 0 && { expires: 10 }),
  }));
  const response = await PUT(new Request(url, { method: 'PUT', body: JSON.stringify({
    version: null,
    policy: { roles: [{ id: 'reader', name: 'Report reader', permissions: ['roles.view'] }], assignments },
  }) }));
  expect(response.status).toBe(200);
  const delegation = await getDelegation({ ...identity, providerGroups: ['Team 1'] }, Math.floor(Date.now() / 1000));
  expect(delegation?.permissions).toEqual(['roles.view']);
  token = createAdminSession(0, { name: 'Jo', slot: 1, via: 'group', delegation });
  expect((await request('?format=csv')).status).toBe(403);
  expect((await request('?format=json')).status).toBe(403);
  expect((await GET(new Request(url))).status).toBe(403);
  const page = await (await request('?page=2')).json();
  expect(page.total).toBe(60);
  expect(page.rows).toHaveLength(10);
  expect((await (await request('?state=expired')).json()).total).toBe(1);
  token = owner;
  expect((await request('?format=csv&page=1')).status).toBe(400);
  const file = await request('?format=csv');
  expect(file.headers.get('cache-control')).toBe('no-store');
  expect(await file.text()).toContain("'=example");
  expect((await (await request('?format=json&state=current')).json()).rows).toHaveLength(59);
});
