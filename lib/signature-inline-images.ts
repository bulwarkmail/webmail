import { FILE_LINKS_MARKER } from '@/lib/compose/file-links';
import { needsInlinePart, SIGNATURE_IMAGE_SOURCE } from '@/lib/data-images';
import { createListeners } from '@/lib/listeners';
import type { IJMAPClient } from '@/lib/jmap/client-interface';
import { parseHtmlSafely } from '@/lib/email-text';
import { SIGNATURE_BLOCK_MARKER, SIGNATURE_RANGE_MARKER } from '@/components/email/signature-markers';

/**
 * Class token that marks a signature image as "embed at send time". The
 * signature keeps a plain https URL (a few bytes, well under the server's
 * limit on signature size) and the picture is fetched when the message
 * leaves. A class rather than a data-* attribute: `class` is on the signature
 * allowlist of every Bulwark client, so the marker survives an edit made from
 * any of them.
 */
export const SIGNATURE_EMBED_CLASS = 'bulwark-embed';

export function hasMarkedSignatureImage(html: string): boolean {
  return html.includes(SIGNATURE_EMBED_CLASS) && /<img\b/i.test(html)
    && !!parseHtmlSafely(html).querySelector(`img.${SIGNATURE_EMBED_CLASS}`);
}

const EMBEDDABLE_SRC = /^https:\/\//i;

export interface EmbedResult {
  html: string;
  /** URLs that could not be embedded and went out as remote links. */
  failed: string[];
}

function embeddableImages(root: ParentNode): HTMLImageElement[] {
  return Array.from(root.querySelectorAll('img')).filter((img) =>
    EMBEDDABLE_SRC.test(img.getAttribute('src') || ''),
  );
}

/**
 * How the signature's images stand: `images` counts the https images that
 * can be embedded, `embedded` is true when every one of them carries the
 * marker.
 */
export function signatureImageEmbedding(html: string) {
  if (!html.trim()) return { images: 0, embedded: false, mixed: false };
  const images = embeddableImages(parseHtmlSafely(html).body);
  const marked = images.filter((img) => img.classList.contains(SIGNATURE_EMBED_CLASS)).length;
  return {
    images: images.length,
    embedded: marked > 0 && marked === images.length,
    mixed: marked > 0 && marked < images.length,
  };
}

/** Adds or removes the marker on every https image of the signature. */
export function setSignatureImageEmbedding(html: string, enabled: boolean): string {
  const doc = parseHtmlSafely(html);
  const images = embeddableImages(doc.body);
  if (images.length === 0) return html;
  for (const img of images) {
    img.classList.toggle(SIGNATURE_EMBED_CLASS, enabled);
    if (!img.getAttribute('class')) img.removeAttribute('class');
  }
  return doc.body.innerHTML;
}

const QUOTE_SELECTOR = '[data-quoted-html], blockquote';

function outsideQuotes<T extends Element>(nodes: Iterable<T>): T[] {
  return Array.from(nodes).filter((node) => !node.closest(QUOTE_SELECTOR));
}

/** The locked signature or its unlocked range, up to the next quote or linked files. */
function signatureImagesInBody(doc: Document): Set<Element> {
  const found = new Set<HTMLImageElement>(
    outsideQuotes(doc.querySelectorAll<HTMLImageElement>(`[${SIGNATURE_BLOCK_MARKER}] img`)),
  );
  const [start] = outsideQuotes(doc.querySelectorAll(
    `[${SIGNATURE_RANGE_MARKER}="separator"], [${SIGNATURE_RANGE_MARKER}="start"]`,
  ));
  if (start) {
    const range = doc.createRange();
    range.selectNodeContents(start.parentNode!);
    range.setStartAfter(start);
    for (let next = start.nextElementSibling; next; next = next.nextElementSibling) {
      if (next.matches(`[${SIGNATURE_RANGE_MARKER}="end"], ${QUOTE_SELECTOR}, [${FILE_LINKS_MARKER}]`)) {
        range.setEndBefore(next);
        break;
      }
    }
    for (const img of outsideQuotes(doc.querySelectorAll('img'))) {
      if (range.intersectsNode(img)) found.add(img);
    }
  }
  return found;
}

function ownPictures(signature: string | null | undefined): Set<string> {
  const urls = new Set<string>();
  if (!signature?.includes(SIGNATURE_EMBED_CLASS)) return urls;
  for (const img of embeddableImages(parseHtmlSafely(signature).body)) {
    if (img.classList.contains(SIGNATURE_EMBED_CLASS)) urls.add(img.getAttribute('src')!);
  }
  return urls;
}

export function signatureImageLimits(client: IJMAPClient | null, attachments: readonly { size: number }[] = []) {
  const total = client?.getMaxSizeAttachmentsPerEmail?.() || Infinity;
  return {
    maxUpload: client?.getMaxSizeUpload?.() || Infinity,
    remaining: total - attachments.reduce((sum, file) => sum + (file.size || 0), 0),
  };
}

function imageBytes(data: string): number {
  const length = data.length - data.indexOf(',') - 1;
  return length * 3 / 4 - (data.endsWith('==') ? 2 : data.endsWith('=') ? 1 : 0);
}

/** Pictures left as links at submission, including a send from the outbox. */
export const signatureLinksSent = createListeners<[string[]]>();

/** Embed only pictures marked in the sending identity’s saved signature.
 * Keep their addresses until the inline parts have been accepted. */
export async function embedSignatureImages(
  html: string,
  fetch: (url: string) => Promise<string>,
  { scope, signature, appended = '', defer = false, maxUpload = Infinity, remaining = Infinity }: {
    scope: 'body' | 'signature' | 'outbox';
    signature: string | null | undefined;
    /** A signature appended after the body, without the editor's range markers. */
    appended?: string;
    defer?: boolean;
    maxUpload?: number;
    remaining?: number;
  },
): Promise<EmbedResult> {
  if (!html.includes(SIGNATURE_EMBED_CLASS)) return { html, failed: [] };

  const doc = parseHtmlSafely(appended ? html.slice(0, -appended.length) : html);
  const tail = appended ? parseHtmlSafely(appended) : null;
  const roots = tail ? [doc.body, tail.body] : [doc.body];
  const marked = roots.flatMap(root =>
    Array.from(root.querySelectorAll(`.${SIGNATURE_EMBED_CLASS}`)),
  );
  if (!marked.length) return { html, failed: [] };

  const own = ownPictures(signature);
  const linked = new Set<string>();
  const region = scope === 'body' ? signatureImagesInBody(doc) : null;
  const selected = new Map<Element, string>();
  for (const img of marked) {
    const url = img.getAttribute('src') ?? '';
    if (img.matches('img') && needsInlinePart(img) && (!region || img.ownerDocument === tail || region.has(img))) {
      if (own.has(url)) {
        selected.set(img, url);
        if (defer) continue;
      } else if ((scope !== 'signature' || !signature) && EMBEDDABLE_SRC.test(url)) {
        // The sender or signature may have changed since the picture was inserted.
        linked.add(url);
      }
    }
    removeMarker(img);
  }

  const urls = defer ? [] : [...new Set(selected.values())];
  const images = new Map(await Promise.all(urls.map(
    async (url) => [url, await fetch(url).catch(() => null)] as const,
  )));
  // Inline parts are deduplicated by their data URI, in document order.
  const counted = new Set<string>();
  for (const url of urls) {
    const data = images.get(url);
    if (!data || counted.has(data)) continue;
    const bytes = imageBytes(data);
    if (bytes > maxUpload || bytes > remaining) {
      images.delete(url);
    } else {
      remaining -= bytes;
      counted.add(data);
    }
  }
  for (const [img, url] of selected) {
    const data = images.get(url);
    if (!data) continue;
    img.setAttribute(SIGNATURE_IMAGE_SOURCE, url);
    img.setAttribute('src', data);
  }

  for (const url of urls) if (!images.get(url)) linked.add(url);
  return { html: roots.map(root => root.innerHTML).join(''), failed: [...linked] };
}

function removeMarker(img: Element) {
  img.classList.remove(SIGNATURE_EMBED_CLASS);
  if (!img.getAttribute('class')) img.removeAttribute('class');
}

/** A message signed offline has to be complete before it reaches the outbox. */
export function linkedForSigning(html: string): string {
  if (!html.includes(SIGNATURE_EMBED_CLASS)) return html;
  const doc = parseHtmlSafely(html);
  const marked = doc.querySelectorAll(`.${SIGNATURE_EMBED_CLASS}`);
  if (!marked.length) return html;
  marked.forEach(removeMarker);
  return doc.body.innerHTML;
}

/** The same message with its web pictures linked again if the server refuses their size. */
export function signatureImageLinks(html: string): { html: string; urls: string[] } | null {
  if (!html.includes(SIGNATURE_IMAGE_SOURCE)) return null;
  const doc = parseHtmlSafely(html);
  const urls = new Set<string>();
  for (const img of doc.querySelectorAll(`[${SIGNATURE_IMAGE_SOURCE}]`)) {
    const url = img.getAttribute(SIGNATURE_IMAGE_SOURCE)!;
    if (img.matches('img') && needsInlinePart(img) && EMBEDDABLE_SRC.test(url) && img.getAttribute('src')?.startsWith('data:image/')) {
      img.setAttribute('src', url);
      urls.add(url);
    }
    img.removeAttribute(SIGNATURE_IMAGE_SOURCE);
  }
  return urls.size ? { html: doc.body.innerHTML, urls: [...urls] } : null;
}
