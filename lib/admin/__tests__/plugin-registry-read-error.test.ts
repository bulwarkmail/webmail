// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NextRequest } from 'next/server';

// A registry read that failed (EPERM or EBUSY while the file is renamed over
// on Windows, EMFILE under load, a file that doesn't parse) came back as an
// empty registry. /api/plugins/revisions then named every admin plugin a
// browser asked about as gone, and every open tab ran their onUninstall and
// deleted their data and connected accounts.

const doc = { mode: 'ok' as 'ok' | 'eperm' | 'garbage' | 'nolist' | 'missing' };
const writes: string[] = [];
const GOOD = JSON.stringify({
  plugins: [{
    id: 'guard', name: 'Guard', version: '1.0.0', author: 'a', description: '', type: 'hook', permissions: [],
    entrypoint: 'index.js', enabled: true, installedAt: '', updatedAt: '', bundleHash: 'a'.repeat(64),
  }],
});

vi.mock('@/lib/admin/extension-store', async (orig) => {
  const real = await orig<typeof import('@/lib/admin/extension-store')>();
  const fake = {
    get: async (id: string) => {
      if (id !== 'registry.json') return null;
      switch (doc.mode) {
        case 'eperm': throw Object.assign(new Error('EPERM: operation not permitted, open registry.json'), { code: 'EPERM' });
        case 'garbage': return { data: Buffer.from('{"plugins": [{"id": "gu') };
        case 'nolist': return { data: Buffer.from('{}') };
        case 'missing': return null;
        default: return { data: Buffer.from(GOOD) };
      }
    },
    put: async (id: string) => { writes.push(id); return { ok: true, version: '1' }; },
    update: async (id: string, change: (current: Buffer | null) => string | undefined) => {
      const data = change((await fake.get(id))?.data ?? null);
      if (data !== undefined) writes.push(id);
      return { data: data === undefined ? undefined : Buffer.from(data) };
    },
  };
  return { ...real, pluginDocs: () => fake, themeDocs: () => fake };
});
vi.mock('@/lib/auth/instance-details', () => ({ canSeeInstanceDetails: vi.fn(async () => true) }));
vi.mock('@/lib/admin/config-manager', () => ({ configManager: { ensureLoaded: vi.fn(async () => {}) } }));
vi.mock('@/lib/admin/plugin-dev', () => ({ listDevPlugins: vi.fn(async () => []) }));
vi.mock('@/lib/admin/third-party-mode', () => ({ isNoThirdPartyTrafficOn: vi.fn(async () => false) }));
vi.mock('@/lib/admin/plugin-config', () => ({ getPluginConfig: vi.fn(async () => ({})) }));

import { deletePlugin, getPluginRegistry, saveTheme, updatePluginMeta, type ServerTheme } from '../plugin-registry';
import { configWriteErrorResponse } from '../config-read-only-response';
import { GET } from '@/app/api/plugins/revisions/route';

async function revisions(): Promise<{ status: number; gone?: string[] }> {
  const res = await GET(new NextRequest('https://webmail.example/api/plugins/revisions?known=guard'));
  const body = await res.json() as { gone?: string[] };
  return { status: res.status, gone: body.gone };
}

beforeEach(() => {
  // No copy read before: each test starts as a fresh server.
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('bulwark.admin.pluginRegistry')];
  doc.mode = 'ok';
  writes.length = 0;
});

describe('a registry that cannot be read', () => {
  it.each(['eperm', 'garbage', 'nolist'] as const)('(%s) is an error, never an empty registry', async (mode) => {
    doc.mode = mode;
    await expect(getPluginRegistry()).rejects.toMatchObject({ name: 'StoreUnavailableError' });
    const { status, gone } = await revisions();
    expect(status).toBe(503);
    expect(gone).toBeUndefined();
  });

  it('serves the last copy read, so no plugin counts as gone', async () => {
    expect((await revisions()).gone).toEqual([]);
    doc.mode = 'eperm';
    const { status, gone } = await revisions();
    expect(status).toBe(200);
    expect(gone).toEqual([]);
  });

  it('a registry that is not there is an empty one: its plugins are gone', async () => {
    doc.mode = 'missing';
    expect((await getPluginRegistry()).plugins).toEqual([]);
    expect((await revisions()).gone).toEqual(['guard']);
  });

  it.each(['garbage', 'nolist'] as const)('(%s) refuses a change instead of writing a registry with only the new entry', async (mode) => {
    doc.mode = mode;
    const theme = { id: 'dusk', name: 'Dusk', version: '1.0.0', author: 'a', description: '', variants: ['dark'], enabled: true, installedAt: '', updatedAt: '' } satisfies ServerTheme;
    for (const change of [() => saveTheme(theme, ':root{}'), () => updatePluginMeta('guard', { enabled: false }), () => deletePlugin('guard')]) {
      const error = await change().then(() => null, (e: unknown) => e);
      expect(configWriteErrorResponse(error)?.status).toBe(409);
    }
    expect(writes).toEqual([]);
  });
});
