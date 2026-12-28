/**
 * @vitest-environment node
 */
// GET /api/admin/marketplace tells the page how its directory signs, and what
// in the signing configuration can't be read, so the page shows it as soon as
// it opens instead of at the first install.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// Named by the operator: asked with the plain fetch, which the tests answer.
vi.hoisted(() => { process.env.EXTENSION_DIRECTORY_URL = 'https://self-hosted.directory.test'; });

const config = new Map<string, { value: unknown; source: 'admin' | 'env' | 'default' }>();

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ session: { sub: 'admin' } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/config-manager', () => ({
  configManager: {
    ensureLoaded: vi.fn(async () => {}),
    get: vi.fn((key: string) => config.get(key)?.value),
    getAllWithSources: vi.fn(() => Object.fromEntries(config)),
  },
}));
vi.mock('@/lib/admin/plugin-registry', () => ({
  getPluginRegistry: vi.fn(async () => ({ plugins: [] })),
  getThemeRegistry: vi.fn(async () => ({ themes: [] })),
}));

import { GET } from '../route';

async function signing() {
  const res = await GET(new NextRequest('http://localhost/api/admin/marketplace'));
  expect(res.status).toBe(200);
  return (await res.json()).signing;
}

beforeEach(() => {
  config.clear();
  config.set('extensionDirectoryUrl', { value: 'https://self-hosted.directory.test', source: 'env' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: [], meta: { page: 1, perPage: 12, total: 0 } })));
});
afterEach(() => vi.unstubAllGlobals());

describe('the signing summary for the marketplace page', () => {
  it('passes on root keys that can\'t be read', async () => {
    config.set('extensionDirectoryRootKeys', { value: 'not a key', source: 'env' });
    expect(await signing()).toMatchObject({ scheme: 'none', official: false, refusal: expect.stringMatching(/can't be read/) });
  });

  it('passes on a setting that is none of auto, on or off, naming where it was written', async () => {
    config.set('extensionDirectoryRequirePostQuantum', { value: 'yes', source: 'env' });
    expect(await signing()).toMatchObject({ setting: 'on', requirePostQuantum: true, settingError: expect.stringMatching(/^EXTENSION_DIRECTORY_REQUIRE_POST_QUANTUM is "yes", which is none of auto, on or off/) });
    config.set('extensionDirectoryRequirePostQuantum', { value: 'yes', source: 'admin' });
    expect((await signing()).settingError).toMatch(/^Require post-quantum signatures \(extensionDirectoryRequirePostQuantum in the admin config\)/);
  });

  it('leaves the setting error out for the official directory, where the setting has no effect', async () => {
    config.set('extensionDirectoryUrl', { value: 'https://extensions.bulwarkmail.org', source: 'default' });
    config.set('extensionDirectoryRequirePostQuantum', { value: 'yes', source: 'env' });
    expect(await signing()).toMatchObject({ official: true, settingError: null, refusal: null });
  });
});
