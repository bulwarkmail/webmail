/**
 * @vitest-environment node
 */
import { describe, it, expect, vi } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    getPolicy: vi.fn(() => ({ forceEnabledPlugins: ['policy-forced'] })),
  },
}));
const base = { name: 'P', version: '1.0.0', author: 'a', description: 'd', type: 'hook', permissions: [], entrypoint: 'index.js', enabled: true, installedAt: '', updatedAt: '' };
vi.mock('@/lib/admin/plugin-registry', () => ({
  getPluginRegistry: vi.fn(async () => ({
    plugins: [
      { ...base, id: 'default-on' },
      { ...base, id: 'default-off', defaultOff: true },
      { ...base, id: 'forced', forceEnabled: true, defaultOff: true },
      { ...base, id: 'policy-forced' },
      // What getPluginRegistry makes of an entry whose lists have the wrong shape.
      { ...base, id: 'damaged', damaged: 'permissions is not a list' },
    ],
  })),
  getThemeRegistry: vi.fn(async () => ({ themes: [] })),
}));
vi.mock('@/lib/admin/plugin-dev', () => ({ listDevPlugins: vi.fn(async () => []) }));
vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: vi.fn(async () => false) }));
vi.mock('@/lib/desktop/server-policy', () => ({ pluginRefusedByDevicePolicy: () => false }));

import { GET } from '../route';

describe('GET /api/plugins', () => {
  it('only advertises the public label field of providers with config permission', async () => {
    const { getPluginRegistry } = await import('@/lib/admin/plugin-registry');
    const configSchema = { mailboxDisplayNamesV1: { type: 'string', label: 'Labels', default: '{}' } };
    const provider = { ...base, id: 'public', permissions: ['admin:config'], configSchema };
    vi.mocked(getPluginRegistry).mockResolvedValueOnce({
      plugins: [provider, { ...provider, id: 'secret', configSchema: {
        mailboxDisplayNamesV1: { type: 'secret', label: 'Secret', default: 'hidden' },
      } }, { ...base, id: 'no-grant', configSchema }],
    } as never);
    const res = await GET(new NextRequest('https://webmail.example/api/plugins'));
    const { plugins } = await res.json();
    expect(plugins[0].mailboxLabelDefault).toBe('{}');
    expect(plugins[1]).not.toHaveProperty('mailboxLabelDefault');
    expect(plugins[2]).not.toHaveProperty('mailboxLabelDefault');
  });

  it('tells clients what users get while they haven\'t chosen', async () => {
    const res = await GET(new NextRequest('https://webmail.example/api/plugins'));
    const { plugins } = await res.json() as { plugins: Array<{ id: string; defaultOn: boolean; forceEnabled: boolean }> };
    const byId = Object.fromEntries(plugins.map((p) => [p.id, { defaultOn: p.defaultOn, forceEnabled: p.forceEnabled }]));
    expect(byId).toEqual({
      'default-on': { defaultOn: true, forceEnabled: false },
      'default-off': { defaultOn: false, forceEnabled: false },
      forced: { defaultOn: false, forceEnabled: true },
      'policy-forced': { defaultOn: true, forceEnabled: true },
      damaged: { defaultOn: true, forceEnabled: false },
    });
  });

  it('lists a damaged entry as refused, so no client fetches or runs it', async () => {
    const res = await GET(new NextRequest('https://webmail.example/api/plugins'));
    const { plugins } = await res.json() as { plugins: Array<{ id: string; refused?: boolean }> };
    expect(plugins.filter((p) => p.refused).map((p) => p.id)).toEqual(['damaged']);
  });
});

describe('GET /api/plugins with stopped plugins', () => {
  it('lists a plugin the admin turned off as stopped, with nothing to run, so no browser takes it for removed', async () => {
    const { getPluginRegistry } = await import('@/lib/admin/plugin-registry');
    vi.mocked(getPluginRegistry).mockResolvedValueOnce({
      plugins: [{ ...base, id: 'on' }, { ...base, id: 'off', enabled: false, permissions: ['email:read'], httpOrigins: ['https://x.example'] }],
    } as never);
    const res = await GET(new NextRequest('https://webmail.example/api/plugins'));
    const { plugins } = await res.json() as { plugins: Array<Record<string, unknown>> };
    expect(plugins.map((p) => p.id)).toEqual(['on', 'off']);
    expect(plugins[1]).toEqual({ id: 'off', name: 'P', version: '1.0.0', type: 'hook', refused: true, stopped: 'admin-off' });
  });

  it('lists a plugin that reaches outside hosts as stopped while the no-third-party mode is on', async () => {
    const { getPluginRegistry } = await import('@/lib/admin/plugin-registry');
    const { isNoThirdPartyTrafficOn } = await import('@/lib/admin/third-party-mode');
    vi.mocked(isNoThirdPartyTrafficOn).mockResolvedValueOnce(true);
    vi.mocked(getPluginRegistry).mockResolvedValueOnce({
      plugins: [{ ...base, id: 'local' }, { ...base, id: 'net', httpOrigins: ['https://x.example'] }],
    } as never);
    const res = await GET(new NextRequest('https://webmail.example/api/plugins'));
    const { plugins } = await res.json() as { plugins: Array<Record<string, unknown>> };
    expect(plugins.map((p) => [p.id, p.stopped])).toEqual([['local', undefined], ['net', 'outside-hosts']]);
  });
});
