import { resolveLikeBrowser } from './browser-url';
import { isHttpLinkHref } from './email-links';

/**
 * Links in a message frame (the reader and the conversation view) only go
 * live once the app has wired its link gate to the frame's document.
 *
 * The frames run without allow-scripts. The gate is a click listener the
 * app adds to the frame's document from outside, and WebKit (Safari, every
 * browser on iOS) never calls listeners on a document that may not run
 * scripts, not even the parent's. A link there would open its raw address
 * past onBeforeExternalLink, the cid: part gate and the href check.
 *
 * So the frame's HTML carries every link's address in HELD_HREF_ATTR and no
 * href (holdFrameLinks): until the app wires the frame, nothing opens. Then
 * releaseFrameLinks probes whether the frame's listeners run and asks
 * `route` what each link may carry. A link only gets back an href the
 * browser may open by itself, whatever way the user activates it: a click,
 * a middle click, "Open link in new tab", a drag to the tab bar. A link at
 * one of the message's own parts (a blob: URL), a relative path or data:
 * keeps no href; where the listeners run, its address stays in
 * HELD_HREF_ATTR for the click listener, the only way it opens.
 *
 * The sanitizer drops every data-* attribute a sender writes, so a mail
 * can't plant HELD_HREF_ATTR itself.
 */

/** Where a held link keeps its address until the frame is wired. */
export const HELD_HREF_ATTR = 'data-bulwark-href';

/**
 * Held links look like links until they are released: a link without an
 * href loses the browser's own link colour and underline. Zero
 * specificity, so any colour the mail sets for its links still wins.
 */
export const HELD_LINK_CSS = `:where(a[${HELD_HREF_ATTR}], area[${HELD_HREF_ATTR}]){color:LinkText;text-decoration:underline;cursor:pointer}`;

const LINKS = 'a[href], area[href]';
/** Held links: still waiting for the gate, or kept without an href by it. */
export const HELD_LINKS = `a[${HELD_HREF_ATTR}], area[${HELD_HREF_ATTR}]`;

/**
 * The frame's body HTML with every link's href moved into HELD_HREF_ATTR.
 * Only for the frame: print and plugins keep the sanitized HTML as it is.
 */
export function holdFrameLinks(html: string): string {
  // The frames render in the browser only; without a DOM nothing is shown.
  if (typeof document === 'undefined') return '';
  if (!/<(?:a|area)\b/i.test(html)) return html;
  const template = document.createElement('template');
  template.innerHTML = html;
  template.content.querySelectorAll(LINKS).forEach((link) => {
    link.setAttribute(HELD_HREF_ATTR, link.getAttribute('href') ?? '');
    link.removeAttribute('href');
  });
  return template.innerHTML;
}

/**
 * Whether listeners the app adds to `doc` run. False in WebKit for a frame
 * sandboxed without allow-scripts, where a click listener would never see
 * the click either.
 */
export function frameListenersRun(doc: Document): boolean {
  const type = 'bulwark-listener-probe';
  let ran = false;
  const probe = () => { ran = true; };
  doc.addEventListener(type, probe, true);
  try {
    const EventCtor = doc.defaultView?.Event ?? Event;
    doc.dispatchEvent(new EventCtor(type));
  } catch {
    // Can't tell: treat it as not running, the safe side.
  } finally {
    doc.removeEventListener(type, probe, true);
  }
  return ran;
}

/**
 * The href a held link may carry, or null for none. `listenersRun` says
 * whether the frame's click listener sees the link's clicks.
 */
export type FrameLinkRoute = (link: HTMLAnchorElement | HTMLAreaElement, href: string, listenersRun: boolean) => string | null;

// WebKit drops the held attribute. Keep the original outside the mail for
// the reader's status line and for a later change to the link checks.
const routedAddresses = new WeakMap<Element, string>();

/** A link's address before the gate routed it. */
export function frameLinkAddress(link: Element): string {
  return link.getAttribute(HELD_HREF_ATTR) ?? routedAddresses.get(link) ?? link.getAttribute('href') ?? '';
}

/** The browser's absolute web address, for display and copying only. */
export function frameWebAddress(link: Element | null | undefined): string | null {
  if (!link) return null;
  const href = frameLinkAddress(link);
  return isHttpLinkHref(href) ? resolveLikeBrowser(href, window.location.href)?.href ?? null : null;
}

/** Split a web address for display only. Copy always takes the full URL. */
export function splitFrameWebAddress(address: string) {
  const url = new URL(address);
  const userInfo = url.username || url.password ? '…@' : '';
  const authority = `${url.protocol}//${userInfo}${url.host}`;
  // The serialized URL always has a slash after the host. Keep even
  // empty query and fragment delimiters in the displayed address.
  const rest = url.href.slice(url.href.indexOf('/', url.protocol.length + 2));
  const split = rest.length - Math.min(16, Math.floor(rest.length / 3));
  return { authority, path: rest.slice(0, split), tail: rest.slice(split) };
}

/**
 * Route the links of a wired frame again, after the rules changed (a link
 * check came or went): every link is held as in the frame's HTML and
 * released anew.
 */
export function rerouteFrameLinks(doc: Document, route: FrameLinkRoute): void {
  doc.querySelectorAll<HTMLAnchorElement | HTMLAreaElement>(LINKS).forEach((link) => {
    if (!link.hasAttribute(HELD_HREF_ATTR)) link.setAttribute(HELD_HREF_ATTR, frameLinkAddress(link));
    link.removeAttribute('href');
  });
  releaseFrameLinks(doc, route);
}

/**
 * Give the held links in `doc` what `route` lets them carry. 'listener':
 * the frame's listeners run; a link whose href is its own address loses
 * HELD_HREF_ATTR, any other keeps its address there for the click listener
 * (with no href, or the gate's own address). A link to a message part also
 * becomes focusable, so the keyboard reaches it without an href. 'routed':
 * they don't; each link has what `route` returned (a link that opens in a
 * new tab when it's a web address), or no href when it returned null.
 */
export function releaseFrameLinks(doc: Document, route: FrameLinkRoute): 'listener' | 'routed' {
  const held = Array.from(doc.querySelectorAll<HTMLAnchorElement | HTMLAreaElement>(HELD_LINKS));
  const listenersRun = frameListenersRun(doc);
  for (const link of held) {
    const href = link.getAttribute(HELD_HREF_ATTR) ?? '';
    let target: string | null = null;
    try {
      target = route(link, href, listenersRun);
    } catch {
      target = null;
    }
    if (target === href) {
      link.removeAttribute(HELD_HREF_ATTR);
      link.setAttribute('href', href);
      continue;
    }
    if (!listenersRun) {
      if (target !== null) routedAddresses.set(link, href);
      link.removeAttribute(HELD_HREF_ATTR);
    } else if (target === null && href.startsWith('blob:')) {
      link.setAttribute('tabindex', '0');
      link.setAttribute('role', 'link');
    }
    if (target === null) continue;
    link.setAttribute('href', target);
    if (/^https?:/i.test(target)) {
      link.setAttribute('target', '_blank');
      link.setAttribute('rel', 'noopener noreferrer');
    }
  }
  return listenersRun ? 'listener' : 'routed';
}
