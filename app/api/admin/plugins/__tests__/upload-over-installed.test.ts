/**
 * @vitest-environment node
 *
 * An admin who uploads a plugin ZIP chose that file, so the upload itself is
 * not refused for what the new manifest adds, unlike a marketplace update
 * (app/api/admin/marketplace/route.ts). But the admin page installed at once
 * and showed nothing: quick-notes 1.4.0 added ui:toolbar unseen. With
 * `review` the route now says what the package adds and saves nothing; the
 * page shows that and uploads once the admin confirmed it.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import JSZip from 'jszip';

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ session: { sub: 'admin' } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn(),
    getPolicy: vi.fn(() => ({ forceEnabledPlugins: [] })),
    setPolicy: vi.fn(async () => {}),
    updatePolicy: vi.fn(async () => {}),
  },
}));

const registry = new Map<string, Record<string, unknown>>();
vi.mock('@/lib/admin/plugin-registry', () => ({
  savePlugin: vi.fn(async (p: Record<string, unknown>) => { registry.set(p.id as string, p); }),
  getPlugin: vi.fn(async (id: string) => registry.get(id) ?? null),
  getPluginRegistry: vi.fn(async () => ({ plugins: [...registry.values()] })),
  deletePlugin: vi.fn(async (id: string) => registry.delete(id)),
  updatePluginMeta: vi.fn(async () => null),
}));
vi.mock('@/lib/admin/plugin-config', () => ({
  deletePluginConfig: vi.fn(async () => {}),
  getPluginConfig: vi.fn(async () => ({})),
  sealPluginSecrets: vi.fn(async () => {}),
}));
vi.mock('@/lib/admin/plugin-dev', () => ({ listDevPlugins: vi.fn(async () => []) }));
vi.mock('@/lib/admin/csp-frame-origins', async (orig) => ({
  ...(await orig<typeof import('@/lib/admin/csp-frame-origins')>()),
  invalidateFrameOriginsCache: vi.fn(),
}));

import { POST } from '../route';

async function upload(manifest: Record<string, unknown>, opts: { review?: boolean } = {}) {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest));
  zip.file('index.js', 'module.exports = {}');
  const bytes = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
  const form = new FormData();
  form.append('file', new File([bytes as BlobPart], 'p.zip', { type: 'application/zip' }));
  if (opts.review) form.append('review', '1');
  return POST(new NextRequest('http://localhost/api/admin/plugins', { method: 'POST', body: form }));
}

beforeEach(() => { registry.clear(); });

describe('an admin upload over an installed plugin', () => {
  it('asks nothing about what the new manifest adds', async () => {
    registry.set('demo-plugin', { id: 'demo-plugin', version: '1.0.0', enabled: true, permissions: ['email:read'] });

    const res = await upload({
      id: 'demo-plugin', name: 'Demo', version: '1.1.0', author: 'me', description: 'd', type: 'hook', entrypoint: 'index.js',
      permissions: ['email:read', 'email:send', 'http:fetch'], httpOrigins: ['https://api.example'],
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ updated: true, previousVersion: '1.0.0' });
    expect(registry.get('demo-plugin')).toMatchObject({ version: '1.1.0', permissions: ['email:read', 'email:send', 'http:fetch'], httpOrigins: ['https://api.example'] });
  });
});

const NEXT = {
  id: 'demo-plugin', name: 'Demo', version: '1.1.0', author: 'me', description: 'd', type: 'hook', entrypoint: 'index.js',
  permissions: ['email:read', 'email:send', 'http:fetch'], httpOrigins: ['https://api.example'],
};

describe('the review before an admin upload', () => {
  it('lists what a new version adds to the installed one, and saves nothing', async () => {
    registry.set('demo-plugin', { id: 'demo-plugin', name: 'Demo', version: '1.0.0', enabled: true, permissions: ['email:read'] });
    const res = await upload(NEXT, { review: true });
    expect(res.status).toBe(200);
    const { review } = await res.json();
    expect(review).toMatchObject({ name: 'Demo', version: '1.1.0', installedVersion: '1.0.0' });
    expect(review.added.permissions).toEqual(['email:send', 'http:fetch']);
    expect(review.added.httpOrigins).toEqual(['https://api.example']);
    expect(registry.get('demo-plugin')).toMatchObject({ version: '1.0.0' });
  });

  it('lists everything a first upload asks for, and installs nothing', async () => {
    const res = await upload(NEXT, { review: true });
    const { review } = await res.json();
    expect(review.installedVersion).toBeUndefined();
    expect(review.added.permissions).toEqual(['email:read', 'email:send', 'http:fetch']);
    expect(registry.has('demo-plugin')).toBe(false);
  });

  it('lists nothing for a version that asks for nothing more', async () => {
    registry.set('demo-plugin', { ...NEXT, version: '1.0.0', enabled: true });
    const { review } = await (await upload({ ...NEXT, version: '1.2.0' }, { review: true })).json();
    expect(review.added.permissions).toEqual([]);
    expect(review.added.httpOrigins).toEqual([]);
  });
});
