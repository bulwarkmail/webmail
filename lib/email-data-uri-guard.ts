import { applyCssEdits, styleElementText, type CssEdit } from './email-external-resources';
import { cssPieces } from './style-declarations';

/**
 * Media elements where DOMPurify waves any `data:` URI through. Its attribute
 * check short-circuits on `DATA_URI_TAGS` *before* ALLOWED_URI_REGEXP is
 * consulted, and the set can only be extended via config (ADD_DATA_URI_TAGS),
 * never trimmed - so the regexp's careful SVG exclusion is unreachable for
 * these tags and has to be re-applied by hand. `<image>` is absent on purpose:
 * the HTML parser rewrites it to `<img>`.
 */
const DATA_URI_BYPASS_TAGS = new Set(['IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK']);

/** Raster image types that stay allowed as a data: URI (mirrors EMAIL_SANITIZE_CONFIG.ALLOWED_URI_REGEXP in lib/email-sanitization.ts). */
const RASTER_IMAGE_DATA_URI =
  /^data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)[;,]/i;

/**
 * True if a `srcset` value carries a `data:` URI that isn't an allowed inline
 * raster image. srcset candidates are comma-separated, but a data: URI itself
 * contains commas, so the value can't be split into candidates reliably.
 * Instead every `data:` occurrence is checked where it stands: its MIME type
 * must be on the raster allowlist. The token is captured through the first
 * comma so the plain form (`data:image/gif,...`) keeps the `[;,]` terminator
 * the raster regexp requires - same verdict as the src path for the same URI.
 * One disallowed hit condemns the whole attribute. No whitespace
 * pre-normalization here: whitespace splits srcset tokens before the URL
 * parser ever runs, so unlike in `src` it cannot hide a scheme inside a
 * candidate.
 */
function srcsetHasDisallowedDataUri(srcset: string): boolean {
  const dataUris = srcset.match(/data:[^,\s]*,?/gi);
  if (!dataUris) return false;
  return dataUris.some((uri) => !RASTER_IMAGE_DATA_URI.test(uri));
}

/**
 * Drop `data:` URIs that aren't inline raster images from media elements.
 * DOMPurify cannot inspect the bytes inside a data: URI, so an SVG payload can
 * carry <script>/<foreignObject> that the surrounding sanitizer never sees -
 * the same reason ALLOWED_URI_REGEXP excludes image/svg+xml for every other
 * element. Browsers render SVG-in-<img> in secure static mode, so this closes
 * the gap between what the sanitizer promises and what it enforces rather than
 * a live script vector.
 */
export function restrictDataUriResourcesOnNode(node: Element): void {
  if (!DATA_URI_BYPASS_TAGS.has(node.tagName)) return;
  for (const attr of ['src', 'href', 'xlink:href']) {
    const value = node.getAttribute(attr);
    if (!value) continue;
    // Mirror the URL parser (and isExternalResourceUrl): C0 controls and
    // spaces are ignored, so they can't be used to hide the scheme.
    // eslint-disable-next-line no-control-regex
    const normalized = value.replace(/[\u0000-\u0020]+/g, '');
    if (/^data:/i.test(normalized) && !RASTER_IMAGE_DATA_URI.test(normalized)) {
      node.removeAttribute(attr);
    }
  }
  // DOMPurify URI-tests srcset as one string, so an allowed first candidate
  // waves every later one through - re-check per candidate. The external
  // blocker's data-blocked-srcset stash gets the same treatment: it shares
  // this hook pass with no ordering guarantee, and a stashed disallowed
  // candidate must not outlive the live attribute.
  for (const attr of ['srcset', 'data-blocked-srcset']) {
    const value = node.getAttribute(attr);
    if (value && srcsetHasDisallowedDataUri(value)) {
      node.removeAttribute(attr);
    }
  }
}

/** A data: address of an SVG picture, blanks taken out. */
const SVG_DATA_URI = /^data:[^,;]*svg/i;

/** CSS without the SVG pictures written into it; pictures of pixels, fonts and all else stay as they are. */
export function withoutSvgPictures(css: string): string {
  // `data:` can hide behind escapes and tabs only.
  if (!/data:|[\\\t]/i.test(css)) return css;
  const edits: CssEdit[] = [];
  for (const { type, start, end, value } of cssPieces(css)) {
    // eslint-disable-next-line no-control-regex
    if (type === 'comment' || !SVG_DATA_URI.test(value.replace(/[\u0000-\u0020]+/g, ''))) continue;
    edits.push({ start, end, text: type === 'url' ? 'url()' : '""' });
  }
  return edits.length > 0 ? applyCssEdits(css, edits) : css;
}

/**
 * The attribute rule above for the CSS of a sanitized element, its style and
 * for a <style> its sheet: pictures of pixels only. Runs last, so it judges
 * the CSS as it goes out.
 */
export function restrictCssPicturesOnNode(node: Element): void {
  for (const attr of ['style', 'data-blocked-style']) {
    const style = node.getAttribute(attr);
    const next = style && withoutSvgPictures(style);
    if (next !== style) node.setAttribute(attr, next ?? '');
  }
  if (node.tagName !== 'STYLE') return;
  const css = node.textContent || '';
  const next = withoutSvgPictures(css);
  if (next !== css) node.textContent = styleElementText(next);
}
