/**
 * Which links in a message body may open, and how: web links in a new tab,
 * nothing that resolves inside the webmail's own origin. DOMPurify-free, so
 * the link gate can use it without loading the sanitizer.
 */

/**
 * True for external web links (http/https or protocol-relative `//host`) that
 * should open in a new tab — unlike `mailto:`/`tel:`/`#fragments`, which navigate
 * in place or hand off to the OS handler. Strips C0 controls first so obfuscated
 * schemes (`"h\ttps://x"`) don't slip through.
 */
export function isHttpLinkHref(href: string | null | undefined): boolean {
  if (!href) return false;
  // eslint-disable-next-line no-control-regex
  const normalized = href.replace(/[\u0000-\u0020]+/g, '');
  return /^(?:https?:\/\/|\/\/)/i.test(normalized);
}

/**
 * Whether a clicked message-body link may be handed to window.open(). Web links
 * and links to external protocol handlers (tel:, sms:, ...) are fine. Anything
 * that resolves inside our own origin is not: blob: URLs (a cid: part re-typed
 * by the sender, GHSA-xvjh-v9c6-qcvc), data:, and bare relative paths, which
 * would open a webmail route of the sender's choosing in a new tab.
 */
export function isOpenableLinkHref(href: string | null | undefined): boolean {
  if (!href) return false;
  if (isHttpLinkHref(href)) return true;
  // eslint-disable-next-line no-control-regex
  const normalized = href.replace(/[\u0000-\u0020]+/g, '');
  return /^(?:ftps?|tel|sms|callto|xmpp):/i.test(normalized);
}

/**
 * Give one `<a>` the new-tab treatment uniformly across the iframe render paths
 * (the DOMPurify hook and the post-render DOM walk in email-viewer): http(s)
 * links get target=_blank + rel; other schemes have them stripped so they don't
 * spawn a blank tab. (The plaintext path relies on ADD_URI_SAFE_ATTR instead.)
 */
export function applyNewTabToAnchor(node: Element): void {
  // <area> in an image map is a link too; left alone it kept whatever
  // target/rel the sender wrote (rel=opener: reverse tabnabbing).
  if (node.tagName !== 'A' && node.tagName !== 'AREA') return;
  if (isHttpLinkHref(node.getAttribute('href'))) {
    node.setAttribute('target', '_blank');
    node.setAttribute('rel', 'noopener noreferrer');
  } else {
    node.removeAttribute('target');
    node.removeAttribute('rel');
  }
}
