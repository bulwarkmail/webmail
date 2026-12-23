// @vitest-environment node
// Branding pictures linked from another server: what the public image routes
// do when that server is slow, gone or sends too much.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { NextRequest } from 'next/server';

const linked = vi.fn<(url: string) => Promise<Response>>();
vi.mock('@/lib/security/url-guard', async (original) => ({
  ...(await original<typeof import('@/lib/security/url-guard')>()),
  fetchPublicUrl: (url: string) => linked(url),
}));

import { configManager } from '../config-manager';
import { GET as ogImage } from '@/app/api/og-image/route';
import { GET as pwaIcon } from '@/app/api/pwa-icon/[size]/route';
import { GET as screenshot } from '@/app/api/pwa-screenshot/[variant]/route';
import { GET as badge } from '@/app/api/notification-badge/route';
import { fetchBrandingAsset } from '../branding-asset';
import { clearRenderCaches } from '../render-cache';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { resetChangesForTests } from '@/lib/shared-store/changes';

const LOGO = 'https://cdn.example/logo.png';
const get = (where: string) => new NextRequest(`https://mail.example${where}`);
const ROUTES: Array<[string, string, () => Promise<Response>, boolean]> = [
  ['the link preview', 'appLogoLightUrl', () => ogImage(get('/api/og-image')), true],
  ['the app icon', 'pwaIconUrl', () => pwaIcon(get('/api/pwa-icon/192'), { params: Promise.resolve({ size: '192' }) }), true],
  ['the notification badge', 'notificationBadgeUrl', () => badge(get('/api/notification-badge')), true],
  ['the install screenshot', 'pwaScreenshotMobileUrl', () => screenshot(get('/api/pwa-screenshot/mobile'), { params: Promise.resolve({ variant: 'mobile' }) }), false],
];

let dir: string;
let now = Date.now();
beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-branding-linked-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  resetLocalStoreForTests();
  resetChangesForTests();
  clearRenderCaches();
  linked.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
  now = Date.now();
  await configManager.load();
});
afterEach(async () => {
  vi.restoreAllMocks();
  resetLocalStoreForTests();
  resetChangesForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

const red = async () => new Response(new Uint8Array(
  await sharp({ create: { width: 32, height: 32, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer()));

describe.each(ROUTES)('%s', (_what, setting, ask, hasBundled) => {
  beforeEach(async () => { await configManager.setAdminConfig({ [setting]: LOGO }); });

  it('is fetched once when many ask at the same time', async () => {
    linked.mockImplementation(() => red());
    const answers = await Promise.all(Array.from({ length: 30 }, ask));
    expect(answers.map((res) => res.status)).toEqual(Array(30).fill(200));
    expect(answers[0].headers.get('cache-control')).toBe('public, max-age=86400');
    expect(linked).toHaveBeenCalledTimes(1);
  });

  it('is asked for again a minute after it failed, not on every visit', async () => {
    linked.mockImplementation(async () => new Response('gone', { status: 404 }));
    for (let i = 0; i < 5; i++) {
      const res = await ask();
      expect(res.status).toBe(hasBundled ? 200 : 500);
      if (hasBundled) {
        // The bundled picture, and not for a day.
        expect(res.headers.get('cache-control')).toBe('public, max-age=300');
        expect((await sharp(Buffer.from(await res.arrayBuffer())).metadata()).format).toBe('png');
      }
    }
    expect(linked).toHaveBeenCalledTimes(1);

    linked.mockImplementation(() => red());
    vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
    const res = await ask();
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('public, max-age=86400');
  });
});

it('asks again at once when the branding changed', async () => {
  await configManager.setAdminConfig({ pwaIconUrl: LOGO });
  linked.mockImplementation(async () => new Response('no picture'));
  await ROUTES[1][2]();
  clearRenderCaches();
  await ROUTES[1][2]();
  expect(linked).toHaveBeenCalledTimes(2);
});

it('takes a linked picture of up to 10 MB', async () => {
  const MB = 1024 * 1024;
  linked.mockImplementation(async () => new Response(new Uint8Array(10 * MB)));
  expect((await fetchBrandingAsset(LOGO, 'logo')).byteLength).toBe(10 * MB);
  let sent = 0;
  linked.mockImplementation(async () => new Response(new ReadableStream({
    pull(c) { sent++; c.enqueue(new Uint8Array(MB)); },
  }, { highWaterMark: 0 })));
  await expect(fetchBrandingAsset(LOGO, 'logo')).rejects.toThrow('larger than 10 MB');
  expect(sent).toBe(11);
});
