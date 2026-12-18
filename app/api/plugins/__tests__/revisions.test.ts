/**
 * @vitest-environment node
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: vi.fn(async () => {}) } }));
const base = { name: 'P', version: '1.0.0', author: 'a', description: 'd', type: 'hook', permissions: [], entrypoint: 'index.js', installedAt: '', updatedAt: '2026-12-01' };
vi.mock('@/lib/admin/plugin-registry', () => ({
  getPluginRegistry: vi.fn(async () => ({
    plugins: [
      { ...base, id: 'guard', enabled: true, configSchema: { threshold: { type: 'number' }, apiKey: { type: 'secret' } } },
      { ...base, id: 'off', enabled: false },
    ],
  })),
}));
vi.mock('@/lib/admin/plugin-dev', () => ({ listDevPlugins: vi.fn(async () => []) }));
vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: vi.fn(async () => false) }));
let stored: Record<string, unknown> = {};
vi.mock('@/lib/admin/plugin-config', () => ({ getPluginConfig: vi.fn(async () => stored) }));

import { GET } from '../revisions/route';

async function revisions(): Promise<Record<string, { config: string }>> {
  const res = await GET(new NextRequest('https://webmail.example/api/plugins/revisions'));
  return ((await res.json()) as { plugins: Record<string, { config: string }> }).plugins;
}

describe('GET /api/plugins/revisions', () => {
  beforeEach(() => { stored = { threshold: 5, apiKey: 'k1', $secret: ['apiKey'] }; });

  it('lists the plugins /api/plugins hands out', async () => {
    expect(Object.keys(await revisions())).toEqual(['guard']);
  });

  it('changes the revision with a setting users may read, not with a secret', async () => {
    const first = (await revisions()).guard.config;
    stored = { threshold: 5, apiKey: 'k2', $secret: ['apiKey'] };
    expect((await revisions()).guard.config).toBe(first);
    stored = { threshold: 6, apiKey: 'k2', $secret: ['apiKey'] };
    expect((await revisions()).guard.config).not.toBe(first);
  });

  it('refuses a caller without a session', async () => {
    const { canSeeInstanceDetails } = await import('@/lib/auth/instance-details');
    vi.mocked(canSeeInstanceDetails).mockResolvedValueOnce(false);
    const res = await GET(new NextRequest('https://webmail.example/api/plugins/revisions'));
    expect(res.status).toBe(401);
  });
});

describe('GET /api/plugins/revisions?known=', () => {
  it('names as gone only the asked ids the server has no more, not those merely turned off', async () => {
    const res = await GET(new NextRequest('https://webmail.example/api/plugins/revisions?known=guard,off,removed,bad%20id'));
    const body = await res.json() as { gone: string[] };
    expect(body.gone).toEqual(['removed']);
  });
});

describe('GET /api/plugins/revisions?known= (stopped)', () => {
  it('names as stopped the asked ids the server still has but no longer hands out', async () => {
    const res = await GET(new NextRequest('https://webmail.example/api/plugins/revisions?known=guard,off,removed'));
    const body = await res.json() as { gone: string[]; stopped: string[] };
    expect(body.stopped).toEqual(['off']);
    expect(body.gone).toEqual(['removed']);
  });
});
