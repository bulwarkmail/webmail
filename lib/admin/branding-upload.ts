import path from 'node:path';
import { NextResponse } from 'next/server';
import { brandingDocs } from '@/lib/admin/extension-store';

/**
 * Branding image uploads, from the admin dashboard and the setup wizard.
 * Uploads live in C/branding, or the shared store in shared mode (#1066),
 * and are served by /api/admin/branding/<file> from there.
 */

export const MAX_BRANDING_FILE_SIZE = 2 * 1024 * 1024; // 2 MB

const EXT_BY_MIME: Record<string, string> = {
  'image/svg+xml': '.svg',
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/x-icon': '.ico',
  'image/vnd.microsoft.icon': '.ico',
};

/** Every extension a stored asset of a slot can have. */
const ASSET_EXTENSIONS = ['.svg', '.png', '.jpg', '.jpeg', '.webp', '.ico'];

/** `name` as a stored file name: no directories, only safe characters. */
export function brandingFileName(name: string): string {
  return path.basename(name).replace(/[^a-zA-Z0-9._-]/g, '_');
}

/** The 400 for a file that is too large or not an allowed image; null when it may be stored. */
export function brandingFileRefusal(file: File, maxBytes: number): NextResponse | null {
  if (file.size > maxBytes) {
    return NextResponse.json({ error: `File too large (max ${maxBytes / (1024 * 1024)} MB)` }, { status: 400 });
  }
  if (!Object.hasOwn(EXT_BY_MIME, file.type)) {
    return NextResponse.json(
      { error: `Unsupported file type: ${file.type}. Allowed: SVG, PNG, JPEG, WebP, ICO` },
      { status: 400 },
    );
  }
  return null;
}

/** The extension a file of this type is stored with. */
export function brandingExtension(mimeType: string): string {
  return EXT_BY_MIME[mimeType] ?? '.png';
}

/** Whether `file` is the global asset of `slot`, in any extension. */
export function isSlotAsset(file: string, slot: string): boolean {
  return ASSET_EXTENSIONS.some((ext) => file === `${slot}${ext}`);
}

/**
 * Store `file` as `name`, after removing the copies `isSameAsset` matches
 * under other names (the same slot uploaded with another extension), so
 * re-uploads leave no orphans behind. Returns the URL it is served at.
 */
export async function storeBrandingAsset(
  name: string,
  file: File,
  isSameAsset: (stored: string) => boolean,
): Promise<string> {
  const docs = brandingDocs();
  for (const stored of await docs.list('')) {
    if (stored !== name && isSameAsset(stored)) await docs.delete(stored);
  }
  const written = await docs.put(name, Buffer.from(await file.arrayBuffer()));
  // The version in the URL changes with the bytes, so browsers (which may
  // keep the file for an hour) and the rendered icons and previews pick up
  // a re-upload of the same slot and type at once.
  return `/api/admin/branding/${name}${written.ok ? `?v=${written.version}` : ''}`;
}

/** Remove every stored asset `isSameAsset` matches. True when one was there. */
export async function deleteBrandingAssets(isSameAsset: (stored: string) => boolean): Promise<boolean> {
  const docs = brandingDocs();
  let removed = false;
  for (const stored of await docs.list('')) {
    if (!isSameAsset(stored)) continue;
    await docs.delete(stored);
    removed = true;
  }
  return removed;
}
