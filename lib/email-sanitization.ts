import DOMPurify, { type Config } from 'dompurify';
import { applyNewTabToAnchor } from './email-links';
import { restrictCssPicturesOnNode, restrictDataUriResourcesOnNode } from './email-data-uri-guard';
import { blockAppOriginResourcesOnNode, blockExternalResourcesOnNode, collapseBlockedImageContainers, proxyExternalResourcesOnNode } from './email-external-resources';
import { restrictPolicyCssOnNode } from './email-policy-css';
import { DEVICE_ACCOUNT_ATTR } from './device-frame';
import { dropStyleDeclarations, type DeclarationScan } from './style-declarations';
import { BODY_PART_ATTR, BODY_QUOTE_ATTR, dropForeignMarks } from './own-body-parts';
import { boundNesting } from './html-nesting';
import { browserUrlInput } from './browser-url';
import { HELD_BDI_TAG, holdAutoDirections, resolveAutoDirections } from './text-direction';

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
    'onkeydown', 'onkeyup', 'onmousedown', 'onmouseup',
    // The app's own drag sources are what may drag a picture out under "No
    // downloads" (blockMediaSaving): received content must not make one.
    'draggable',
  ],
};

/**
 * Whether a style attribute could hold script at all: anything that hides
 * words (an escape, a comment) or the words themselves once the tab and
 * line breaks a URL parser drops are gone. Most styles have none of it, and
 * then the attribute isn't read further.
 */
function mayRunScript(style: string): boolean {
  if (style.includes('\\') || style.includes('/*')) return true;
  const lower = style.toLowerCase();
  if (lower.includes('expression')) return true;
  return (/[\t\n\r]/.test(lower) ? lower.replace(/[\t\n\r]/g, '') : lower).includes('script');
}

/** A URL naming script, read as a URL parser reads it: tab and line breaks out, leading controls and spaces trimmed. */
function isScriptUrl(url: string): boolean {
  // eslint-disable-next-line no-control-regex
  return /^(?:javascript|vbscript):/i.test(url.replace(/[\t\n\r]/g, '').replace(/^[\u0000- ]+/, ''));
}

/**
 * Style that runs script in browsers long gone (IE's expression(), also
 * split by a comment as IE read it) or names a script URL. No browser the
 * app supports acts on either, and no mail needs them: dropped so the output
 * holds what the sanitizer promises. Decided on the declaration as the
 * browser tokenizes it, so the same words inside a quoted string stay.
 */
function runsScript(declaration: DeclarationScan): boolean {
  return /expression\s*\(/i.test(declaration.plain) || declaration.urls.some(isScriptUrl);
}

function restrictScriptInStyle(node: Element): void {
  const style = node.getAttribute('style');
  if (!style || !mayRunScript(style)) return;
  dropStyleDeclarations(node, runsScript);
}

/**
 * Sanitize with `afterAttributes` run on every element once DOMPurify has
 * cleaned its attributes, between the two style checks every sanitizer
 * shares: script first, and last the pictures its CSS holds.
 * DOMPurify's hooks are global, so they are removed again before anything
 * else can sanitize. DOMPurify parses first, so CSS nested too deep for the
 * browser is taken out before (lib/html-nesting.ts).
 */
function sanitizeWithHook(html: string, config: Config, afterAttributes?: (node: Element) => void): string {
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    restrictScriptInStyle(node);
    afterAttributes?.(node);
    restrictCssPicturesOnNode(node);
  });
  try {
    return DOMPurify.sanitize(boundNesting(html), config);
  } finally {
    DOMPurify.removeAllHooks();
  }
}

/**
 * Sanitize with `restrictDataUriResourcesOnNode` applied - the config alone
 * cannot express it, because DOMPurify's data:-URI carve-out for media tags
 * short-circuits ALLOWED_URI_REGEXP and is not removable via config.
 */
function sanitizeWithDataUriGuard(html: string, config: Config): string {
  return sanitizeWithHook(html, config, restrictDataUriResourcesOnNode);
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
  // data-signature-block brackets) must survive; data-* is inert, except
  // the app's own account marker, which decides whose "No downloads" a
  // picture follows (DevicePolicyHost): a draft can't carry one.
  ALLOW_DATA_ATTR: true,
  FORBID_ATTR: [...EMAIL_SANITIZE_CONFIG.FORBID_ATTR, DEVICE_ACCOUNT_ATTR],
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
  return sanitizeWithHook(html, COMPOSER_ISLAND_SANITIZE_CONFIG, (node) => {
    // The app's own notes on what it shows (a parked picture's address among
    // them) are never part of a stored text: one that names them wrote them.
    for (const { name } of Array.from(node.attributes)) {
      if (name.startsWith('data-bulwark-')) node.removeAttribute(name);
    }
    restrictDataUriResourcesOnNode(node);
  });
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
  const config = {
    ...EMAIL_IFRAME_SANITIZE_CONFIG,
    // The app's marks on a body joined from several parts; a mail's own go below.
    ADD_ATTR: [...EMAIL_IFRAME_SANITIZE_CONFIG.ADD_ATTR, BODY_PART_ATTR, BODY_QUOTE_ATTR],
    // A mail's <bdi> while it is held (lib/text-direction.ts).
    ADD_TAGS: [HELD_BDI_TAG],
    // <link rel=stylesheet> would pull a remote sheet the node walk can't see.
    ...(blockExternal ? { FORBID_TAGS: [...EMAIL_IFRAME_SANITIZE_CONFIG.FORBID_TAGS, 'link'] } : {}),
  };

  let blockedExternalContent = false;
  const appOrigin = typeof window === 'undefined' ? null : window.location.origin;
  let clean = sanitizeWithHook(holdAutoDirections(html), config, (node) => {
    dropForeignMarks(node);
    // The frame's policy CSS stays out of the mail's reach. First of these: it may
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

  // Collapse empty containers left behind by blocked images.
  if (blockedExternalContent) {
    clean = collapseBlockedImageContainers(clean);
  }

  return { html: resolveAutoDirections(clean), blockedExternalContent };
}

/**
 * Sanitize HTML signature with stricter rules
 * Allows basic formatting plus <img> for company logos, plus table-based
 * layouts (the de-facto standard for email signatures).
 */
const SIGNATURE_SANITIZE_CONFIG = {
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
  return sanitizeWithHook(html, SIGNATURE_SANITIZE_CONFIG, restrictSignatureImages);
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
  return sanitizeWithHook(html, SIGNATURE_DISPLAY_CONFIG, (node) => {
    restrictSignatureImages(node);
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
}

/**
 * The previews of texts kept for later (templates, signatures, the
 * out-of-office reply) load nothing but attached (cid:) and inline (data:)
 * pictures, whoever wrote the text. They render in the app's own page, where
 * every picture is a request from the app; the page can't tell a text the
 * user wrote from one a plugin stored. Only the preview changes: the
 * composer and the message that goes out keep the text as it is stored.
 */
function restrictPreviewResources(node: Element): void {
  blockAppOriginResourcesOnNode(node, typeof window === 'undefined' ? null : window.location.origin);
  blockExternalResourcesOnNode(node);
}

/** A stored template's or out-of-office reply's HTML, for its preview in the app page. */
export function sanitizeEmailHtmlForPreview(html: string): string {
  return sanitizeWithHook(html, EMAIL_SANITIZE_CONFIG, (node) => {
    restrictPreviewResources(node);
    restrictDataUriResourcesOnNode(node);
  });
}

/** A stored signature, for its preview in the settings: as sanitizeSignatureHtmlForDisplay, loading nothing remote. */
export function sanitizeSignatureHtmlForPreview(html: string): string {
  if (!html?.trim()) return '';
  return sanitizeWithHook(html, SIGNATURE_DISPLAY_CONFIG, (node) => {
    restrictSignatureImages(node);
    restrictPreviewResources(node);
    if (node.tagName === 'A') {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  });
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

/** What plugin-authored HTML may load: parts attached to the message, or raster images inside it. */
const PLUGIN_RESOURCE = /^(?:cid:|data:image\/(?:png|jpe?g|gif|webp);base64,)/i;

/** Functions whose value the browser only knows when it applies the style. */
const UNKNOWN_UNTIL_APPLIED = new Set(['var', 'env', 'attr']);

/**
 * Whether a style declaration could make the browser load anything but a
 * PLUGIN_RESOURCE, decided on the declaration as the browser reads it (see
 * scanDeclarations). Every address it names counts: url() and src()
 * contents, strings in image-set() and the other image functions. So does
 * anything that can't be decided from the text: a declaration the browser
 * would read differently (an unterminated string, comment or url()), an
 * at-rule, a custom property, which can carry an address into another
 * declaration, and var(), env() or attr(), whose value comes from elsewhere.
 * For plugin HTML the safe side is to lose a style.
 */
function styleLoadsFromElsewhere(declaration: DeclarationScan): boolean {
  if (declaration.incomplete || declaration.atRule || declaration.property.startsWith('--')) return true;
  // A function named `--x()` is one the page defines (`@function`): it
  // returns what its author wrote, like var().
  if (declaration.functions.some((name) => UNKNOWN_UNTIL_APPLIED.has(name) || name.startsWith('--'))) return true;
  // `url/**/(https://...)`: the browser reads a word and a bracket and loads
  // nothing, but older engines read one url(). The scan writes the url()s it
  // read as `url()` and strings as `""`, so an address after `url(` here is
  // one written around a comment.
  if (/(?:url|src)\s*\(\s*[^\s)"]/i.test(declaration.plain)) return true;
  const refs = [...declaration.urls, ...declaration.imageStrings];
  // No attached or inline picture needs a comment opener in its address; one
  // there means the text was written to be read two ways.
  if (refs.some((ref) => ref.includes('/*'))) return true;
  // Read as the URL parser reads it: only C0 controls and spaces come off the
  // ends. A no-break space stays, and makes `cid:` a relative path.
  return refs.some((ref) => !PLUGIN_RESOURCE.test(browserUrlInput(ref)));
}

/**
 * Keep plugin-authored HTML from loading anything that isn't embedded. A
 * plugin's network reach is its manifest's `httpOrigins`, enforced by the
 * sandbox CSP; an image or a style the host page then loads for it is a
 * request to any origin, carrying whatever the plugin put in the URL. So
 * images go unless embedded, and so do the style declarations that load
 * something else; colours and layout stay. A user's own signature may keep
 * remote images (restrictSignatureImages); a plugin's text may not.
 */
function restrictPluginResources(node: Element): void {
  if (node.tagName === 'IMG') {
    const src = node.getAttribute('src');
    if (!src || !PLUGIN_RESOURCE.test(src)) {
      node.remove();
      return;
    }
  }
  dropStyleDeclarations(node, styleLoadsFromElsewhere);
}

export function sanitizePluginBodyHtml(html: string): string {
  if (!html?.trim()) return '';
  return sanitizeWithHook(html, PLUGIN_BODY_SANITIZE_CONFIG, restrictPluginResources);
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
    restrictScriptInStyle(node);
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
  return sanitizeWithHook(html, PLAIN_TEXT_RENDERED_CONFIG);
}
