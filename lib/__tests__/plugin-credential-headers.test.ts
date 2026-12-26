/**
 * @vitest-environment node
 *
 * The request header a credential puts its secret into comes from a short
 * list: `Authorization` and the API-key headers of the services the official
 * plugins talk to, none of which the proxy hands back to a plugin
 * (lib/plugin-secrets/proxy.ts). A package that asks for a name outside the
 * list is refused when it is installed, updated or put back, with the name
 * in the answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.hoisted(() => { process.env.NEXT_PUBLIC_APP_VERSION = '1.21.1'; });

// Named by the operator: asked with the plain fetch, which the tests answer.
vi.hoisted(() => { process.env.EXTENSION_DIRECTORY_URL = 'https://extensions.test'; });

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ session: { sub: 'admin' } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    // A directory with no root keys and post-quantum signatures not required: bundles install unsigned.
    get: vi.fn((key: string) => (key === 'extensionDirectoryRootKeys' ? '' : key === 'extensionDirectoryRequirePostQuantum' ? 'off' : 'https://extensions.test')),
    getPolicy: vi.fn(() => ({ forceEnabledPlugins: [] })),
    updatePolicy: vi.fn(async () => {}),
  },
}));
const registry = new Map<string, Record<string, unknown>>();
vi.mock('@/lib/admin/plugin-registry', () => ({
  savePlugin: vi.fn(async (p: Record<string, unknown>) => { registry.set(p.id as string, p); }),
  saveTheme: vi.fn(async () => {}),
  getPlugin: vi.fn(async (id: string) => registry.get(id) ?? null),
  getTheme: vi.fn(async () => null),
  getPluginRegistry: vi.fn(async () => ({ plugins: [...registry.values()] })),
  getThemeRegistry: vi.fn(async () => ({ themes: [] })),
  themeCSSResolver: vi.fn(async () => () => null),
  deletePlugin: vi.fn(async (id: string) => registry.delete(id)),
  updatePluginMeta: vi.fn(async () => null),
}));
vi.mock('@/lib/admin/csp-frame-origins', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/csp-frame-origins')>()),
  invalidateFrameOriginsCache: vi.fn(),
}));
vi.mock('@/lib/admin/plugin-config', () => ({
  getPluginConfig: vi.fn(async () => ({})),
  deletePluginConfig: vi.fn(async () => {}),
  sealPluginSecrets: vi.fn(async () => {}),
}));
vi.mock('@/lib/admin/plugin-dev', () => ({ getDevPlugin: vi.fn(async () => null), listDevPlugins: vi.fn(async () => []) }));
vi.mock('@/lib/desktop/server-policy', () => ({ devicePolicyPluginRefusal: () => null }));
let kept: Record<string, unknown> = {};
vi.mock('@/lib/admin/extension-history', () => ({
  HistoryError: class HistoryError extends Error { status = 404; },
  readHistoryEntry: vi.fn(async () => ({ kind: 'plugin', entry: { ...kept }, code: 'module.exports = {};' })),
  listHistory: vi.fn(async () => []),
  keptVersions: () => ({}),
}));

import { checkCredentials, checkInject } from '../plugin-secrets/credentials';
import { checkPluginManifest } from '@/lib/extension-package';
import { installFromMarketplace, rollbackPlugin, uploadPlugin } from './helpers/plugin-package';

/** The names a credential may use: `Authorization` and the API-key headers of the official plugins' services. */
const LISTED = ['Authorization', 'X-API-Key', 'X-Goog-Api-Key', 'DHL-API-Key', '17token', 'secretkey'];

const ID = 'notes';
const MANIFEST = {
  id: ID, name: 'Notes', version: '1.0.0', author: 'x', description: 'd', type: 'hook', entrypoint: 'index.js',
  permissions: ['http:proxy'],
  configSchema: { apiKey: { type: 'secret', label: 'Key' } },
};
const credential = (inject: unknown) => ({ svc: { label: 'Service', scope: 'admin', inject, secretKey: 'apiKey', origin: 'https://api.notes.example' } });
const INSTALLED = { ...MANIFEST, version: '0.9.0', enabled: true, credentials: credential({ type: 'bearer' }) };

beforeEach(() => { registry.clear(); kept = {}; });
afterEach(() => { vi.unstubAllGlobals(); });

describe('a credential that names a header outside the list', () => {
  const echoed = credential({ type: 'header', name: 'X-Request-Id' });

  it('is refused on an update, and the answer names the header', async () => {
    registry.set(ID, INSTALLED);
    const res = await installFromMarketplace({ ...MANIFEST, credentials: echoed });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('"X-Request-Id"');
    expect(res.body.error).toContain('credentials.svc');
    expect(registry.get(ID)!.version).toBe('0.9.0');
  });

  it('is refused on a first install, whatever the request accepts', async () => {
    const res = await installFromMarketplace({ ...MANIFEST, credentials: echoed }, { acceptGrants: { credentialOrigins: ['https://api.notes.example'] }, force: true });
    expect(res.status).toBe(400);
    expect(registry.has(ID)).toBe(false);
  });

  it('is refused in an uploaded ZIP', async () => {
    registry.set(ID, INSTALLED);
    const res = await uploadPlugin({ ...MANIFEST, credentials: echoed });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('"X-Request-Id"');
    expect(registry.get(ID)!.version).toBe('0.9.0');
  });

  it('is refused when a kept version that has it is put back', async () => {
    registry.set(ID, { ...INSTALLED, version: '1.1.0' });
    kept = { ...INSTALLED, version: '1.0.0', credentials: echoed };
    const res = await rollbackPlugin(ID, { version: '1.0.0' });
    expect(res.status).toBe(400);
    expect(res.body.error).toContain('"X-Request-Id"');
    expect(registry.get(ID)!.version).toBe('1.1.0');
  });

  it.each([
    // Every response header the proxy hands back to a plugin, and one name under each prefix it passes.
    'X-Request-Id', 'x-request-id', 'Content-Type', 'Content-Range', 'Content-Disposition', 'Content-Language', 'Accept-Ranges',
    'ETag', 'Last-Modified', 'DAV', 'Retry-After', 'OC-ETag', 'OC-FileId',
    'X-RateLimit-Key', 'RateLimit-Policy', 'Anthropic-RateLimit-Key', 'X-OC-Token', 'OC-Token',
    // Other names a gateway is known to copy into its answer, and headers the proxy owns.
    'X-Correlation-Id', 'Traceparent', 'X-Amzn-Trace-Id', 'X-Custom-Token', 'Cookie', 'Proxy-Authorization', 'Host',
  ])('%s is no header for a credential', (name) => {
    expect(checkInject({ type: 'header', name })).toBeNull();
    const { errors } = checkCredentials({ svc: { label: 'S', scope: 'user', inject: { type: 'header', name } } }, undefined);
    expect(errors.join()).toContain(`"${name}"`);
  });

  it('a user\'s own account is held to the list as well', () => {
    const check = checkPluginManifest({ ...MANIFEST, credentials: { mine: { label: 'Mine', scope: 'user', inject: { type: 'header', name: 'X-Request-Id' } } } });
    expect(check.manifest).toBeNull();
    expect(check.errors.join()).toContain('"X-Request-Id"');
  });
});

describe('a credential that names a header from the list', () => {
  it.each(LISTED)('%s installs', async (name) => {
    registry.set(ID, INSTALLED);
    const res = await installFromMarketplace({ ...MANIFEST, credentials: credential({ type: 'header', name }) });
    expect(res.status).toBe(200);
  });

  it('bearer and basic need no name, and a rollback to a version with a listed header goes through', async () => {
    registry.set(ID, { ...INSTALLED, version: '1.1.0', credentials: credential({ type: 'header', name: 'X-API-Key' }) });
    kept = { ...INSTALLED, version: '1.0.0', credentials: credential({ type: 'header', name: 'x-api-key', prefix: 'Key ' }) };
    expect((await rollbackPlugin(ID, { version: '1.0.0' })).status).toBe(200);
    expect(checkInject({ type: 'basic' })).toEqual({ type: 'basic' });
  });
});
