// Area b, host side: a picture a plugin reads (an attachment here, a file in
// area d), raster only and shrunk in the app before it crosses into the
// sandbox.

import type { AttachmentImageView } from './b.types';
import { MAX_TEXT_SOURCE_BYTES } from '@/lib/attachment-text/types';
import { DEFAULT_IMAGE_SIDE, MAX_IMAGE_SIDE, MIN_IMAGE_SIDE, shrinkImage } from '@/lib/image-shrink';
import { bytesToBase64 } from '@/lib/base64url';
import { readPhotoExif } from '@/lib/exif';
import { readBoolean, readInteger } from '../host-api-input';

const IMAGE_NAME = /\.(jpe?g|png|gif|webp|bmp|avif|heic|heif|tiff?)$/i;

/** Raster images by type or name. SVG is left out: it can load remote content. */
function isRasterImage(name: string, type: string): boolean {
  const mediaType = type.split(';')[0].trim().toLowerCase();
  if (mediaType === 'image/svg+xml' || /\.svgz?$/i.test(name)) return false;
  return mediaType.startsWith('image/') || IMAGE_NAME.test(name);
}

/** `maxSide` and `exif` of the options of a call that reads a picture. */
export function readImageOptions(method: string, opts: Record<string, unknown>): { maxSide: number; exif: boolean } {
  return {
    maxSide: opts.maxSide === undefined ? DEFAULT_IMAGE_SIDE : readInteger(opts.maxSide, method, 'maxSide', MIN_IMAGE_SIDE, MAX_IMAGE_SIDE),
    exif: opts.exif === undefined ? false : readBoolean(opts.exif, method, 'exif'),
  };
}

/**
 * The picture `load` reads, shrunk to `maxSide` on its long edge and at most
 * 1.5 MB, as base64; the photo's date and place only with `exif`. Anything
 * but a raster image is `unsupported`; one listed or read larger than
 * MAX_TEXT_SOURCE_BYTES (`load` gives null) is `too_big` and isn't read.
 */
export async function imageView(
  source: { name: string; type: string; size: number; alt?: string },
  options: { maxSide: number; exif: boolean },
  load: () => Promise<ArrayBuffer | null>,
): Promise<AttachmentImageView> {
  const { name, type: sourceType, alt } = source;
  const answer = (status: AttachmentImageView['status'], width = 0, height = 0): AttachmentImageView => ({
    name, type: sourceType, width, height, data: '', status, ...(alt ? { alt } : {}),
  });
  if (!isRasterImage(name, sourceType)) return answer('unsupported');
  if (source.size > MAX_TEXT_SOURCE_BYTES) return answer('too_big');
  const data = await load();
  if (!data) return answer('too_big');
  const shrunk = await shrinkImage(new Blob([data], { type: sourceType }), { maxSide: options.maxSide });
  if (shrunk.status !== 'ok' || !shrunk.bytes || !shrunk.type) return answer(shrunk.status === 'ok' ? 'failed' : shrunk.status, shrunk.width, shrunk.height);
  const exif = options.exif ? readPhotoExif(data) : null;
  return {
    name,
    type: shrunk.type,
    width: shrunk.width ?? 0,
    height: shrunk.height ?? 0,
    data: bytesToBase64(shrunk.bytes),
    status: 'ok',
    ...(alt ? { alt } : {}),
    ...(exif && Object.keys(exif).length ? { exif } : {}),
  };
}
