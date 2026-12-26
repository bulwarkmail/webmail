import { vi } from 'vitest';
import { NextRequest } from 'next/server';
import JSZip from 'jszip';
import { createHash } from 'node:crypto';

/** A plugin bundle. The manifest is given as text where it couldn't be an object, such as with a key twice. */
export async function bundle(manifest: Record<string, unknown> | string, code = 'module.exports = {};'): Promise<ArrayBuffer> {
  const zip = new JSZip();
  zip.file('manifest.json', typeof manifest === 'string' ? manifest : JSON.stringify(manifest));
  zip.file('index.js', code);
  const buf = await zip.generateAsync({ type: 'uint8array' });
  return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer;
}

/**
 * A directory that lists one version (1.0.0 unless `meta` says otherwise) and
 * serves `bytes` for it, until `vi.unstubAllGlobals()`. The route asks about
 * the version first, then downloads the bundle; both answers come from here,
 * routed by URL. The address is named in the environment, so the server asks it
 * with the plain fetch. Returns the addresses asked for.
 */
export function directory(bytes: ArrayBuffer | Uint8Array, meta: Record<string, unknown> = {}, opts: { missing?: boolean } = {}): string[] {
  const body = new Uint8Array(bytes).buffer;
  const sha256 = createHash('sha256').update(new Uint8Array(body)).digest('hex');
  const calls: string[] = [];
  vi.stubEnv('EXTENSION_DIRECTORY_URL', 'https://extensions.test');
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const u = String(url);
    calls.push(u);
    if (u.includes('/api/v2/extensions/') && u.includes('/versions/') && !u.endsWith('/bundle')) {
      if (opts.missing) return Response.json({ error: { message: 'Version not found', code: 'not_found' } }, { status: 404 });
      return Response.json({ data: { version: '1.0.0', channel: 'stable', publishedAt: null, minAppVersion: null, maxAppVersion: null, permissions: [], size: 0, sha256, yanked: null, downloadUrl: '', ...meta } });
    }
    return new Response(body);
  }));
  return calls;
}

/** What the admin console sends to install or update. */
export const installRequest = (body: Record<string, unknown>) => new NextRequest('http://localhost/api/admin/marketplace', {
  method: 'POST',
  body: JSON.stringify(body),
  headers: { 'content-type': 'application/json' },
});
