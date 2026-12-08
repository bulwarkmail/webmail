// @vitest-environment node
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// PATCH /api/admin/config stores the fonts for themes (#1277) as the layout
// will use them, and refuses a font it would leave out, naming it.

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: vi.fn(async () => ({ session: { sub: 'admin' } })),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: vi.fn(async () => {}) }));

import { configManager } from '@/lib/admin/config-manager';
import { PATCH } from '@/app/api/admin/config/route';

let dir: string;

beforeAll(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'bw-theme-fonts-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', dir);
  vi.stubEnv('THEME_FONTS', undefined);
});
afterAll(() => {
  vi.unstubAllEnvs();
  rmSync(dir, { recursive: true, force: true });
});
beforeEach(async () => {
  writeFileSync(path.join(dir, 'config.json'), JSON.stringify({}));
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

describe('saving theme fonts', () => {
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
