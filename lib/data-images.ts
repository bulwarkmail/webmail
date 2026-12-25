import { parseHtmlSafely } from './email-text';
import { generateUUID } from './uuid';

const DATA_IMAGE = /^data:(image\/(?:png|jpe?g|gif|webp|bmp|avif));base64,([a-z0-9+/=\s]+)$/i;
const HAS_DATA_IMAGE = /<img\b[^>]*\bsrc\s*=\s*["']?\s*data:image\//i;

function dataImageFile(src: string, name: string): File | null {
  const match = DATA_IMAGE.exec(src);
  if (!match) return null;
  try {
    const binary = atob(match[2].replace(/\s+/g, ''));
    const bytes = Uint8Array.from(binary, (c) => c.charCodeAt(0));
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
 * Outlook don't show a data: image. An upload that fails rejects, so the
 * message isn't sent without its image.
 *
 * Pasted images (data-cid) have their own parts already (rewriteInlineImages),
 * and a quoted message goes out as it came.
 */
export async function inlineSignatureImages(
  html: string,
  upload: (file: File) => Promise<{ blobId: string }>,
): Promise<{ html: string; parts: InlinePart[] }> {
  const parts: InlinePart[] = [];
  const sent = await uploadDataImages(html, async (file) => {
    const { blobId } = await upload(file);
    return { blobId, name: file.name, type: file.type, size: file.size, disposition: 'inline' as const, cid: `${generateUUID()}@webmail` };
  }, (img, part) => {
    img.setAttribute('src', `cid:${part.cid}`);
    if (!parts.includes(part)) parts.push(part);
  }, (img) => !img.hasAttribute('data-cid') && !img.closest('[data-quoted-html], blockquote'));
  return { html: sent, parts };
}
