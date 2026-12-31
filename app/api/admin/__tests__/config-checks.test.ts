// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// What PATCH /api/admin/config checks before it stores a setting.

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ payload: { role: 'admin' } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));

import { configManager } from '@/lib/admin/config-manager';
import { PATCH } from '@/app/api/admin/config/route';

const MAIL = 'https://mail.example.com';
const OTHER = 'https://other.example.com/jmap';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-config-checks-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('THEME_FONTS', undefined);
  vi.stubEnv('TRUSTED_AUTHSERV_IDS', undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});

async function patch(body: Record<string, unknown>) {
  const res = await PATCH(new NextRequest('https://webmail.example.com/api/admin/config', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }));
  return { status: res.status, body: await res.json() as Record<string, unknown> };
}

describe('saving adminAccounts', () => {
  // PATCH /api/admin/config checks `adminAccounts`: every entry names an
  // account and one of the configured mail servers.

  beforeEach(async () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({
      jmapServerUrl: MAIL,
      jmapServers: [{ id: 'other', label: 'Other', url: OTHER }],
    }));
    await configManager.load();
  });

  it('stores trimmed entries with the server URL as configured, without duplicates', async () => {
    const res = await patch({
      adminAccounts: [
        { serverUrl: 'https://MAIL.example.com/', account: '  alice@example.com ' },
        { serverUrl: MAIL, account: 'ALICE@example.com' },
        { serverUrl: OTHER, account: 'alice@example.com' },
      ],
    });
    expect(res.status).toBe(200);
    expect(configManager.get('adminAccounts')).toEqual([
      { serverUrl: MAIL, account: 'alice@example.com' },
      { serverUrl: OTHER, account: 'alice@example.com' },
    ]);
  });

  it('refuses a value that is not a list', async () => {
    const res = await patch({ adminAccounts: { serverUrl: MAIL, account: 'alice' } });
    expect(res.status).toBe(400);
    expect(configManager.get('adminAccounts')).toEqual([]);
  });

  it.each([
    ['an empty account', { serverUrl: MAIL, account: '   ' }],
    ['a missing account', { serverUrl: MAIL }],
    ['an account that is too long', { serverUrl: MAIL, account: 'a'.repeat(257) }],
    ['a server that is not configured', { serverUrl: 'https://elsewhere.example.com', account: 'alice' }],
    ['no server', { account: 'alice' }],
    ['something that is not an entry', 'alice'],
  ])('refuses %s', async (_name, entry) => {
    const res = await patch({ adminAccounts: [{ serverUrl: MAIL, account: 'bob' }, entry] });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Each admin account needs an account name and one of the configured mail servers.');
    expect(configManager.get('adminAccounts')).toEqual([]);
  });

  it('checks against the servers saved in the same request', async () => {
    const res = await patch({
      jmapServers: [{ id: 'new', label: 'New', url: 'https://new.example.com' }],
      adminAccounts: [{ serverUrl: 'https://new.example.com', account: 'alice' }],
    });
    expect(res.status).toBe(200);
    expect(configManager.get('adminAccounts')).toEqual([{ serverUrl: 'https://new.example.com', account: 'alice' }]);

    const removed = await patch({
      jmapServers: [],
      adminAccounts: [{ serverUrl: 'https://new.example.com', account: 'alice' }],
    });
    expect(removed.status).toBe(400);
  });
});

describe('saving theme fonts', () => {
  // PATCH /api/admin/config stores the fonts for themes (#1277) as the layout
  // will use them, and refuses a font it would leave out, naming it.

  beforeEach(async () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({}));
    await configManager.load();
  });

  it('stores the fonts, trimmed', async () => {
    const res = await patch({ themeFonts: [{ family: ' Brand ', src: '/fonts/brand.woff2', weight: '400', style: '' }] });
    expect(res.status).toBe(200);
    expect(configManager.get('themeFonts')).toEqual([{ family: 'Brand', src: '/fonts/brand.woff2', weight: '400' }]);
  });

  it('refuses a font from another host and stores nothing', async () => {
    const res = await patch({ themeFonts: [{ family: 'Brand', src: 'https://cdn.example.com/brand.woff2' }] });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('https://cdn.example.com/brand.woff2');
    expect(configManager.get('themeFonts', [])).toEqual([]);
  });

  it('refuses a value that is not a list', async () => {
    expect((await patch({ themeFonts: 'Brand' })).status).toBe(400);
  });

  it('stores an empty list', async () => {
    expect((await patch({ themeFonts: [] })).status).toBe(200);
    expect(configManager.get('themeFonts')).toEqual([]);
  });
});

describe('saving trusted mail servers', () => {
  // PATCH /api/admin/config refuses trusted mail servers that aren't
  // hostnames: they are matched exactly, so a wildcard would trust nothing.

  beforeEach(async () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({}));
    await configManager.load();
  });

  it('stores a list of hostnames', async () => {
    const res = await patch({ trustedAuthservIds: 'mx.google.com, gateway.example.com' });
    expect(res.status).toBe(200);
    expect(configManager.get('trustedAuthservIds')).toBe('mx.google.com, gateway.example.com');
  });

  it('refuses a wildcard or anything else that is not a hostname, naming it', async () => {
    const res = await patch({ trustedAuthservIds: 'mx.google.com, *.example.com, mail example' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('*.example.com');
    expect(configManager.get('trustedAuthservIds', '')).toBe('');
  });

  it('refuses a value that is not a string', async () => {
    expect((await patch({ trustedAuthservIds: ['mx.google.com'] })).status).toBe(400);
  });
});

describe('the server a domain signs in to (#2273)', () => {
  const ORG1 = { id: 'org1', label: 'Org 1', url: 'https://jmap.org1.example' };
  const ORG2 = { id: 'org2', label: 'Org 2', url: 'https://jmap.org2.example' };
  const BRIDGE = { id: 'bridge', label: 'Bridge', url: 'https://bridge.example', extraAccountOnly: true };
  const bound = (loginServerId: unknown) => ({ host: 'mail.org1.example', loginServerId });

  beforeEach(async () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jmapServers: [ORG1, ORG2, BRIDGE], domainBranding: [bound('org1')] }));
    await configManager.load();
  });

  it('is saved when the list has it, also with a list sent along', async () => {
    expect((await patch({ domainBranding: [bound('org2')] })).status).toBe(200);
    expect(configManager.get('domainBranding')).toEqual([bound('org2')]);
    expect((await patch({ domainBranding: [bound('org3')], jmapServers: [{ ...ORG2, id: 'org3' }] })).status).toBe(200);
  });

  it.each([['unknown', 'org9'], ['an extra account only', 'bridge'], ['not an id', 7]])('is refused when it is %s', async (_, id) => {
    const res = await patch({ domainBranding: [bound(id)] });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('mail.org1.example');
    expect(configManager.get('domainBranding')).toEqual([bound('org1')]);
  });

  it('keeps its server in the list, while others can go', async () => {
    expect((await patch({ jmapServers: [ORG2] })).status).toBe(400);
    expect((await patch({ jmapServers: [{ ...ORG1, extraAccountOnly: true }] })).status).toBe(400);
    expect((await patch({ jmapServers: [ORG1] })).status).toBe(200);
  });
});

describe('saving adminGroups', () => {
  // PATCH /api/admin/config checks `adminGroups` and `adminGroupsClaim`: a
  // value that is not a list of names would be read as no groups at sign-in,
  // so it is refused here, where the admin sees it.

  beforeEach(async () => {
    writeFileSync(path.join(dir, 'config.json'), JSON.stringify({ jmapServerUrl: 'https://mail.example.com' }));
    await configManager.load();
  });

  it('stores the names trimmed, without empty ones or duplicates', async () => {
    const res = await patch({ adminGroups: [' mail-admins ', '', 'ops', 'mail-admins'] });
    expect(res.status).toBe(200);
    expect(configManager.get('adminGroups')).toEqual(['mail-admins', 'ops']);
  });

  it('refuses a single name instead of a list', async () => {
    const res = await patch({ adminGroups: 'mail-admins' });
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

describe('saving the login welcome', () => {
  it('refuses a title or text that is not a string', async () => {
    for (const key of ['loginWelcomeTitle', 'loginWelcomeText']) {
      expect((await patch({ [key]: 42 })).status).toBe(400);
    }
  });
});
