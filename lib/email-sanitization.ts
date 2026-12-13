import DOMPurify from 'dompurify';
import { applyNewTabToAnchor } from './email-links';
import { blockAppOriginResourcesOnNode, blockExternalResourcesOnNode, collapseBlockedImageContainers, decodeCssEscapes, proxyExternalResourcesOnNode, styleElementText } from './email-external-resources';

/**
 * Unified DOMPurify configuration for email content
 * Blocks all script execution vectors while preserving formatting
 * NOTE: <style> tags are forbidden to prevent global CSS injection
 * Inline style attributes are still allowed for element-specific styling
 */
export const EMAIL_SANITIZE_CONFIG = {
  ADD_TAGS: [],
  // data-quoted-html is Bulwark's own reply-quote marker (see
  // components/email/quoted-html.ts). Explicitly whitelisted despite
  // ALLOW_DATA_ATTR:false so the viewer can detect and collapse the quoted
  // original (lib/quote-collapse.ts); it's inert otherwise.
  ADD_ATTR: ['target', 'rel', 'style', 'class', 'width', 'height', 'align', 'valign', 'bgcolor', 'color', 'data-quoted-html'],
  ALLOW_DATA_ATTR: false,
  FORCE_BODY: true,
  // Allow blob: URIs so authenticated inline images (CID) are not stripped.
  // data: is restricted to a fixed set of raster image types. SVG (image/svg+xml)
  // is excluded because DOMPurify cannot inspect bytes inside a data: URI, so an
  // SVG payload can carry <script>/<foreignObject> that the surrounding sanitizer
  // never sees. The `(?=[;,])` anchor prevents prefix matches like image/png-evil.
  // eslint-disable-next-line no-useless-escape
  ALLOWED_URI_REGEXP: /^(?:(?:(?:f|ht)tps?|mailto|tel|callto|sms|cid|xmpp|blob):|data:image\/(?:png|jpe?g|gif|webp|bmp|avif|x-icon|vnd\.microsoft\.icon)(?=[;,])|[^a-z]|[a-z+.\-]+(?:[^a-z+.\-:]|$))/i,
  FORBID_TAGS: [
    'script', 'iframe', 'object', 'embed', 'form',
    'input', 'button', 'meta', 'link', 'base',
    'svg', 'math', 'style'
  ],
  FORBID_ATTR: [
    'onerror', 'onload', 'onclick', 'onmouseover',
    'onfocus', 'onblur', 'onchange', 'onsubmit',
    'onkeydown', 'onkeyup', 'onmousedown', 'onmouseup'
  ],
};

/**
 * Sanitize with `restrictDataUriResourcesOnNode` applied - the config alone
 * cannot express it, because DOMPurify's data:-URI carve-out for media tags
 * short-circuits ALLOWED_URI_REGEXP and is not removable via config.
 */
function sanitizeWithDataUriGuard(html: string, config: typeof EMAIL_SANITIZE_CONFIG): string {
  DOMPurify.addHook('afterSanitizeAttributes', restrictDataUriResourcesOnNode);
  try {
    return DOMPurify.sanitize(html, config);
  } finally {
    DOMPurify.removeAllHooks();
  }
}

/**
 * Sanitize email HTML content
 * @param html - Raw HTML content from email
 * @returns Sanitized HTML safe for rendering
 */
export function sanitizeEmailHtml(html: string): string {
  return sanitizeWithDataUriGuard(html, EMAIL_SANITIZE_CONFIG);
}

const COMPOSER_ISLAND_SANITIZE_CONFIG = {
  ...EMAIL_SANITIZE_CONFIG,
  // The composer's own markers (data-cid on inline images, the signature's
  // data-signature-block brackets) must survive; data-* is inert.
  ALLOW_DATA_ATTR: true,
};

/**
 * Sanitize the verbatim HTML a composer island (quoted original, signature)
 * picks up when the editor parses its wrapper. The islands render into the
 * app document, not the sandboxed viewer frame, and their wrapper reaches
 * the editor from places that never ran a sanitizer: a re-opened draft
 * written by another client or another member of a shared mailbox, a paste.
 */
export function sanitizeComposerIslandHtml(html: string): string {
  if (!html) return '';
  return sanitizeWithDataUriGuard(html, COMPOSER_ISLAND_SANITIZE_CONFIG);
}

/**
 * Sanitize config for emails rendered inside a sandboxed iframe.
 * Allows <style> tags because CSS is scoped to the iframe document and
 * cannot leak into the host app. Scripts are still blocked by the sandbox
 * attribute (no allow-scripts). Use ONLY for iframe-rendered content –
 * never for content rendered into the main DOM.
 */
export const EMAIL_IFRAME_SANITIZE_CONFIG = {
  ...EMAIL_SANITIZE_CONFIG,
  FORBID_TAGS: EMAIL_SANITIZE_CONFIG.FORBID_TAGS.filter((t) => t !== 'style'),
};

/**
 * Sanitize email HTML for rendering inside a sandboxed iframe.
 * Preserves <style> tags so the email's own CSS is applied.
 */
export function sanitizeEmailHtmlForIframe(html: string): string {
  return sanitizeWithDataUriGuard(html, EMAIL_IFRAME_SANITIZE_CONFIG);
}

/**
 * CSP for the srcdoc document a message body renders in. `default-src
 * 'none'` forbids script even if the sanitizer ever lets one through.
 *
 * With external content blocked, img/media/font are limited to data:/blob:
 * only - the network-level backstop for every tracking vector, including
 * the ones the DOM walk can't see (CSS escapes, `<style>` url(),
 * `@font-face`). cid: parts are rewritten to blob: URLs beforehand, so they
 * survive the strict variant.
 */
export function emailIframeCsp(
  externalBlocked: boolean,
  appFontSources: readonly string[] = [],
  proxyBase: string | null = null,
): string {
  // The folders of the app's own bundled fonts (Settings > Accessibility, mail
  // in the app's font). A path, never the whole origin: a mail must not be able
  // to make requests to the app's other URLs.
  const isFolderSource = (src: string) => /^https?:\/\/[^\s;,'"]+\/$/.test(src);
  const appFonts = appFontSources.filter(isFolderSource);
  const fontSrc = ['data:', ...appFonts].join(' ');
  if (externalBlocked) {
    return `default-src 'none'; img-src data: blob:; style-src 'unsafe-inline'; font-src ${fontSrc}; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'`;
  }
  // Remote content through this server (#1021): pictures only from the
  // proxy's folder, fonts and media stay closed, so anything the rewrite
  // missed still can't reach the sender.
  if (proxyBase && isFolderSource(proxyBase)) {
    return `default-src 'none'; img-src data: blob: ${proxyBase}; style-src 'unsafe-inline'; font-src ${fontSrc}; media-src data: blob:; base-uri 'none'; form-action 'none'; frame-src 'none'`;
  }
  return `default-src 'none'; img-src data: blob: http: https:; style-src 'unsafe-inline'; font-src ${fontSrc} http: https:; media-src data: blob: http: https:; base-uri 'none'; form-action 'none'; frame-src 'none'`;
}

/** Outcome of {@link sanitizeEmailBodyForIframe}. */
export interface IframeBodySanitizeResult {
  /** Sanitized HTML, ready for the iframe srcDoc. */
  html: string;
  /**
   * True if at least one external resource was actually neutralised, i.e. the
   * "external content blocked" banner has something to offer. Distinct from the
   * caller's `blockExternal` input, which decides how strict the iframe CSP is.
   */
  blockedExternalContent: boolean;
}

/**
 * The single entry point for turning an email body into iframe-ready HTML.
 *
 * Every body the viewer renders goes through here - the message's own HTML, a
 * TNEF/winmail.dat extraction, an unwrapped message/rfc822, and crucially the
 * HTML a plugin hands back from `onRenderEmailBody` (decrypted PGP or S/MIME).
 * Plugin-provided bodies used to take a sanitize-only path, so a decrypted
 * newsletter fetched its tracking pixels regardless of the user's
 * external-content preference (#797). Enforcement lives here so no render path
 * can opt out of it by accident.
 *
 * @param html Body HTML (cid: references already rewritten to blob URLs).
 * @param blockExternal Whether the user's policy blocks external resources for
 *   this message ('block', or 'ask' before the user allowed, and sender not
 *   trusted).
 * @param proxyBase With remote content allowed, load remote pictures through
 *   this server instead (lib/remote-content-proxy.ts, #1021). Pass the same
 *   value to {@link emailIframeCsp}.
 */
export function sanitizeEmailBodyForIframe(
  html: string,
  blockExternal: boolean,
  proxyBase: string | null = null,
): IframeBodySanitizeResult {
  const config = blockExternal
    ? {
        ...EMAIL_IFRAME_SANITIZE_CONFIG,
        // <link rel=stylesheet> would pull a remote sheet the node walk can't see.
        FORBID_TAGS: [...EMAIL_IFRAME_SANITIZE_CONFIG.FORBID_TAGS, 'link'],
      }
    : EMAIL_IFRAME_SANITIZE_CONFIG;

  let blockedExternalContent = false;
  const appOrigin = typeof window === 'undefined' ? null : window.location.origin;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    // The frame's policy CSS stays out of the mail's reach. First: it may
    // rewrite a style (comments out), and the passes below judge the result.
    restrictPolicyCssOnNode(node);
    // Nothing loads from the webmail's own origin, in any mode; first, so
    // the proxy's own addresses written below stay.
    blockAppOriginResourcesOnNode(node, appOrigin);
    if (blockExternal) {
      // Blocks every external-resource vector (img src incl. whitespace/newline
      // tricks, srcset, <source>, <video poster>, media src, background attr,
      // inline style url() incl. CSS escapes, <style> block CSS). The strict
      // iframe CSP the caller derives from `blockExternal` is the network backstop.
      if (blockExternalResourcesOnNode(node)) {
        blockedExternalContent = true;
      }
    } else if (proxyBase) {
      proxyExternalResourcesOnNode(node, proxyBase);
    }
    // http(s) links open in a new tab; other schemes keep their default.
    applyNewTabToAnchor(node);
    // Re-apply the data:-URI allowlist DOMPurify skips on media tags.
    restrictDataUriResourcesOnNode(node);
  });

  let clean: string;
  try {
    clean = DOMPurify.sanitize(html, config);
  } finally {
    DOMPurify.removeAllHooks();
  }

  // Collapse empty containers left behind by blocked images.
  if (blockedExternalContent) {
    clean = collapseBlockedImageContainers(clean);
  }

  return { html: clean, blockedExternalContent };
}

/**
 * Sanitize HTML signature with stricter rules
 * Allows basic formatting plus <img> for company logos, plus table-based
 * layouts (the de-facto standard for email signatures).
 */
export const SIGNATURE_SANITIZE_CONFIG = {
  ALLOWED_TAGS: [
    'p', 'br', 'b', 'strong', 'i', 'em', 'u', 'a', 'span', 'div', 'img',
    'table', 'thead', 'tbody', 'tfoot', 'tr', 'td', 'th',
  ],
  ALLOWED_ATTR: [
    'href', 'style', 'class', 'src', 'alt', 'width', 'height', 'title',
    'cellpadding', 'cellspacing', 'border', 'valign', 'align', 'bgcolor',
    'colspan', 'rowspan',
  ],
  ALLOW_DATA_ATTR: false,
  FORBID_TAGS: ['script', 'iframe', 'object', 'embed', 'video', 'audio'],
  FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover'],
};

/** Drop images whose src isn't https: or a base64 raster data: URI. */
function restrictSignatureImages(node: Element): void {
  if (node.tagName !== 'IMG') return;
  const src = node.getAttribute('src');
  if (!src || !/^(?:https:\/\/|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(src)) {
    node.remove();
  }
}

/**
 * Sanitize an HTML signature for storage and for the outgoing message.
 * img src is restricted to https: or base64-embedded raster data: URIs
 * (png/jpeg/gif/webp). SVG is excluded because DOMPurify cannot inspect
 * bytes inside a data: URI. Images with a disallowed src are removed
 * entirely so they don't render as broken-image icons.
 *
 * Deliberately does NOT force target="_blank": what we store, and what the
 * recipient receives, should stay as the user wrote it. Use
 * `sanitizeSignatureHtmlForDisplay` for anything rendered in our own DOM.
 * @param html - User-provided HTML signature
 * @returns Sanitized signature (no scripts, no external resources)
 */
export function sanitizeSignatureHtml(html: string): string {
  if (!html?.trim()) return '';
  DOMPurify.addHook('afterSanitizeAttributes', restrictSignatureImages);
  try {
    return DOMPurify.sanitize(html, SIGNATURE_SANITIZE_CONFIG);
  } finally {
    DOMPurify.removeAllHooks();
  }
}

const SIGNATURE_DISPLAY_CONFIG = {
  ...SIGNATURE_SANITIZE_CONFIG,
  ALLOWED_ATTR: [...SIGNATURE_SANITIZE_CONFIG.ALLOWED_ATTR, 'target', 'rel'],
};

/**
 * Sanitize an HTML signature for rendering inside our own DOM — the identity
 * form's live preview and the composer's signature block. Both inject into the
 * main document rather than the sandboxed iframe used for message bodies, so a
 * link without target="_blank" navigates the whole app away, taking any unsent
 * draft or unsaved signature with it. Force every anchor to open a new tab.
 */
export function sanitizeSignatureHtmlForDisplay(html: string): string {
  if (!html?.trim()) return '';
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    restrictSignatureImages(node);
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
  try {
    return DOMPurify.sanitize(html, SIGNATURE_DISPLAY_CONFIG);
  } finally {
    DOMPurify.removeAllHooks();
  }
}

/**
 * Sanitizer for HTML a plugin asks the composer to insert into the message
 * being written - today the link block an `onBeforeBlobUpload` handler returns
 * when it offloads an attachment (see `ExternalAttachmentResult`).
 *
 * An untrusted plugin runs in a null-origin iframe, but whatever it returns
 * here lands in the host document and in the message the user then sends, so
 * it gets the allowlist of a user-authored signature: formatting, links,
 * images and tables, no script, no event handlers, no external URI schemes.
 * Plus the structure the composer itself can write (lists, quotes, headings,
 * code), so a plugin's list of links or rewritten paragraph keeps its shape.
 */
const PLUGIN_BODY_SANITIZE_CONFIG = {
  ...SIGNATURE_SANITIZE_CONFIG,
  ALLOWED_TAGS: [...SIGNATURE_SANITIZE_CONFIG.ALLOWED_TAGS, 'ul', 'ol', 'li', 'blockquote', 'h1', 'h2', 'h3', 'pre', 'code', 's', 'hr'],
};

/**
 * Drop images in plugin-authored HTML unless they are embedded. A plugin's
 * network reach is its manifest's `httpOrigins`, enforced by the sandbox
 * CSP; an `https:` image the host page then loads for it is a request to
 * any origin, carrying whatever the plugin put in the URL. A user's own
 * signature may keep remote images (restrictSignatureImages); a plugin's
 * text may not.
 */
function restrictPluginImages(node: Element): void {
  if (node.tagName !== 'IMG') return;
  const src = node.getAttribute('src');
  if (!src || !/^(?:cid:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i.test(src)) {
    node.remove();
  }
}

export function sanitizePluginBodyHtml(html: string): string {
  if (!html?.trim()) return '';
  DOMPurify.addHook('afterSanitizeAttributes', restrictPluginImages);
  try {
    return DOMPurify.sanitize(html, PLUGIN_BODY_SANITIZE_CONFIG);
  } finally {
    DOMPurify.removeAllHooks();
  }
}

/**
 * Sanitizer for translation strings that contain inline markup (e.g. a
 * documentation link). The translation catalog is trusted today, but using
 * dangerouslySetInnerHTML on a translation makes that trust permanent and
 * implicit; this allowlist limits the blast radius if a translation ever
 * becomes attacker-influenced (community PR, crowdsourced service).
 */
const I18N_SANITIZE_CONFIG = {
  ALLOWED_TAGS: ['a', 'b', 'strong', 'i', 'em', 'u', 'span', 'br', 'code'],
  ALLOWED_ATTR: ['href', 'target', 'rel', 'class'],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|\/|#)/i,
};

export function sanitizeI18nHtml(html: string): string {
  // A custom ALLOWED_URI_REGEXP makes DOMPurify strip target/rel from trusted
  // translated links (e.g. settings.security.not_available's docs link); keep
  // them, and force rel on _blank to prevent tab-nabbing when the catalog omits it.
  DOMPurify.addHook('uponSanitizeAttribute', (_node, data) => {
    if (data.attrName === 'target' || data.attrName === 'rel') {
      data.forceKeepAttr = true;
    }
  });
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A' && node.getAttribute('target') === '_blank') {
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
  try {
    return DOMPurify.sanitize(html, I18N_SANITIZE_CONFIG);
  } finally {
    DOMPurify.removeAllHooks();
  }
}

/**
 * Sanitizer for the non-iframe branch of email rendering (plain-text bodies,
 * S/MIME plain-text, TNEF text, no-body fallbacks). The producer
 * (`plainTextToSafeHtml`) already escapes text and emits only safe <a> tags,
 * so this is defense-in-depth: it ensures the render site is safe even if a
 * future code path passes raw HTML in by mistake.
 */
const PLAIN_TEXT_RENDERED_CONFIG = {
  // details/summary/title carry the script-less quote-collapse toggle emitted
  // by collapsePlainTextQuotes (lib/quote-collapse.ts).
  ALLOWED_TAGS: ['a', 'br', 'p', 'div', 'span', 'details', 'summary'],
  ALLOWED_ATTR: ['href', 'target', 'rel', 'class', 'style', 'title'],
  // DOMPurify URI-tests every attribute value not on its URI-safe list, so the
  // strict ALLOWED_URI_REGEXP below would strip target="_blank" (and rel) —
  // "_blank" is not a URI. This branch renders into the main document rather
  // than the sandboxed iframe, so losing target turns every link into a
  // whole-app navigation. Exempt the two from the URI check.
  ADD_URI_SAFE_ATTR: ['target', 'rel'],
  ALLOW_DATA_ATTR: false,
  ALLOWED_URI_REGEXP: /^(?:https?:|mailto:|tel:|cid:|#)/i,
};

export function sanitizePlainTextRenderedHtml(html: string): string {
  // target/rel survive the URI check via ADD_URI_SAFE_ATTR (#594); the plaintext
  // linkifier only emits http(s), so no per-scheme handling is needed here.
  return DOMPurify.sanitize(html, PLAIN_TEXT_RENDERED_CONFIG);
}

/**
 * Media elements where DOMPurify waves any `data:` URI through. Its attribute
 * check short-circuits on `DATA_URI_TAGS` *before* ALLOWED_URI_REGEXP is
 * consulted, and the set can only be extended via config (ADD_DATA_URI_TAGS),
 * never trimmed - so the regexp's careful SVG exclusion is unreachable for
 * these tags and has to be re-applied by hand. `<image>` is absent on purpose:
 * the HTML parser rewrites it to `<img>`.
 */
const DATA_URI_BYPASS_TAGS = new Set(['IMG', 'VIDEO', 'AUDIO', 'SOURCE', 'TRACK']);

/** Raster image types that stay allowed as a data: URI (mirrors ALLOWED_URI_REGEXP). */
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

/** Properties the frame's "No downloads" rules set (NO_SAVE_MEDIA_CSS). */
const POLICY_PROPERTIES = /(^|;)\s*(?:-webkit-user-drag|user-drag|-webkit-touch-callout)\s*:[^;]*/gi;

/**
 * Keep a mail's CSS from lifting the frame's device-policy rules
 * (buildEmailFrameDocument's policy layer). A mail's @layer rules are taken
 * out of its <style>, so none of its rules joins or precedes that layer, and
 * the properties those rules set are taken out of its inline styles, which
 * beat any layer.
 */
export function restrictPolicyCssOnNode(node: Element): void {
  if (node.tagName === 'STYLE') {
    const css = node.textContent || '';
    const decoded = css.includes('\\') ? decodeCssEscapes(css) : css;
    if (/@layer\b/i.test(decoded)) {
      // An unknown at-rule: the browser drops it with its block.
      node.textContent = styleElementText(decoded.replace(/@layer\b/gi, '@bulwark-removed-layer'));
    }
  }
  const style = node.getAttribute('style');
  if (style) {
    const decoded = style.includes('\\') ? decodeCssEscapes(style) : style;
    // Comments out too (an unclosed one runs to the end): `/**/-webkit-user-drag`
    // is the property as the browser reads it.
    const plain = decoded.replace(/\/\*[\s\S]*?(?:\*\/|$)/g, '');
    const next = plain.replace(POLICY_PROPERTIES, '$1').replace(/^\s*;/, '');
    if (next !== plain) node.setAttribute('style', next);
  }
}
