/**
 * @vitest-environment node
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';
import type { JmapServerEntry } from '@/lib/admin/jmap-servers';

// A server list replaces the main server on the sign-in page, so with one the
// proxy has to be in it. The listed servers keep their sign-in and features.

const PROXY = 'http://legacy-proxy:8080';
const state = vi.hoisted(() => ({ config: {} as Record<string, unknown> }));
vi.mock('@/lib/admin/session', () => ({ getClientIP: () => '192.0.2.1', requireAdminAuth: async () => ({ payload: {} }) }));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn() }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: async () => {},
    get: (key: string, fallback: unknown) => state.config[key] ?? fallback,
    setAdminConfig: async (updates: Record<string, unknown>) => { Object.assign(state.config, updates); },
    updateAdminConfig: async (key: string, change: (current: unknown) => unknown, fallback: unknown, along?: object) => {
      Object.assign(state.config, along, { [key]: change(state.config[key] ?? fallback) });
    },
  },
}));
vi.mock('@/lib/mail-proxy/client', async (original) => ({
  ...(await original<object>()),
  callMailProxy: async (_method: string, path: string) => {
    const service = { host: 'mail.example.org', port: 993, security: 'tls' };
    return path === '/state'
      ? { status: 200, body: { api: 1, configured: true, servers: { editable: true } } }
      : { status: 200, body: { servers: [{ id: 'a', domains: ['example.org'], imap: service, smtp: service }] } };
  },
}));

const provider = vi.hoisted(() => ({ issuer: '' as string | null }));
vi.mock('@/lib/oauth/discovery', async (original) => ({
  ...(await original<object>()),
  discoverOAuth: async () => (provider.issuer === null ? null : { issuer: provider.issuer }),
}));

import { GET, PUT } from '../route';

const url = 'http://localhost/api/admin/mail-proxy';
const use = (publicUrl = 'https://webmail.example.com') => PUT(new NextRequest(url, { method: 'PUT', body: JSON.stringify({ publicUrl }) }));
const overview = async () => (await GET(new NextRequest(url))).json();
const listed = () => state.config.jmapServers as JmapServerEntry[];
const stalwart: JmapServerEntry = {
  id: 'stalwart', label: 'Stalwart', url: 'https://stalwart.example.com', domains: ['example.com'], oauth: { clientId: 'webmail', clientSecret: 'kept' },
};

beforeEach(() => {
  vi.unstubAllEnvs();
  vi.stubEnv('LEGACY_PROXY_URL', PROXY);
  vi.stubEnv('JMAP_SERVER_URL', '');
  vi.stubEnv('NEXT_PUBLIC_JMAP_SERVER_URL', '');
  provider.issuer = stalwart.url;
  state.config = { jmapServerUrl: stalwart.url, jmapServers: [stalwart], stalwartFeaturesEnabled: true, oauthEnabled: true };
});

describe('using the mail proxy for sign-in next to a server list', () => {
  it('adds the proxy to the list and leaves everything else as it was', async () => {
    const before = structuredClone(state.config);
    expect(await overview()).toMatchObject({ inUse: false, signIn: null });
    expect((await use()).status).toBe(200);
    expect(state.config).toEqual({
      ...before,
      jmapServers: [stalwart, { id: 'mail-proxy', label: 'example.org', url: 'https://webmail.example.com', internalUrl: PROXY, domains: ['example.org'] }],
    });
    expect(await overview()).toMatchObject({ inUse: true });
  });

  it('does not count a proxy the list hides from the sign-in page as in use', async () => {
    Object.assign(state.config, { jmapServerUrl: 'https://webmail.example.com', jmapInternalServerUrl: PROXY });
    expect(await overview()).toMatchObject({ inUse: false });
    state.config.jmapServers = [];
    expect(await overview()).toMatchObject({ inUse: true });
  });

  it('says first that passwords come back, and then takes them', async () => {
    state.config.oauthOnly = true;
    expect(await overview()).toMatchObject({ signIn: { server: null, oauthOnly: true } });
    expect((await use()).status).toBe(200);
    expect(state.config).toMatchObject({ oauthOnly: false, oauthEnabled: true, stalwartFeaturesEnabled: true });
  });

  it('refuses the address of a listed server', async () => {
    const before = structuredClone(state.config);
    const res = await use(`${stalwart.url}/`);
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code: 'address_taken' });
    expect(state.config).toEqual(before);
  });

  it('keeps the admins of a server that was alone in the list', async () => {
    delete state.config.jmapServerUrl;
    expect((await use()).status).toBe(200);
    expect(listed()[0]).toEqual({ ...stalwart, adminAccess: true });
    expect(listed()[1].adminAccess).toBeUndefined();
  });

  it.each(['JMAP_SERVER_URL', 'NEXT_PUBLIC_JMAP_SERVER_URL'])('makes nobody an admin when the main server comes from %s', async (name) => {
    state.config.jmapServerUrl = '';
    vi.stubEnv(name, 'https://main.example.com');
    expect((await use()).status).toBe(200);
    expect(listed()[0]).toEqual(stalwart);
    // That address is taken, too.
    state.config.jmapServers = [stalwart];
    expect((await use('https://main.example.com')).status).toBe(409);
  });

  it.each([{ stalwartAdminAccess: 'off' }, { stalwartAdminAccess: 'password' }, { allowCustomJmapEndpoint: true }])('makes nobody an admin who is none with %j', async (config) => {
    delete state.config.jmapServerUrl;
    Object.assign(state.config, config);
    expect((await use()).status).toBe(200);
    expect(listed()[0]).toEqual(stalwart);
  });

  it.each([['https://id.example.com', 'issuer_mismatch'], [null, 'provider_unavailable']])('saves nothing when OAuth sign-ins would stop (issuer %s)', async (issuer, code) => {
    provider.issuer = issuer;
    const before = structuredClone(state.config);
    const res = await use();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ code, ...(issuer ? { server: 'Stalwart', issuer } : {}) });
    expect(state.config).toEqual(before);
    // Nobody signs in with OAuth: nothing to lose.
    state.config.oauthEnabled = false;
    expect((await use()).status).toBe(200);
  });

  it('names no domains next to a server without any', async () => {
    state.config.jmapServers = [{ ...stalwart, domains: undefined }];
    expect((await use()).status).toBe(200);
    expect(listed()[1]).toMatchObject({ id: 'mail-proxy', label: 'example.org' });
    expect(listed()[1].domains).toBeUndefined();
  });

  it('says first that the sign-in page stops going straight to the provider', async () => {
    Object.assign(state.config, { oauthOnly: true, autoSsoEnabled: true, oauthPasswordFallbackEnabled: true });
    expect(await overview()).toMatchObject({ signIn: { server: null, oauthOnly: false, autoSso: true } });
    state.config.jmapServers = [stalwart, { ...stalwart, id: 'b', url: 'https://b.example.com' }];
    expect(await overview()).toMatchObject({ signIn: null });
  });

  it('makes the proxy the main server when the list has only extra accounts', async () => {
    state.config.jmapServers = [{ ...stalwart, extraAccountOnly: true }];
    expect(await overview()).toMatchObject({ signIn: { server: stalwart.url, stalwartFeatures: true, oauth: true } });
    expect((await use()).status).toBe(200);
    expect(state.config).toMatchObject({ jmapServerUrl: 'https://webmail.example.com', jmapInternalServerUrl: PROXY, stalwartFeaturesEnabled: false });
  });
});
