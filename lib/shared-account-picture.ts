/**
 * The picture each shared account showed in the sidebar on the last visit
 * (the icon or image saved on its shared contact, lib/shared-account-contact.ts),
 * so the sidebar draws it at the first render. Contacts that sync with the
 * server are not kept in the browser and arrive later; until they do, the
 * remembered picture stands in, and once they are there they decide alone.
 *
 * Scope: the login (auth store account id). Id: the shared account's
 * address, lowercased. Value: a data: image URI or an https: URL.
 */

import { remembered } from '@/lib/remembered';

/** Longest picture kept, in characters of its URI; a bigger one is drawn but not kept. */
export const MAX_SHARED_PICTURE_CHARS = 32_000;
/** A downloaded (blob) photo is kept as a data: URI only up to this many bytes. */
export const MAX_SHARED_PICTURE_BLOB_BYTES = 20_000;

const RASTER_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);

function keepable(uri: string): boolean {
  return uri.length <= MAX_SHARED_PICTURE_CHARS && (uri.startsWith('data:image/') || uri.startsWith('https://'));
}

const pictures = remembered<string>({
  key: 'bulwark-shared-account-pictures-v1',
  max: 32,
  parse: (raw) => (typeof raw === 'string' && keepable(raw) ? raw : undefined),
});

export function rememberedSharedPicture(loginId: string, email: string): string | undefined {
  return pictures.get(loginId, email.trim().toLowerCase());
}

export function forgetSharedPicture(loginId: string, email: string): void {
  pictures.delete(loginId, email.trim().toLowerCase());
}

/**
 * Keeps the picture drawn for a shared account. A data: or https: URI is
 * kept as it is; a downloaded photo (blob: URL) is read back as a data: URI
 * when it is a small raster image, else left out.
 */
export async function rememberSharedPicture(loginId: string, email: string, src: string): Promise<void> {
  const id = email.trim().toLowerCase();
  if (!src.startsWith('blob:')) {
    if (keepable(src)) pictures.set(loginId, id, src);
    return;
  }
  try {
    const blob = await (await fetch(src)).blob();
    if (blob.size > MAX_SHARED_PICTURE_BLOB_BYTES || !RASTER_TYPES.has(blob.type)) return;
    const uri = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => (typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('unreadable')));
      reader.onerror = () => reject(reader.error ?? new Error('unreadable'));
      reader.readAsDataURL(blob);
    });
    if (keepable(uri)) pictures.set(loginId, id, uri);
  } catch {
    // The photo went from the cache, or can't be read: nothing kept.
  }
}
