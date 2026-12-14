// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// PATCH /api/admin/config checks `adminGroups` and `adminGroupsClaim`: a
// value that is not a list of names would be read as no groups at sign-in,
// so it is refused here, where the admin sees it.

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ payload: { role: 'admin', slot: 0 } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));

import { configManager } from '@/lib/admin/config-manager';
import { PATCH } from '@/app/api/admin/config/route';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-admin-groups-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jmapServerUrl: 'https://mail.example.com' }));
  await configManager.load();
});

async function patch(body: Record<string, unknown>) {
  const res = await PATCH(new NextRequest('https://webmail.example.com/api/admin/config', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

describe('saving adminGroups', () => {
  it('stores the names trimmed, without empty ones or duplicates', async () => {
    const res = await patch({ adminGroups: [' mail-admins ', '', 'ops', 'mail-admins'] });
    expect(res.status).toBe(200);
    expect(configManager.get('adminGroups')).toEqual(['mail-admins', 'ops']);
  });

  it.each([
    ['a single name instead of a list', 'mail-admins'],
    ['an entry that is not a name', ['mail-admins', { name: 'ops' }]],
    ['a name that is too long', ['a'.repeat(257)]],
    ['more groups than the limit', Array.from({ length: 51 }, (_, i) => `g${i}`)],
  ])('refuses %s', async (_name, value) => {
    const res = await patch({ adminGroups: value });
    expect(res.status).toBe(400);
    expect(configManager.get('adminGroups')).toEqual([]);
  });

  it('stores the claim name trimmed and refuses one that is not text', async () => {
    expect((await patch({ adminGroupsClaim: ' realm_access.roles ' })).status).toBe(200);
    expect(configManager.get('adminGroupsClaim')).toBe('realm_access.roles');
    expect((await patch({ adminGroupsClaim: ['groups'] })).status).toBe(400);
    expect(configManager.get('adminGroupsClaim')).toBe('realm_access.roles');
  });
});
