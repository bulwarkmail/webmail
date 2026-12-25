// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SettingsPolicy } from '../types';

let policy: Partial<Omit<SettingsPolicy, 'features'>> & { features?: Partial<SettingsPolicy['features']> };
vi.mock('../config-manager', () => ({ configManager: { getPolicy: () => policy } }));
vi.mock('../plugin-registry', () => ({
  getPluginRegistry: async () => ({ plugins: ['smime', 'notes'].map((id) => ({ id, name: id, version: '1.0.0', type: 'hook', enabled: true, permissions: [] })) }),
}));
vi.mock('../plugin-dev', () => ({ listDevPlugins: async () => [] }));
vi.mock('../third-party-mode', () => ({ isNoThirdPartyTrafficOn: async () => false }));

import { pluginListing } from '../listed-plugins';

const listedFor = async (...addresses: string[]) => {
  const { listed, stopped } = await pluginListing(async () => ({ admin: false, addresses }));
  return { listed: listed.map((p) => p.id), stopped: stopped.map((p) => `${p.id} ${p.reason}`) };
};
const ALL = { listed: ['smime', 'notes'], stopped: [] };
const WITHOUT = { listed: ['notes'], stopped: ['smime admin-off'] };

beforeEach(() => { policy = {}; });

describe('the policy\'s S/MIME switch', () => {
  it('stops the S/MIME plugin for everyone when it is off, and nothing else', async () => {
    expect(await listedFor('a@one.example')).toEqual(ALL);
    policy = { features: { smimeEnabled: false } };
    expect(await listedFor('a@one.example')).toEqual(WITHOUT);
  });

  it('follows a domain scope', async () => {
    const scope = (smimeEnabled: boolean) => [{ id: 's', label: 'One', match: { domains: ['one.example'] }, policy: { features: { smimeEnabled } } }];
    policy = { features: { smimeEnabled: true }, scopes: scope(false) };
    expect(await listedFor('a@one.example')).toEqual(WITHOUT);
    expect(await listedFor('b@two.example')).toEqual(ALL);
    policy = { features: { smimeEnabled: false }, scopes: scope(true) };
    expect(await listedFor('a@one.example')).toEqual(ALL);
    expect(await listedFor('b@two.example')).toEqual(WITHOUT);
  });
});
