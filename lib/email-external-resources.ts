import { proxiedResourceUrl } from './remote-content-proxy';
import { parseHtmlSafely } from './email-text';
import { browserUrlInput, formatSrcset, isAppHostUrl, parseSrcset, resolveLikeBrowser, type SrcsetCandidate } from './browser-url';
import { cssReferences, type CssReference, type CssSpan } from './style-declarations';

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
 * browser reads on (`width:600px\9` is no width to it). cssReferences
 * reads the text such a piece stands for.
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

/**
 * CSS as a <style> element's text, safe to serialize. The text is
 * serialized as it is, and the HTML parser reads a style element's text as
 * raw text, where only an end tag (`</` and the element's name) means
 * anything: `<!--` and other tags are text. So every `</` is written with
 * its `<` as the escape `\3c `, which reads as the same character; a raw
 * `<` elsewhere stays as it is, since an escape in its place could run on
 * into an escape after it (`<\75rl(` would become one name). The escape
 * stands before `/`, which no name or escape takes in. An escaped `\<`
 * becomes the escape for the same character.
 */
export function styleElementText(css: string): string {
  let out = '';
  let from = 0;
  for (let at = css.indexOf('</'); at >= 0; at = css.indexOf('</', at + 2)) {
    // An odd run of backslashes before `<` escapes it: that backslash goes too.
    let k = at;
    while (k > from && css.charCodeAt(k - 1) === 0x5c) k--;
    const escaped = (at - k) % 2 === 1;
    out += css.slice(from, escaped ? at - 1 : at) + '\\3c /';
    from = at + 2;
  }
  return out + css.slice(from);
}

/** A span of CSS text to write as `text` instead. */
interface CssEdit extends CssSpan {
  text: string;
}

/** A code point that continues a name or a number: a letter, digit, `-`, `_` or anything past ASCII. */
function continuesName(code: number): boolean {
  return (code >= 0x30 && code <= 0x39) || (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a)
    || code === 0x2d || code === 0x5f || code >= 0x80;
}

/**
 * Whether `a` followed by `b` would read as one token where the two were
 * apart before: a name, number, `#name`, `@name` or escape running on, a
 * name turning into a function.
 */
function joins(a: number, b: number): boolean {
  const runsOn = continuesName(a) || a === 0x23 || a === 0x40 || a === 0x5c || a === 0x2e || a === 0x2b || a === 0x3c || a === 0x21;
  return runsOn && (continuesName(b) || b === 0x28 || b === 0x5c);
}

/**
 * `css` with each edit's span replaced by its text; an edit inside the span
 * of an earlier one is part of what that one replaced. A replacement never
 * joins with what stands next to it into a token that wasn't there (`none`
 * and a name into one name): a space keeps them apart.
 */
function applyCssEdits(css: string, edits: CssEdit[]): string {
  edits.sort((a, b) => a.start - b.start || b.end - a.end);
  let out = '';
  let from = 0;
  for (const edit of edits) {
    if (edit.start < from) continue;
    let text = edit.text;
    if (joins(css.charCodeAt(edit.start - 1), text.charCodeAt(0))) text = ` ${text}`;
    if (joins(text.charCodeAt(text.length - 1), css.charCodeAt(edit.end))) text += ' ';
    out += css.slice(from, edit.start) + text;
    from = edit.end;
  }
  return out + css.slice(from);
}

/**
 * The CSS with the edits `edit` asks for, one per reference cssReferences
 * finds in it (null for none). The passes below find everything through
 * this: url(), @import and image function strings are read once, by one
 * reader, through their escapes (`\75 rl(` is `url(`), and the edits go
 * into the text as written, so what the browser reads afterwards is what
 * the reader read with the edits in place.
 */
function editCss(css: string, edit: (ref: CssReference) => CssEdit | null): string {
  const edits: CssEdit[] = [];
  for (const ref of cssReferences(css)) {
    const next = edit(ref);
    if (next) edits.push(next);
  }
  return edits.length > 0 ? applyCssEdits(css, edits) : css;
}

/**
 * True if any url(), src() or image function string in a CSS string
 * resolves to an external resource, escapes read as the browser reads them.
 */
export function styleHasExternalUrl(style: string): boolean {
  return cssReferences(style).some((ref) => ref.kind === 'opaque' || (ref.kind !== 'import' && isExternalResourceUrl(ref.value)));
}

/**
 * The edit that takes an @import out: where a statement starts, the whole
 * statement; elsewhere only its address, emptied, so no rule around it
 * gets an address from what is left.
 */
function dropImport(ref: CssReference): CssEdit {
  if (ref.atStart) return { start: ref.start, end: ref.end, text: ' ' };
  const address = ref.address ?? ref;
  return { start: address.start, end: address.end, text: ref.form === 'string' ? `${ref.quote}${ref.quote}` : 'url()' };
}

/** The edit that takes out an image function or src() whose address is put together when the style is applied. */
function dropOpaque(ref: CssReference): CssEdit {
  return { start: ref.start, end: ref.end, text: ref.replacement ?? 'none' };
}

/**
 * Replace every external url() in a CSS string with an empty `url()`, and
 * an image function (image-set() and the like) that names one with `none`.
 * Returns the input unchanged when nothing external is present.
 */
export function stripExternalCssUrls(style: string): string {
  return editCss(style, (ref) => {
    if (ref.kind === 'opaque') return dropOpaque(ref);
    if (ref.kind === 'import' || !isExternalResourceUrl(ref.value)) return null;
    if (ref.imageFunction) return { ...ref.imageFunction, text: 'none' };
    return { start: ref.start, end: ref.end, text: 'url()' };
  });
}

/**
 * Neutralise external references in a full stylesheet (a kept `<style>` block).
 * The iframe sanitiser keeps `<style>`, so its CSS can auto-load remote
 * resources (background `url()`, `@font-face`, `@import`) that the per-node
 * attribute walk in `blockExternalResourcesOnNode` never sees. The strict
 * iframe CSP already blocks those fetches at the network level; this strips the
 * references from the CSS text itself as defence-in-depth.
 *
 * The "css escape" tracker escapes the `url` keyword itself (`\75\72\6C(`
 * is `url(`), which the reader reads through. Returns the original when
 * nothing external is present, so callers can detect a change by identity.
 * (#457)
 */
export function stripExternalStyleSheetCss(css: string): string {
  if (!css) return css;
  return editCss(css, (ref) => {
    if (ref.kind === 'opaque') return dropOpaque(ref);
    if (!isExternalResourceUrl(ref.value)) return null;
    // A remote sheet named by a string goes; one named by a url() keeps an
    // empty url().
    if (ref.kind === 'import') return ref.form === 'string' ? dropImport(ref) : null;
    if (ref.kind === 'image') return { ...ref.imageFunction!, text: 'none' };
    return { start: ref.start, end: ref.end, text: 'url()' };
  });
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

/**
 * Each external url() and image function string in CSS pointed at the
 * proxy, unproxiable ones emptied; with `dropImports`, every @import taken
 * out as well.
 */
function proxyCssUrls(css: string, proxyBase: string, dropImports = false): string {
  return editCss(css, (ref) => {
    const span = { start: ref.start, end: ref.end };
    if (ref.kind === 'opaque') return dropOpaque(ref);
    if (ref.kind === 'import') return dropImports ? dropImport(ref) : null;
    if (!isExternalResourceUrl(ref.value) || ref.value.startsWith(proxyBase)) return null;
    const url = proxiedResourceUrl(ref.value, proxyBase);
    if (ref.kind === 'image') return { ...span, text: `${ref.quote}${url ?? ''}${ref.quote}` };
    return { ...span, text: url ? `url("${url}")` : 'url()' };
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
  if (styleAttr) {
    const next = proxyCssUrls(styleAttr, proxyBase);
    if (next !== styleAttr) node.setAttribute('style', next);
  }

  if (tag === 'STYLE') {
    const css = node.textContent || '';
    // A remote sheet is never fetched; its pictures would not be ours to check.
    const next = proxyCssUrls(css, proxyBase, true);
    if (next !== css) node.textContent = styleElementText(next);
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
  if (input.startsWith('#')) return false;
  // White space alone (`url(\20)`) is no empty address: it resolves to the
  // page itself, on the app's origin.
  const url = resolveLikeBrowser(input, `${origin}/`);
  // What doesn't parse can't be told apart: taken out.
  if (!url) return true;
  return isAppHostUrl(url, origin);
}

/** CSS with every url(), image function string and @import that would load from the app's origin taken out. */
function stripAppOriginCssUrls(css: string, origin: string): string {
  return editCss(css, (ref) => {
    const span = { start: ref.start, end: ref.end };
    // A sheet named by a string stays only when it is remote: the other
    // passes judge it there. One on the app's origin goes, in every mode.
    if (ref.kind === 'opaque') return dropOpaque(ref);
    if (ref.kind === 'import') return ref.form === 'string' && !isExternalResourceUrl(ref.value) ? dropImport(ref) : null;
    if (!isAppOriginResourceUrl(ref.value, origin)) return null;
    return { ...span, text: ref.kind === 'image' ? `${ref.quote}${ref.quote}` : 'url()' };
  });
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
  if (styleAttr) {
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
