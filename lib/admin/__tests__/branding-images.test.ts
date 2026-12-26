// @vitest-environment node
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { NextRequest } from 'next/server';

// Branding images: what the upload stores, and the icons rendered from it.

vi.mock('@/lib/admin/session', () => ({
  requireAdminAuth: async () => ({ payload: { role: 'admin' } }),
  getClientIP: () => '127.0.0.1',
}));
vi.mock('@/lib/admin/audit', () => ({ auditLog: async () => {} }));

import { configManager } from '../config-manager';
import { POST as upload } from '@/app/api/admin/branding/route';
import { GET as serveFile } from '@/app/api/admin/branding/[filename]/route';
import { GET as pwaIcon } from '@/app/api/pwa-icon/[size]/route';
import { GET as badge } from '@/app/api/notification-badge/route';
import { MAX_ENTRIES, clearRenderCaches, renderCache } from '../render-cache';
import { setStoreForTests } from '@/lib/shared-store';
import { resetLocalStoreForTests } from '@/lib/shared-store/local';
import { INIT_EPOCH, markEpochsSeen, pollChanges, resetChangesForTests } from '@/lib/shared-store/changes';
import { separateFakeStore } from './shared-store-fake';

let dir: string;

/** An opaque 64 px square. */
const square = (r: number, g: number, b: number) =>
  sharp({ create: { width: 64, height: 64, channels: 4, background: { r, g, b, alpha: 1 } } }).png().toBuffer();

/** A wide red bar: rendering it into a square leaves transparent bands above and below. */
const wideRedBar = () =>
  sharp({ create: { width: 64, height: 16, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer();

async function uploadTo(slot: string, png: Buffer, host?: string): Promise<string> {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(png)], 'image.png', { type: 'image/png' }));
  form.set('slot', slot);
  if (host) form.set('host', host);
  const res = await upload(new NextRequest('https://mail.example/api/admin/branding', { method: 'POST', body: form }));
  expect(res.status).toBe(200);
  return (await res.json()).url;
}

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'bw-branding-images-'));
  vi.stubEnv('ADMIN_CONFIG_DIR', path.join(dir, 'config'));
  vi.stubEnv('ADMIN_STATE_DIR', path.join(dir, 'state'));
  resetLocalStoreForTests();
  resetChangesForTests();
  clearRenderCaches();
  await configManager.load();
});

afterEach(async () => {
  setStoreForTests(null);
  resetChangesForTests();
  resetLocalStoreForTests();
  vi.unstubAllEnvs();
  await rm(dir, { recursive: true, force: true });
});

// The login page's background has upload slots of its own, with room for a
// photo (5 MB; branding-upload-routes.test.ts has the limits).
describe('login background upload', () => {
  function postPhoto(slot: string, bytes: number, host?: string) {
    const form = new FormData();
    form.set('file', new File([new Uint8Array(bytes)], 'photo.jpg', { type: 'image/jpeg' }));
    form.set('slot', slot);
    if (host) form.set('host', host);
    return upload(new NextRequest('https://mail.example/api/admin/branding', { method: 'POST', body: form }));
  }

  it('takes a 4 MB photo for either colour mode and points the setting at it', async () => {
    for (const slot of ['loginBackgroundLightUrl', 'loginBackgroundDarkUrl']) {
      const res = await postPhoto(slot, 4 * 1024 * 1024);
      expect(res.status).toBe(200);
      const { url } = await res.json();
      expect(url).toMatch(new RegExp(`^/api/admin/branding/${slot}\\.jpg\\?v=`));
      expect(configManager.get(slot, '')).toBe(url);
    }
  });

  it('stores a domain upload in that domain\'s branding', async () => {
    const res = await postPhoto('loginBackgroundLightUrl', 1024, 'brand.example.com');
    expect(res.status).toBe(200);
    const { url } = await res.json();
    expect(configManager.get('domainBranding', [])).toEqual([{ host: 'brand.example.com', loginBackgroundLightUrl: url }]);
  });
});

// iOS takes the home screen icon from <link rel="apple-touch-icon">, never
// from the manifest. The layout emitted no such link, so Safari fell back to
// the static /apple-touch-icon.png and a branded deployment got the Bulwark
// icon on the home screen. The layout now links /api/pwa-icon/180.
describe('/api/pwa-icon/180 (apple-touch-icon)', () => {
  async function render(size: number, host = 'mail.example') {
    const res = await pwaIcon(new NextRequest(`https://${host}/api/pwa-icon/${size}`, { headers: { host } }), {
      params: Promise.resolve({ size: String(size) }),
    });
    expect(res.status).toBe(200);
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const pixel = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4));
    return { info, pixel };
  }

  it('serves the default Bulwark icon at 180x180 when no icon is configured', async () => {
    const { info } = await render(180);
    expect([info.width, info.height]).toEqual([180, 180]);
  });

  it('serves the branded icon, flattened onto white, since iOS draws transparency as black', async () => {
    await uploadTo('pwaIconUrl', await wideRedBar());
    const { info, pixel } = await render(180);
    expect([info.width, info.height]).toEqual([180, 180]);
    expect(pixel(90, 90)).toEqual([255, 0, 0, 255]);
    expect(pixel(2, 2)).toEqual([255, 255, 255, 255]);
  });

  it('flattens onto the configured PWA background colour', async () => {
    await uploadTo('pwaIconUrl', await wideRedBar());
    await configManager.updateAdminConfig('pwaBackgroundColor', () => '#0c2f53');
    clearRenderCaches();
    const { pixel } = await render(180);
    expect(pixel(2, 2)).toEqual([0x0c, 0x2f, 0x53, 255]);
  });

  it.each(['not a colour', 'rgb(1,2,3)', '#12345'])('falls back to white for an invalid background colour (%s)', async (colour) => {
    await uploadTo('pwaIconUrl', await wideRedBar());
    await configManager.updateAdminConfig('pwaBackgroundColor', () => colour);
    clearRenderCaches();
    const { pixel } = await render(180);
    expect(pixel(2, 2)).toEqual([255, 255, 255, 255]);
  });

  it("uses the domain's background colour over the global one for that host only", async () => {
    await uploadTo('pwaIconUrl', await wideRedBar());
    await configManager.updateAdminConfig('pwaBackgroundColor', () => '#0c2f53');
    await configManager.updateAdminConfig('domainBranding', () => [{ host: 'mail.example', pwaBackgroundColor: '#00ff00' }], []);
    clearRenderCaches();
    expect((await render(180)).pixel(2, 2)).toEqual([0, 255, 0, 255]);
    expect((await render(180, 'other.example')).pixel(2, 2)).toEqual([0x0c, 0x2f, 0x53, 255]);
  });

  it('keeps the transparent padding of the manifest sizes', async () => {
    await uploadTo('pwaIconUrl', await wideRedBar());
    const { pixel } = await render(192);
    expect(pixel(2, 2)[3]).toBe(0);
  });
});

// Android draws a notification's status-bar badge from its transparency only.
// The badge used to be the PWA icon, so a branded icon that is opaque edge to
// edge showed as a solid blob (#915). /api/notification-badge serves a
// cut-out instead: the admin's own badge when the branding sets one, else the
// bundled Bulwark mark, never the PWA icon.
describe('GET /api/notification-badge', () => {
  async function render(host = 'mail.example') {
    const res = await badge(new NextRequest(`https://${host}/api/notification-badge`, { headers: { host } }));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    const { data, info } = await sharp(Buffer.from(await res.arrayBuffer())).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number) => Array.from(data.subarray((y * info.width + x) * 4, (y * info.width + x) * 4 + 4));
    let transparent = 0;
    for (let i = 3; i < data.length; i += 4) if (data[i] === 0) transparent++;
    return { width: info.width, height: info.height, px, transparentShare: transparent / (info.width * info.height) };
  }

  it('serves a 96 px cut-out by default, with a shape left in its transparency', async () => {
    const img = await render();
    expect([img.width, img.height]).toEqual([96, 96]);
    expect(img.transparentShare).toBeGreaterThan(0.3);
    expect(img.transparentShare).toBeLessThan(0.9);
    expect(img.px(0, 0)[3]).toBe(0);
  });

  it('stays a cut-out when the PWA icon is opaque', async () => {
    await uploadTo('pwaIconUrl', await square(255, 0, 0));
    const img = await render();
    expect(img.transparentShare).toBeGreaterThan(0.3);
    expect(img.px(0, 0)[3]).toBe(0);
  });

  it('serves the badge the branding sets', async () => {
    await uploadTo('notificationBadgeUrl', await square(0, 0, 255));
    const img = await render();
    expect(img.px(48, 48)).toEqual([0, 0, 255, 255]);
  });

  it('serves a host its own badge and other hosts the global one', async () => {
    await uploadTo('notificationBadgeUrl', await square(0, 255, 0), 'tenant.example');
    expect((await render('tenant.example')).px(48, 48)).toEqual([0, 255, 0, 255]);
    expect((await render('mail.example')).px(0, 0)[3]).toBe(0);
  });

  it('falls back to the default mark when the configured badge cannot be read', async () => {
    await configManager.setAdminConfig({ notificationBadgeUrl: '/api/admin/branding/missing.png' });
    const img = await render();
    expect(img.px(0, 0)[3]).toBe(0);
    expect(img.transparentShare).toBeGreaterThan(0.3);
  });
});

// A re-upload of the same branding slot with the same file type kept its
// URL. Browsers kept showing the old file for up to an hour, and the PWA
// icon, screenshot and link-preview renders, cached by that URL, kept the
// old logo until the server restarted. The URL now carries the upload's
// version, and the render caches are capped and dropped on a branding or
// config change (also one made on another instance, #1066).
describe('re-uploading a branding image', () => {
  async function renderedIconColour(route = pwaIcon): Promise<number[]> {
    const res = await route(new NextRequest('https://mail.example/api/pwa-icon/192'), { params: Promise.resolve({ size: '192' }) });
    const { data } = await sharp(Buffer.from(await res.arrayBuffer())).raw().toBuffer({ resolveWithObject: true });
    // The centre pixel.
    const at = (96 * 192 + 96) * 4;
    return [data[at], data[at + 1], data[at + 2]];
  }

  it('gets a new URL, and the rendered PWA icon shows the new image at once', async () => {
    const first = await uploadTo('pwaIconUrl', await square(255, 0, 0));
    expect(first).toMatch(/^\/api\/admin\/branding\/pwaIconUrl\.png\?v=[\w-]+$/);
    expect(await renderedIconColour()).toEqual([255, 0, 0]);

    const second = await uploadTo('pwaIconUrl', await square(0, 0, 255));
    expect(second).not.toBe(first);
    expect(second.split('?')[0]).toBe(first.split('?')[0]);
    expect(configManager.get('pwaIconUrl')).toBe(second);
    expect(await renderedIconColour()).toEqual([0, 0, 255]);

    // The file itself is served under its name, whatever the version says.
    const res = await serveFile(new NextRequest(`https://mail.example${second}`), { params: Promise.resolve({ filename: 'pwaIconUrl.png' }) });
    expect(res.status).toBe(200);
  });

  it('renders anew after a branding change even when the URL stayed the same', async () => {
    // The route as loaded at process start, listening for changes.
    vi.resetModules();
    const { GET: route } = await import('@/app/api/pwa-icon/[size]/route');
    await uploadTo('pwaIconUrl', await square(255, 0, 0));
    expect(await renderedIconColour(route)).toEqual([255, 0, 0]);
    // The file behind the URL changes (as a linked remote logo can) and the
    // branding change is announced.
    const { brandingDocs } = await import('../extension-store');
    await brandingDocs().put('pwaIconUrl.png', await square(0, 255, 0));
    const { announceChange } = await import('@/lib/shared-store/changes');
    await announceChange('branding');
    expect(await renderedIconColour(route)).toEqual([0, 255, 0]);
  });

  it('keeps the same URL for the same bytes', async () => {
    const png = await square(0, 255, 0);
    expect(await uploadTo('pwaIconUrl', png)).toBe(await uploadTo('pwaIconUrl', png));
  });
});

describe('render caches', () => {
  it('hold at most a fixed number of images, dropping the least recently used', () => {
    const cache = renderCache('test-cap');
    for (let i = 0; i < MAX_ENTRIES; i++) cache.set(`k${i}`, new Blob([String(i)]));
    expect(cache.get('k0')).toBeDefined(); // k0 used again
    for (let i = MAX_ENTRIES; i < MAX_ENTRIES + 8; i++) cache.set(`k${i}`, new Blob([String(i)]));
    expect(cache.has('k0')).toBe(true);
    expect(cache.has('k1')).toBe(false);
    expect(cache.has('k8')).toBe(false);
    expect(cache.has('k9')).toBe(true);
  });

  it('are dropped when another instance changes the branding', async () => {
    const store = separateFakeStore(path.join(dir, 'store'));
    setStoreForTests(store);
    await store.epochs.bump(INIT_EPOCH);
    await markEpochsSeen();
    // A fresh copy of the module listens, as each route bundle's does.
    vi.resetModules();
    const fresh = await import('../render-cache');
    const cache = fresh.renderCache('og-image');
    cache.set('logo', new Blob(['old render']));

    await store.epochs.bump('branding');
    await pollChanges();
    expect(cache.has('logo')).toBe(false);
  });
});
