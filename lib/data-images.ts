import { base64ToBytes } from './base64url';
import { parseHtmlSafely } from './email-text';
import type { UploadError } from './jmap/core/upload-errors';
import { generateUUID } from './uuid';

export const SIGNATURE_IMAGE_SOURCE = 'data-bulwark-signature-src';

export function needsInlinePart(img: Element): boolean {
  return !img.hasAttribute('data-cid') && !img.closest('[data-quoted-html], blockquote');
}

const DATA_IMAGE = /^data:(image\/(?:png|jpe?g|gif|webp|bmp|avif));base64,([a-z0-9+/=\s]+)$/i;
const HAS_DATA_IMAGE = /<img\b[^>]*\bsrc\s*=\s*["']?\s*data:image\//i;

function dataImageFile(src: string, name: string): File | null {
  const match = DATA_IMAGE.exec(src);
  if (!match) return null;
  try {
    const bytes = base64ToBytes(match[2].replace(/\s+/g, ''));
    const type = match[1].toLowerCase();
    return new File([bytes], `${name}.${type.slice('image/'.length).replace('jpeg', 'jpg')}`, { type });
  } catch {
    return null;
  }
}

/**
 * Hands each raster data: image of `html` that is `wanted` to `upload`,
 * an image shown twice only once, and every <img> showing it to `apply` with
 * the answer. One without an answer is left as is. The same string back when
 * nothing changes.
 */
export async function uploadDataImages<T>(
  html: string,
  upload: (file: File) => Promise<T | null>,
  apply: (img: Element, uploaded: T) => void,
  wanted: (img: Element) => boolean = () => true,
): Promise<string> {
  if (!HAS_DATA_IMAGE.test(html)) return html;
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  const images = Array.from(doc.querySelectorAll('img[src]'))
    .map((img) => ({ img, src: img.getAttribute('src')!.trim() }))
    .filter(({ img, src }) => DATA_IMAGE.test(src) && wanted(img));
  const sources = Array.from(new Set(images.map(({ src }) => src)));
  const uploads = new Map(await Promise.all(sources.map(async (src, i) => {
    const file = dataImageFile(src, `image-${i + 1}`);
    return [src, file ? await upload(file) : null] as const;
  })));
  let changed = false;
  for (const { img, src } of images) {
    const uploaded = uploads.get(src);
    if (!uploaded) continue;
    apply(img, uploaded);
    changed = true;
  }
  return changed ? doc.body.innerHTML : html;
}

export interface InlinePart {
  blobId: string;
  name: string;
  type: string;
  size: number;
  disposition: 'inline';
  cid: string;
}

/**
 * A message's HTML as it goes out, with the images a signature or disclaimer
 * keeps as data: URIs turned into inline parts it shows by cid:. Gmail and
 * Outlook don't show a data: image. A web picture refused for its size
 * keeps its link. An image without a link has to upload successfully.
 *
 * Pasted images (data-cid) have their own parts already (rewriteInlineImages),
 * and a quoted message goes out as it came.
 */
export async function inlineSignatureImages(
  html: string,
  upload: (file: File) => Promise<{ blobId: string }>,
  onLinked?: (url: string) => void,
): Promise<{ html: string; parts: InlinePart[] }> {
  const parts: InlinePart[] = [];
  const sent = await uploadDataImages<InlinePart | { error: unknown }>(html, async (file) => {
    try {
      const { blobId } = await upload(file);
      return { blobId, name: file.name, type: file.type, size: file.size, disposition: 'inline', cid: `${generateUUID()}@webmail` };
    } catch (error) {
      if ((error as UploadError)?.uploadStatus !== 413) throw error;
      return { error };
    }
  }, (img, part) => {
    const url = img.getAttribute(SIGNATURE_IMAGE_SOURCE);
    img.removeAttribute(SIGNATURE_IMAGE_SOURCE);
    if ('error' in part) {
      if (!url || !/^https:\/\//i.test(url)) throw part.error;
      img.setAttribute('src', url);
      onLinked?.(url);
      return;
    }
    img.setAttribute('src', `cid:${part.cid}`);
    if (!parts.includes(part)) parts.push(part);
  }, needsInlinePart);
  if (!/\bdata-(?:bulwark-)?signature-src\b/i.test(sent)) return { html: sent, parts };
  // Quoted and already attached images skip the upload callback.
  const doc = parseHtmlSafely(sent);
  for (const node of doc.querySelectorAll(`[${SIGNATURE_IMAGE_SOURCE}], [data-signature-src]`)) {
    node.removeAttribute(SIGNATURE_IMAGE_SOURCE);
    node.removeAttribute('data-signature-src');
  }
  return { html: doc.body.innerHTML, parts };
}
