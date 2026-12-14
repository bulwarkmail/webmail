import { proxiedResourceUrl } from './remote-content-proxy';
import { parseHtmlSafely } from './email-text';
import { browserUrlInput, formatSrcset, isAppHostUrl, parseSrcset, resolveLikeBrowser, type SrcsetCandidate } from './browser-url';
import { cssReferences, type CssReference } from './style-declarations';

/**
 * External resources in a message body: recognising them (in attributes, CSS
 * and srcset), blocking them while remote content is off, loading them
 * through this server's proxy when the admin turned that on (#1021), and
 * parking them in HTML the app document shows. Runs inside the sanitizer's
 * hook pass (sanitizeEmailBodyForIframe) and on its own; needs no DOMPurify.
 */

/**
 * 1x1 transparent GIF used to replace a blocked external <img> so the layout
 * doesn't reflow to a broken-image icon. The real URL is stashed in
 * `data-blocked-src` for restore.
 *
 * Deliberately a raster GIF, not an SVG: `restrictDataUriResourcesOnNode`
 * removes every non-raster data: URI from media elements, and it runs in the
 * same afterSanitizeAttributes pass as the external-content blocking above.
 * An SVG placeholder would depend on which of the two happens to run first.
 */
export const TRANSPARENT_BLOCKED_PIXEL =
  'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';

/**
 * True if a resource URL would trigger an external (network) fetch once the
 * browser normalizes it. The URL parser removes ASCII tab/newline characters
 * anywhere in the string and trims leading/trailing C0-control + space before
 * resolving, so `"\n\nhttps://t"` and `"h\ttps://t"` are both external even
 * though they don't literally start with "https://" (the `imgNewlineSrc`
 * tracking bypass). Protocol-relative `//host` is external too, and so is
 * every other scheme (ftp:, ...), which otherwise only the CSP would stop.
 * data:, blob:, and cid: are inline/local and never count as external.
 *
 * The parser also reads `\` as `/` in http(s) URLs and needs no slashes
 * after the scheme, so `/\host`, `https:\\host` and `https:host` all load
 * from another host.
 */
export function isExternalResourceUrl(value: string | null | undefined): boolean {
  if (!value) return false;
  // Mirror the URL parser: drop every ASCII C0-control and space char it
  // ignores (leading/trailing trim plus tab/newline/CR removed anywhere).
  // eslint-disable-next-line no-control-regex
  const normalized = value.replace(/[\u0000-\u0020]+/g, '').replace(/\\/g, '/');
  if (/^(?:https?:|\/\/)/i.test(normalized)) return true;
  return /^[a-z][a-z0-9+.-]*:/i.test(normalized) && !/^(?:data|blob|cid):/i.test(normalized);
}

/** A hex escape's character: U+FFFD for zero, a surrogate or a number past the last code point, as the browser reads them. */
function codePointText(code: number): string {
  return !code || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code);
}

/** Characters that end or open something when they stand unescaped: quotes, brackets, the backslash. */
const CSS_SYNTAX_CHARS = new Set(['"', "'", '\\', '(', ')']);
/** White space, which separates two words when it stands unescaped: kept as the hex escape of its code. */
const CSS_SPACE_ESCAPE: Record<string, string> = { ' ': '\\20 ', '\t': '\\9 ', '\n': '\\a ', '\r': '\\a ', '\f': '\\a ' };

/**
 * Decode CSS escape sequences so escaped tracking URLs can be recognised.
 * `\68ttp://x` and `\000068ttp://x` both decode to `http://x` (the `cssEscape`
 * bypass). Handles the two CSS escape forms: 1-6 hex digits (optionally
 * followed by one whitespace) and a backslash before any other character.
 *
 * The result is read as CSS again, so an escaped quote, bracket, backslash
 * or white space stays escaped (`\"`, `\22 ` and `\9` come out as `\"` and
 * `\9 `): decoded, it would end a string, a url() or a word that the
 * browser reads on (`width:600px\9` is no width to it). cssEscapedText
 * gives the text such a piece stands for.
 */
export function decodeCssEscapes(value: string): string {
  // The one white space a hex escape takes is CSS white space only: a
  // no-break space after it is part of the text.
  return value.replace(/\\([0-9a-fA-F]{1,6})(?:\r\n|[ \t\n\r\f])?|\\(.)/g, (_full, hex, char) => {
    const decoded = hex ? codePointText(parseInt(hex, 16)) : (char ?? '');
    if (CSS_SYNTAX_CHARS.has(decoded)) return `\\${decoded}`;
    return CSS_SPACE_ESCAPE[decoded] ?? decoded;
  });
}

/** The text of a string or url() body after decodeCssEscapes, with the escapes it kept taken out. */
function cssEscapedText(value: string): string {
  if (!value.includes('\\')) return value;
  return value.replace(/\\(20|9|a) |\\([\s\S]?)/g, (_full, hex: string | undefined, char: string | undefined) => (
    hex ? String.fromCharCode(parseInt(hex, 16)) : char ?? ''
  ));
}

/**
 * CSS as a <style> element's text after decodeCssEscapes: every `<` is
 * written as its escape again. A style element's text is serialized as it
 * is, so a decoded `</style>` would end the element and what follows would
 * reach the frame as markup the sanitizer never saw.
 */
export function styleElementText(css: string): string {
  return css.replace(/</g, '\\3c ');
}

/**
 * `css.replace(CSS_URL_PATTERN, (full, quote, inner) => ...)` for every
 * url() as the browser tokenizes it (cssReferences): `full` is the url() as
 * written, `quote` the quote of its string ('' when unquoted) and `inner`
 * the address as the browser reads it. A `url(` inside a comment or a
 * string, or one that continues a name, is none; a string is read to its
 * real end, a bracket inside it included.
 */
const CSS_URL_PATTERN = {
  [Symbol.replace](css: string, replacer: (full: string, quote: string, inner: string) => string): string {
    let out = '';
    let from = 0;
    for (const ref of cssReferences(css)) {
      if (ref.kind !== 'url') continue;
      out += css.slice(from, ref.start) + replacer(css.slice(ref.start, ref.end), ref.quote, ref.value);
      from = ref.end;
    }
    return from === 0 ? css : out + css.slice(from);
  },
};

/** `css` without the @import statements `drop` says yes to, read as the browser reads them (cssReferences). */
function dropImports(css: string, drop: (ref: CssReference) => boolean): string {
  let out = '';
  let from = 0;
  let dropped = false;
  for (const ref of cssReferences(css)) {
    if (ref.kind !== 'import' || ref.start < from || !drop(ref)) continue;
    out += css.slice(from, ref.start);
    from = ref.end;
    dropped = true;
  }
  return dropped ? out + css.slice(from) : css;
}
const CSS_IMAGE_SET_OPEN = /(?:-webkit-)?image-set\(/gi;
// A string also ends at the end of the text: the browser reads one that is
// never closed as a string all the same. An escaped quote is part of it;
// cssEscapedText gives the text the match's inside stands for.
const CSS_STRING_PATTERN = /(['"])((?:\\[\s\S]|(?!\1)[^\\\n])*)(?:\1|\\?$)/g;
const CSS_CLOSER: Record<string, string> = { '(': ')', '[': ']', '{': '}' };

/**
 * Each image-set() of a CSS text through `replacer`, as String.replace would
 * with a pattern for the whole function: `full` is the function as written,
 * `args` what is between its brackets. image-set() takes plain strings as
 * well as url()s. It ends at its closing bracket, read as the browser reads
 * it (brackets inside nest, a bracket in a string or a comment doesn't
 * count), or at the end of the text, where the browser closes every function
 * that is still open.
 */
function replaceImageSets(css: string, replacer: (full: string, args: string) => string): string {
  let out = '';
  let from = 0;
  CSS_IMAGE_SET_OPEN.lastIndex = 0;
  for (let open = CSS_IMAGE_SET_OPEN.exec(css); open; open = CSS_IMAGE_SET_OPEN.exec(css)) {
    const argsStart = open.index + open[0].length;
    const closers = [')'];
    let i = argsStart;
    while (i < css.length && closers.length > 0) {
      const ch = css[i];
      if (ch === '"' || ch === "'") {
        i++;
        while (i < css.length && css[i] !== ch && css[i] !== '\n') i += css[i] === '\\' ? 2 : 1;
        i++;
      } else if (ch === '/' && css[i + 1] === '*') {
        const end = css.indexOf('*/', i + 2);
        i = end < 0 ? css.length : end + 2;
      } else if (ch === '\\') {
        i += 2;
      } else {
        if (CSS_CLOSER[ch]) closers.push(CSS_CLOSER[ch]);
        else if (ch === closers[closers.length - 1]) closers.pop();
        i++;
      }
    }
    const end = Math.min(i, css.length);
    const args = css.slice(argsStart, closers.length === 0 ? end - 1 : end);
    out += css.slice(from, open.index) + replacer(css.slice(open.index, end), args);
    from = end;
    CSS_IMAGE_SET_OPEN.lastIndex = end;
  }
  return from === 0 ? css : out + css.slice(from);
}

function imageSetHasExternalUrl(args: string): boolean {
  let found = false;
  args.replace(CSS_STRING_PATTERN, (full, _q, inner: string) => {
    if (isExternalResourceUrl(cssEscapedText(inner))) found = true;
    return full;
  });
  return found || styleHasExternalCssUrl(args);
}

function styleHasExternalCssUrl(css: string): boolean {
  let found = false;
  css.replace(CSS_URL_PATTERN, (full, _q, inner: string) => {
    if (isExternalResourceUrl(inner)) found = true;
    return full;
  });
  return found;
}

/**
 * True if any `url(...)` or `image-set(...)` in a CSS string resolves to an
 * external resource. Escapes are decoded first: `\75 rl(` is `url(`.
 */
export function styleHasExternalUrl(style: string): boolean {
  const decoded = decodeCssEscapes(style);
  if (styleHasExternalCssUrl(decoded)) return true;
  let found = false;
  replaceImageSets(decoded, (full, args) => {
    if (imageSetHasExternalUrl(args)) found = true;
    return full;
  });
  return found;
}

/**
 * Replace every external `url(...)` in a CSS string with an empty `url()`
 * and drop an `image-set(...)` that names one. Returns the input unchanged
 * when nothing external is present; otherwise the escape-decoded CSS, since
 * an escaped `url` keyword can only be found and removed once decoded.
 */
export function stripExternalCssUrls(style: string): string {
  if (!styleHasExternalUrl(style)) return style;
  return replaceImageSets(decodeCssEscapes(style), (full, args) => (imageSetHasExternalUrl(args) ? 'none' : full))
    .replace(CSS_URL_PATTERN, (full, _q, inner: string) => (isExternalResourceUrl(inner) ? 'url()' : full));
}

/**
 * Neutralise external references in a full stylesheet (a kept `<style>` block).
 * The iframe sanitiser keeps `<style>`, so its CSS can auto-load remote
 * resources (background `url()`, `@font-face`, `@import`) that the per-node
 * attribute walk in `blockExternalResourcesOnNode` never sees. The strict
 * iframe CSP already blocks those fetches at the network level; this strips the
 * references from the CSS text itself as defence-in-depth.
 *
 * Escapes are decoded on the WHOLE block first because the "css escape" tracker
 * escapes the `url` keyword itself (`\75\72\6C(` -> `url(`) - a literal `url(`
 * match would miss it. Returns the original (escapes intact) when nothing
 * external is present, so callers can detect a change by identity. (#457)
 */
export function stripExternalStyleSheetCss(css: string): string {
  if (!css) return css;
  const decoded = decodeCssEscapes(css);
  if (!/url\(|@import|image-set\(/i.test(decoded)) return css;
  let changed = false;
  // External url(...) anywhere in the sheet (also covers `@import url(...)`).
  let result = decoded.replace(CSS_URL_PATTERN, (full, _q, inner: string) => {
    if (isExternalResourceUrl(inner)) {
      changed = true;
      return 'url()';
    }
    return full;
  });
  result = replaceImageSets(result, (full, args) => {
    if (imageSetHasExternalUrl(args)) {
      changed = true;
      return 'none';
    }
    return full;
  });
  // A remote sheet named by a string (`@import "https://…"`); one named by a
  // url() was emptied above.
  const imported = dropImports(result, (ref) => ref.form === 'string' && isExternalResourceUrl(ref.value));
  if (imported !== result) {
    changed = true;
    result = imported;
  }
  return changed ? result : css;
}

/** True if a srcset attribute lists at least one external candidate URL. */
function srcsetHasExternalUrl(srcset: string): boolean {
  // Split by the HTML rules (ASCII white space only), as the own-origin pass does.
  return parseSrcset(srcset).some((candidate) => isExternalResourceUrl(candidate.url));
}

/**
 * Neutralise every external-resource vector on a single sanitized element,
 * stashing the original value in a `data-blocked-*` attribute for later
 * restore. Covers the vectors Email Privacy Tester exercises beyond a bare
 * `<img src>`: whitespace/newline in src, `<picture><source srcset>`,
 * `<video poster>`/media src, the legacy `background` attribute, and inline
 * `style` url() (including CSS-escaped URLs).
 *
 * This is the first line of defence (it drives the "external content blocked"
 * banner and placeholder swap); the iframe's strict img-src/media-src/font-src
 * CSP is the guaranteed network-level backstop for anything expressed in ways
 * the DOM walk can't see (e.g. `<style>`-tag rules).
 *
 * @returns true if anything on the node was blocked.
 */
export function blockExternalResourcesOnNode(node: Element): boolean {
  let blocked = false;
  const tag = node.tagName;

  if (tag === 'IMG') {
    const src = node.getAttribute('src');
    if (isExternalResourceUrl(src)) {
      node.setAttribute('data-blocked-src', src!.trim());
      node.setAttribute('src', TRANSPARENT_BLOCKED_PIXEL);
      node.setAttribute('alt', '');
      (node as HTMLElement).style.display = 'none';
      blocked = true;
    }
  }

  // Responsive images: <img srcset> and <picture><source srcset>.
  if (tag === 'IMG' || tag === 'SOURCE') {
    const srcset = node.getAttribute('srcset');
    if (srcset && srcsetHasExternalUrl(srcset)) {
      node.setAttribute('data-blocked-srcset', srcset);
      node.removeAttribute('srcset');
      blocked = true;
    }
  }

  // <source src> for <video>/<audio> (and rare <picture> src).
  if (tag === 'SOURCE') {
    const src = node.getAttribute('src');
    if (isExternalResourceUrl(src)) {
      node.setAttribute('data-blocked-src', src!.trim());
      node.removeAttribute('src');
      blocked = true;
    }
  }

  // <video poster> and direct <video>/<audio> src.
  if (tag === 'VIDEO' || tag === 'AUDIO') {
    const poster = node.getAttribute('poster');
    if (isExternalResourceUrl(poster)) {
      node.setAttribute('data-blocked-poster', poster!.trim());
      node.removeAttribute('poster');
      blocked = true;
    }
    const src = node.getAttribute('src');
    if (isExternalResourceUrl(src)) {
      node.setAttribute('data-blocked-src', src!.trim());
      node.removeAttribute('src');
      blocked = true;
    }
  }

  // Legacy table/cell background attribute.
  const bgAttr = node.getAttribute('background');
  if (isExternalResourceUrl(bgAttr)) {
    node.setAttribute('data-blocked-background', bgAttr!.trim());
    node.removeAttribute('background');
    blocked = true;
  }

  // Inline style url() — read the raw attribute so CSS escapes survive for
  // decoding, then strip only the external urls.
  const styleAttr = node.getAttribute('style');
  if (styleAttr && styleHasExternalUrl(styleAttr)) {
    node.setAttribute('data-blocked-style', styleAttr);
    node.setAttribute('style', stripExternalCssUrls(styleAttr));
    blocked = true;
  }

  // <style> block CSS: the iframe sanitiser keeps these, so url()/@font-face/
  // @import inside them can auto-load remote resources the attribute walk above
  // never sees. Strip external refs from the stylesheet text (the strict iframe
  // CSP is the network backstop; this is defence-in-depth). (#457)
  if (tag === 'STYLE') {
    const css = node.textContent || '';
    const cleaned = stripExternalStyleSheetCss(css);
    if (cleaned !== css) {
      node.textContent = styleElementText(cleaned);
      blocked = true;
    }
  }

  return blocked;
}

/** Each external url() and image-set() string in CSS pointed at the proxy; unproxiable ones emptied. */
function proxyCssUrls(css: string, proxyBase: string): string {
  if (!styleHasExternalUrl(css)) return css;
  const proxied = (inner: string) => proxiedResourceUrl(inner, proxyBase);
  return replaceImageSets(decodeCssEscapes(css), (full, args) => {
    if (!imageSetHasExternalUrl(args)) return full;
    const rewritten = args.replace(CSS_STRING_PATTERN, (str, q: string, escaped: string) => {
      const inner = cssEscapedText(escaped);
      if (!isExternalResourceUrl(inner)) return str;
      const url = proxied(inner);
      return url ? `${q}${url}${q}` : `${q}${q}`;
    });
    return full.replace(args, () => rewritten);
  })
    .replace(CSS_URL_PATTERN, (full, _q, inner: string) => {
      if (!isExternalResourceUrl(inner) || inner.startsWith(proxyBase)) return full;
      const url = proxied(inner);
      return url ? `url("${url}")` : 'url()';
    });
}

/** A srcset with its external candidates proxied, unproxiable ones left out; null when none is left. */
function proxySrcset(srcset: string, proxyBase: string): string | null {
  // A data: URI holds commas, so such a list can't be split safely.
  if (/data:/i.test(srcset)) return null;
  // Split by the HTML rules (ASCII white space only), as the browser picks.
  const candidates: SrcsetCandidate[] = [];
  for (const candidate of parseSrcset(srcset)) {
    if (!isExternalResourceUrl(candidate.url)) {
      candidates.push(candidate);
      continue;
    }
    const proxied = proxiedResourceUrl(candidate.url, proxyBase);
    if (proxied) candidates.push({ url: proxied, descriptor: candidate.descriptor });
  }
  return candidates.length > 0 ? formatSrcset(candidates) : null;
}

/**
 * Load-through-the-server counterpart of {@link blockExternalResourcesOnNode}
 * for a message whose remote content is allowed while the admin's
 * `remoteContentProxyEnabled` gate is on (#1021). Every remote picture
 * (img src and srcset, picture sources, video posters, background
 * attributes, url() and image-set() in styles and <style> blocks) is pointed
 * at /api/remote-content on this server. What the route doesn't serve
 * (audio and video sources, tracks, @import) is dropped, and the frame's CSP
 * (emailIframeCsp with the same proxyBase) refuses anything else remote.
 */
export function proxyExternalResourcesOnNode(node: Element, proxyBase: string): void {
  const tag = node.tagName;
  const proxyAttr = (attr: string, keepUnproxied = false) => {
    const value = node.getAttribute(attr);
    if (!isExternalResourceUrl(value) || value!.startsWith(proxyBase)) return;
    const url = proxiedResourceUrl(value, proxyBase);
    if (url) node.setAttribute(attr, url);
    else if (keepUnproxied) node.setAttribute(attr, TRANSPARENT_BLOCKED_PIXEL);
    else node.removeAttribute(attr);
  };

  if (tag === 'IMG') proxyAttr('src', true);
  if (tag === 'IMG' || tag === 'SOURCE') {
    const srcset = node.getAttribute('srcset');
    if (srcset && srcsetHasExternalUrl(srcset)) {
      const next = proxySrcset(srcset, proxyBase);
      if (next) node.setAttribute('srcset', next);
      else node.removeAttribute('srcset');
    }
  }
  if (tag === 'VIDEO') proxyAttr('poster');
  // Audio and video are not proxied.
  if (tag === 'SOURCE' || tag === 'VIDEO' || tag === 'AUDIO' || tag === 'TRACK') {
    if (isExternalResourceUrl(node.getAttribute('src'))) node.removeAttribute('src');
  }
  proxyAttr('background');

  const styleAttr = node.getAttribute('style');
  if (styleAttr && styleHasExternalUrl(styleAttr)) {
    node.setAttribute('style', proxyCssUrls(styleAttr, proxyBase));
  }

  if (tag === 'STYLE') {
    const css = node.textContent || '';
    const decoded = decodeCssEscapes(css);
    if (/url\(|@import|image-set\(/i.test(decoded)) {
      // A remote sheet is never fetched; its pictures would not be ours to check.
      const withoutImports = dropImports(decoded, () => true);
      const next = proxyCssUrls(withoutImports, proxyBase);
      if (next !== css) node.textContent = styleElementText(next);
    }
  }
}

const PARKED_ATTR_PREFIX = 'data-bulwark-remote-';
const PARKABLE_URL_ATTRS = ['src', 'poster', 'background'] as const;

/**
 * Display-only counterpart of {@link blockExternalResourcesOnNode} for HTML
 * that is rendered in the app document itself (the quoted original in the
 * composer) and still has to be sent as written. Every external resource
 * reference is parked in a `data-bulwark-remote-*` attribute so nothing
 * loads, and {@link restoreRemoteResources} puts it back exactly. Parsing
 * happens in an inert DOMParser document, which fetches nothing.
 *
 * With `proxyBase` (remote content allowed while the admin's
 * `remoteContentProxyEnabled` gate is on, #1872) the parked pictures show
 * through this server instead, as {@link proxyExternalResourcesOnNode} points
 * them in the viewer; the originals stay parked for the way back.
 */
export function parkRemoteResources(html: string, proxyBase?: string | null): { html: string; parked: boolean } {
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  let parked = false;
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    const originals: [string, string][] = [];
    for (const attr of PARKABLE_URL_ATTRS) {
      const value = el.getAttribute(attr);
      if (isExternalResourceUrl(value)) {
        el.setAttribute(PARKED_ATTR_PREFIX + attr, value!);
        el.removeAttribute(attr);
        originals.push([attr, value!]);
        parked = true;
      }
    }
    const srcset = el.getAttribute('srcset');
    if (srcset && srcsetHasExternalUrl(srcset)) {
      el.setAttribute(PARKED_ATTR_PREFIX + 'srcset', srcset);
      el.removeAttribute('srcset');
      originals.push(['srcset', srcset]);
      parked = true;
    }
    const style = el.getAttribute('style');
    if (style && styleHasExternalUrl(style)) {
      el.setAttribute(PARKED_ATTR_PREFIX + 'style', style);
      el.setAttribute('style', stripExternalCssUrls(style));
      originals.push(['style', style]);
      parked = true;
    }
    // A <style> sheet's text is not parked, so it couldn't be put back.
    if (proxyBase && originals.length > 0 && el.tagName !== 'STYLE') {
      for (const [attr, value] of originals) el.setAttribute(attr, value);
      proxyExternalResourcesOnNode(el, proxyBase);
    }
  }
  return { html: parked ? doc.body.innerHTML : html, parked };
}

/** Undo {@link parkRemoteResources} so the HTML carries its original references again. */
export function restoreRemoteResources(html: string): string {
  if (!html.includes(PARKED_ATTR_PREFIX)) return html;
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  for (const el of Array.from(doc.body.querySelectorAll('*'))) {
    for (const attr of Array.from(el.attributes)) {
      if (!attr.name.startsWith(PARKED_ATTR_PREFIX)) continue;
      el.setAttribute(attr.name.slice(PARKED_ATTR_PREFIX.length), attr.value);
      el.removeAttribute(attr.name);
    }
  }
  return doc.body.innerHTML;
}

/** The webmail's own origin, or null outside a browser. */
function currentAppOrigin(): string | null {
  if (typeof window === 'undefined') return null;
  const origin = window.location?.origin;
  return origin && origin !== 'null' ? origin : null;
}

/**
 * True if a resource URL would load from the webmail's own origin: a
 * relative path, which resolves against the app's page (the frame is a
 * srcdoc document), or an absolute address on the app's host. With remote
 * content allowed the frame's CSP names http: and https:, which take in the
 * app's origin too, and a source list can't leave one host out: so the
 * sanitizing pass takes these out, in every mode. A mail's resources come
 * from its own parts (blob:, cid:, data:) and from remote hosts, never from
 * the app, where they would be requests with the user's session.
 */
export function isAppOriginResourceUrl(value: string | null | undefined, origin: string | null = currentAppOrigin()): boolean {
  if (!value || !origin) return false;
  // Read as the browser reads it (lib/browser-url.ts): `h ttps://../api`
  // and `c id:/../api` are relative paths on the app's origin.
  const input = browserUrlInput(value);
  if (!input || input.startsWith('#')) return false;
  const url = resolveLikeBrowser(input, `${origin}/`);
  // What doesn't parse can't be told apart: taken out.
  if (!url) return true;
  return isAppHostUrl(url, origin);
}

/** CSS with every url() and image-set() string that would load from the app's origin emptied. */
function stripAppOriginCssUrls(css: string, origin: string): string {
  const appUrl = (inner: string) => isAppOriginResourceUrl(inner, origin);
  const hasAppUrl = (text: string) => {
    let found = false;
    text.replace(CSS_URL_PATTERN, (full, _q, inner: string) => { if (appUrl(inner)) found = true; return full; });
    replaceImageSets(text, (full, args) => {
      args.replace(CSS_STRING_PATTERN, (str, _q2, inner: string) => { if (appUrl(cssEscapedText(inner))) found = true; return str; });
      return full;
    });
    if (cssReferences(text).some((ref) => ref.kind === 'import' && ref.form === 'string')) found = true;
    return found;
  };
  const decoded = decodeCssEscapes(css);
  if (!hasAppUrl(decoded)) return css;
  // A sheet named by a string stays only when it is remote: the other
  // passes judge it there. One on the app's origin goes, in every mode.
  const withoutImports = dropImports(decoded, (ref) => ref.form === 'string' && !isExternalResourceUrl(ref.value));
  return replaceImageSets(withoutImports, (full, args) =>
    full.replace(args, () => args.replace(CSS_STRING_PATTERN, (str, q: string, inner: string) => (appUrl(cssEscapedText(inner)) ? `${q}${q}` : str))))
    .replace(CSS_URL_PATTERN, (full, _q, inner: string) => (appUrl(inner) ? 'url()' : full));
}

/**
 * Take out every resource reference on a sanitized element that would load
 * from the webmail's own origin (isAppOriginResourceUrl): img src, srcset
 * candidates, media src and posters, the background attribute, url() and
 * image-set() in its style and, for a <style>, in its sheet. Never offered
 * for loading: nothing is kept to restore.
 */
export function blockAppOriginResourcesOnNode(node: Element, origin: string | null = currentAppOrigin()): void {
  if (!origin) return;
  const tag = node.tagName;
  const appUrl = (value: string | null) => isAppOriginResourceUrl(value, origin);

  if (tag === 'IMG' && appUrl(node.getAttribute('src'))) {
    node.setAttribute('src', TRANSPARENT_BLOCKED_PIXEL);
    node.setAttribute('alt', '');
    (node as HTMLElement).style.display = 'none';
  }
  if (tag === 'IMG' || tag === 'SOURCE') {
    const srcset = node.getAttribute('srcset');
    if (srcset) {
      // Each candidate on its own, as the browser picks one (a data: URL keeps its commas).
      const candidates = parseSrcset(srcset);
      const kept = candidates.filter((c) => !appUrl(c.url));
      if (kept.length === 0) node.removeAttribute('srcset');
      else if (kept.length !== candidates.length) node.setAttribute('srcset', formatSrcset(kept));
    }
  }
  if (tag === 'SOURCE' || tag === 'VIDEO' || tag === 'AUDIO' || tag === 'TRACK') {
    if (appUrl(node.getAttribute('src'))) node.removeAttribute('src');
  }
  if (tag === 'VIDEO' && appUrl(node.getAttribute('poster'))) node.removeAttribute('poster');
  if (appUrl(node.getAttribute('background'))) node.removeAttribute('background');

  const styleAttr = node.getAttribute('style');
  if (styleAttr && /url\(|image-set\(|\\/i.test(styleAttr)) {
    const next = stripAppOriginCssUrls(styleAttr, origin);
    if (next !== styleAttr) node.setAttribute('style', next);
  }
  if (tag === 'STYLE') {
    const css = node.textContent || '';
    const next = stripAppOriginCssUrls(css, origin);
    if (next !== css) node.textContent = styleElementText(next);
  }
}

/**
 * Sanitized HTML that goes into the app's own document (the print copy) with
 * every resource on the app's origin taken out (blockAppOriginResourcesOnNode).
 * There the frame's CSP doesn't apply, and the app's allows its own origin.
 */
export function withoutAppOriginResources(html: string, origin: string | null = currentAppOrigin()): string {
  if (!origin || !html) return html;
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  doc.body.querySelectorAll('*').forEach((el) => blockAppOriginResourcesOnNode(el, origin));
  return doc.body.innerHTML;
}

/**
 * Collapse empty containers left behind when external images are blocked.
 * Walks up from each blocked img to find the nearest table cell or wrapper div
 * and hides it if it contains no meaningful visible content.
 */
export function collapseBlockedImageContainers(html: string): string {
  // Wrapped in <body> so a leading <style> stays in the body instead of being
  // hoisted into <head>, where body.innerHTML below would drop it.
  const doc = parseHtmlSafely(`<body>${html}</body>`);

  // Each blocked image's container, found once per image; each container is
  // then judged once, however many images it holds. Judging it again per
  // image read the whole cell once per image: quadratic in a cell of many.
  const containers = new Map<HTMLElement, number>();
  doc.querySelectorAll('img[data-blocked-src]').forEach((img) => {
    let el: HTMLElement | null = img.parentElement;
    while (el && el !== doc.body) {
      if (el.tagName === 'TD' || el.tagName === 'TH' || (el.tagName === 'DIV' && el.parentElement?.tagName === 'TD')) {
        containers.set(el, (containers.get(el) ?? 0) + 1);
        break;
      }
      if (el.tagName === 'TABLE' || el.tagName === 'TR') break;
      el = el.parentElement;
    }
  });

  for (const [el, images] of containers) {
    const hasVisibleText = el.textContent?.replace(/[\s\u00A0]+/g, '').trim();
    const hasVisibleMedia = el.querySelector('img:not([data-blocked-src]), video, canvas');
    const hasLinks = el.querySelector('a[href]');
    if (hasVisibleText || hasVisibleMedia || hasLinks) continue;
    el.setAttribute('data-blocked-collapsed-style', el.style.cssText);
    el.style.display = 'none';
    el.style.height = '0';
    el.style.padding = '0';
    el.style.overflow = 'hidden';
    // A cell with more than one blocked image has always carried the
    // collapsed style here (each image collapsed it again); nothing reads it
    // back, and the output stays as it was.
    if (images > 1) el.setAttribute('data-blocked-collapsed-style', el.style.cssText);
  }

  return doc.body.innerHTML;
}
