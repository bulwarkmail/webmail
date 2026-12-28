import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { NextRequest } from 'next/server';
import { vi } from 'vitest';
import { POST as rollbackRoute } from '@/app/api/admin/extensions/[kind]/[id]/rollback/route';
import { POST as marketplaceRoute } from '@/app/api/admin/marketplace/route';
import { POST as uploadRoute } from '@/app/api/admin/plugins/route';

/**
 * A plugin's package on its three ways onto the server, through the admin
 * routes. Not for a `vi.mock` factory: it loads the routes.
 */

type Manifest = Record<string, unknown>;

async function zipOf(manifest: Manifest): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('manifest.json', JSON.stringify(manifest));
  zip.file('index.js', 'module.exports = {};');
  return zip.generateAsync({ type: 'uint8array' });
}

const answer = async (res: Response) => ({ status: res.status, body: await res.json() });
const post = (route: string, body: unknown) => new NextRequest(`http://localhost/api/admin/${route}`, {
  method: 'POST', body: JSON.stringify(body), headers: { 'content-type': 'application/json' },
});

/** An admin uploads the package as a ZIP. */
export async function uploadPlugin(manifest: Manifest) {
  const form = new FormData();
  form.append('file', new File([(await zipOf(manifest)) as BlobPart], 'p.zip', { type: 'application/zip' }));
  return answer(await uploadRoute(new NextRequest('http://localhost/api/admin/plugins', { method: 'POST', body: form })));
}

/**
 * An install or update from the marketplace, the directory answering with
 * the package. Stubs `fetch`. `accept` is what the admin said yes to.
 */
export async function installFromMarketplace(manifest: Manifest, accept: Record<string, unknown> = {}) {
  const { id: slug, version, permissions = [] } = manifest;
  const bytes = new Uint8Array(await zipOf(manifest));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    if (u.includes('/api/v2/extensions/') && u.includes('/versions/') && !u.endsWith('/bundle')) {
      return Response.json({ data: { version, channel: 'stable', publishedAt: null, minAppVersion: null, maxAppVersion: null, permissions, size: 0, sha256, yanked: null, downloadUrl: '' } });
    }
    return new Response(bytes);
  }));
  return answer(await marketplaceRoute(post('marketplace', { slug, version, type: 'plugin', ...accept })));
}

/** Puts a kept version of the plugin back. */
export async function rollbackPlugin(id: string, body: { version: string; acceptGrants?: unknown }) {
  return answer(await rollbackRoute(post(`extensions/plugin/${id}/rollback`, body), { params: Promise.resolve({ kind: 'plugin', id }) }));
}
