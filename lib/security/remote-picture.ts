import { fetchPublicUrl, type PublicFetchResponse } from '@/lib/security/url-guard';

/** Fetching a picture from an address a mail or a user names, and telling what came back. */

export const PICTURE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
} as const;

const MAX_REDIRECTS = 5;

const startsWith = (bytes: Uint8Array, signature: number[], offset = 0) =>
  bytes.length >= offset + signature.length && signature.every((b, i) => bytes[offset + i] === b);
const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

/** The raster type the bytes are, or null. SVG is not one. */
export function sniffImageType(bytes: Uint8Array): string | null {
  if (startsWith(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png';
  if (startsWith(bytes, [0xff, 0xd8, 0xff])) return 'image/jpeg';
  if (startsWith(bytes, ascii('GIF87a')) || startsWith(bytes, ascii('GIF89a'))) return 'image/gif';
  if (startsWith(bytes, ascii('RIFF')) && startsWith(bytes, ascii('WEBP'), 8)) return 'image/webp';
  if (startsWith(bytes, ascii('BM')) && bytes.length > 26) return 'image/bmp';
  if (startsWith(bytes, [0x00, 0x00, 0x01, 0x00]) && bytes.length > 22) return 'image/x-icon';
  if (startsWith(bytes, ascii('ftyp'), 4)) {
    const brands = String.fromCharCode(...bytes.subarray(8, Math.min(bytes.length, 64)));
    if (/avi[fs]/.test(brands)) return 'image/avif';
  }
  return null;
}

/**
 * The answer at the end of `url`'s redirects, or null when there is none to
 * use. Every hop goes through the rebinding-safe public fetch. With
 * `httpsOnly`, a hop to anything else ends it.
 */
export async function fetchPicture(
  url: string,
  headers: Record<string, string>,
  signal: AbortSignal,
  { httpsOnly = false }: { httpsOnly?: boolean } = {},
): Promise<PublicFetchResponse | null> {
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    if (httpsOnly && new URL(current).protocol !== 'https:') return null;
    const res = await fetchPublicUrl(current, { method: 'GET', headers, signal });
    if (res.status < 300 || res.status >= 400) {
      if (res.ok) return res;
      await res.body?.cancel().catch(() => {});
      return null;
    }
    const location = res.headers.get('location');
    await res.body?.cancel().catch(() => {});
    if (!location) return null;
    current = new URL(location, current).toString();
  }
  return null;
}
