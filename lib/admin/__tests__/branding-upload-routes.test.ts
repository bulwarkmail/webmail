// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { NextRequest } from 'next/server';

// What the dashboard's and the setup wizard's branding uploads accept,
// how they name what they store, and what they leave behind on re-upload
// and delete.

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: async () => ({ payload: { role: 'admin' } }),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: async () => {} }));
vi.mock('@/lib/setup/state', () => ({ detectSetupState: () => 'bootstrap' }));
vi.mock('@/lib/setup/session', () => ({ authenticateWizardRequest: async () => true, wizardSessionRefusal: async () => null }));

import { configManager } from '../config-manager';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { resetChangesForTests } from '@/lib/shared-store/changes';
import * as admin from '@/app/api/admin/branding/route';
import * as wizard from '@/app/api/setup/branding/route';

let dir: string;

function form(fields: Record<string, string | File>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

const image = (type: string, size = 8, name = 'logo') => new File([new Uint8Array(size)], name, { type });

function post(route: typeof admin | typeof wizard, fields: Record<string, string | File>) {
  return route.POST(new NextRequest('https://mail.example/api/x', { method: 'POST', body: form(fields) }));
}

function del(route: typeof admin | typeof wizard, body: unknown) {
  return route.DELETE(new NextRequest('https://mail.example/api/x', {
    method: 'DELETE', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
  }));
}

async function stored(): Promise<string[]> {
  try {
    return (await readdir(path.join(dir, 'config', 'branding'))).sort();
  } catch {
    return [];
  }
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-branding-upload-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  resetLocalStoreForTests();
  resetChangesForTests();
  await configManager.load();
});

afterEach(async () => {
  resetChangesForTests();
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

describe.each([['admin', admin], ['setup wizard', wizard]] as const)('%s branding upload', (_name, route) => {
  it('refuses a type that is not an allowed image', async () => {
    const res = await post(route, { file: image('image/gif'), slot: 'faviconUrl' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Unsupported file type: image/gif. Allowed: SVG, PNG, JPEG, WebP, ICO' });
  });

  it('refuses a file over 2 MB', async () => {
    const res = await post(route, { file: image('image/png', 2 * 1024 * 1024 + 1), slot: 'faviconUrl' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'File too large (max 2 MB)' });
  });

  it('refuses an unknown slot', async () => {
    const res = await post(route, { file: image('image/png'), slot: 'nope' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid slot: nope' });
  });

  it('stores by slot and type, replaces another type, and serves a versioned URL', async () => {
    const first = await post(route, { file: image('image/svg+xml'), slot: 'appLogoLightUrl' });
    expect(first.status).toBe(200);
    expect(await first.json()).toEqual({ url: expect.stringMatching(/^\/api\/admin\/branding\/appLogoLightUrl\.svg\?v=/), filename: 'appLogoLightUrl.svg' });

    const second = await post(route, { file: image('image/jpeg'), slot: 'appLogoLightUrl' });
    const body = await second.json();
    expect(body.filename).toBe('appLogoLightUrl.jpg');
    expect(await stored()).toEqual(['appLogoLightUrl.jpg']);
    expect(configManager.getAllWithSources().appLogoLightUrl?.value).toBe(body.url);
  });

  it('deletes the stored asset and the override', async () => {
    await post(route, { file: image('image/png'), slot: 'faviconUrl' });
    const res = await del(route, { slot: 'faviconUrl' });
    expect(res.status).toBe(200);
    expect(await stored()).toEqual([]);
    expect(configManager.getAllWithSources().faviconUrl?.source).not.toBe('admin');
  });

  it('refuses to delete an unknown slot', async () => {
    const res = await del(route, { slot: 'nope' });
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: 'Invalid or missing slot' });
  });
});

describe('admin branding upload', () => {
  it('takes a login background up to 5 MB', async () => {
    const tooLarge = await post(admin, { file: image('image/jpeg', 5 * 1024 * 1024 + 1), slot: 'loginBackgroundLightUrl' });
    expect(await tooLarge.json()).toEqual({ error: 'File too large (max 5 MB)' });
    const fits = await post(admin, { file: image('image/jpeg', 3 * 1024 * 1024), slot: 'loginBackgroundLightUrl' });
    expect(fits.status).toBe(200);
  });

  it('stores a per-domain asset under the host and leaves the global one alone', async () => {
    await post(admin, { file: image('image/png'), slot: 'faviconUrl' });
    await post(admin, { file: image('image/png'), slot: 'faviconUrl', host: 'Mail.Example.org.' });
    const svg = await post(admin, { file: image('image/svg+xml'), slot: 'faviconUrl', host: 'mail.example.org' });
    expect((await svg.json()).filename).toBe('domain__mail.example.org__faviconUrl.svg');
    expect(await stored()).toEqual(['domain__mail.example.org__faviconUrl.svg', 'faviconUrl.png']);

    const res = await del(admin, { slot: 'faviconUrl', host: 'mail.example.org' });
    expect(await res.json()).toEqual({ success: true });
    expect(await stored()).toEqual(['faviconUrl.png']);
  });

  it('refuses a wildcard host', async () => {
    const res = await post(admin, { file: image('image/png'), slot: 'faviconUrl', host: '*.example.org' });
    expect(res.status).toBe(400);
  });
});

describe('setup wizard branding upload', () => {
  it('offers only the slots the wizard shows', async () => {
    const res = await post(wizard, { file: image('image/png'), slot: 'loginBackgroundLightUrl' });
    expect(await res.json()).toEqual({ error: 'Invalid slot: loginBackgroundLightUrl' });
  });

  it('answers a delete with ok', async () => {
    await post(wizard, { file: image('image/png'), slot: 'faviconUrl' });
    expect(await (await del(wizard, { slot: 'faviconUrl' })).json()).toEqual({ ok: true });
  });
});
