import { withBasePath } from '@/lib/browser-navigation';
import { IS_LITE } from '@/lib/lite';
import { isOpenableLinkHref } from '@/lib/email-links';
import type { FrameLinkRoute } from '@/lib/email-frame-links';
import { linkCheckActive, linkText, resolveExternalLink } from '@/lib/plugin-hook-result';
import type { ExternalLinkContext } from '@/lib/plugin-types';
import { LINK_GATE_CHANNEL, isLinkGateRequest, type LinkGateAck, type LinkGateResult } from '@/lib/link-gate';

/**
 * The reader's side of the open-link page (lib/link-gate.ts): it keeps the
 * links it handed out a token for and answers the page with what
 * resolveExternalLink makes of them.
 */

/** Tokens kept per tab; the oldest go first. A mail rarely has more than a few hundred links. */
const MAX_HELD = 5000;

const held = new Map<string, ExternalLinkContext>();
let channel: BroadcastChannel | null = null;

function token(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function listen(): BroadcastChannel | null {
  if (channel) return channel;
  if (typeof BroadcastChannel === 'undefined') return null;
  const opened = new BroadcastChannel(LINK_GATE_CHANNEL);
  opened.onmessage = (event: MessageEvent) => {
    if (!isLinkGateRequest(event.data)) return;
    const { id } = event.data;
    const ctx = held.get(event.data.token);
    if (!ctx) return;
    const ack: LinkGateAck = { type: 'open-link-ack', id };
    opened.postMessage(ack);
    void resolveExternalLink(ctx)
      .catch(() => null)
      .then((href) => {
        const result: LinkGateResult = { type: 'open-link-result', id, href };
        opened.postMessage(result);
      });
  };
  channel = opened;
  return opened;
}

/**
 * An address on the open-link page that opens `ctx` through the gate, or
 * null where the page couldn't ask this tab (no BroadcastChannel): the
 * link then stays without an href.
 */
export function gatedLinkHref(ctx: ExternalLinkContext): string | null {
  if (typeof window === 'undefined' || !listen()) return null;
  const id = token();
  held.set(id, ctx);
  if (held.size > MAX_HELD) {
    const oldest = held.keys().next().value;
    if (oldest !== undefined) held.delete(oldest);
  }
  const page = new URL(withBasePath(IS_LITE ? '/open-link/' : '/open-link'), window.location.href);
  page.hash = id;
  return page.href;
}

/**
 * Where a link the page draws itself (a plain-text body, LinkifiedText)
 * keeps its own address while its href points at the open-link page.
 */
export const PAGE_LINK_ADDRESS_ATTR = 'data-link-href';

/** The address a page link opens: its own, kept aside by gatePageLinks, else its href. */
export function pageLinkAddress(link: Element): string {
  return (link.getAttribute(PAGE_LINK_ADDRESS_ATTR) ?? link.getAttribute('href') ?? '').trim();
}

/**
 * Links the page renders itself, in `root`, as gateMessageLink does for a
 * message frame: while a link check listens, each web link's href becomes
 * the open-link page, so the browser's own menu ("Open link in new tab"), a
 * middle click and dragging meet the check too; its own address moves to
 * PAGE_LINK_ADDRESS_ATTR for the click listeners. Without a check the links
 * get their address back. Safe to call again on the same links.
 */
export function gatePageLinks(root: ParentNode | null, extra: Partial<ExternalLinkContext> = {}): void {
  if (!root) return;
  const gate = linkCheckActive();
  for (const link of root.querySelectorAll<HTMLAnchorElement>('a[href]')) {
    const address = pageLinkAddress(link);
    if (!/^https?:/i.test(address)) continue;
    if (!gate) {
      if (link.hasAttribute(PAGE_LINK_ADDRESS_ATTR)) {
        link.setAttribute('href', address);
        link.removeAttribute(PAGE_LINK_ADDRESS_ATTR);
      }
      continue;
    }
    if (link.hasAttribute(PAGE_LINK_ADDRESS_ATTR)) continue;
    const gated = gatedLinkHref({ href: address, target: '_blank', text: linkText(link), ...extra });
    // Without a channel to ask this tab, the link stays as it is; clicks are still checked.
    if (!gated) continue;
    link.setAttribute(PAGE_LINK_ADDRESS_ATTR, address);
    link.setAttribute('href', gated);
  }
}

/** Tests: forget every token and close the channel. */
export function resetLinkGateHolder(): void {
  held.clear();
  channel?.close();
  channel = null;
}

/**
 * The route for a message frame's links (releaseFrameLinks): the href each
 * may carry, so that no way of activating it gets past the reader's gate.
 * In-page anchors and mailto: keep their address. Links to a cid: part
 * (blob:), relative paths, data: and everything else the href check refuses
 * get none: the click listener opens a part through the attachment gate,
 * and nothing else. Web links and external protocol handlers keep their
 * address where the click listener runs and no link check listens, and go
 * through the open-link page otherwise, so a middle click, "Open link in
 * new tab" or a drag still meets the check.
 */
export function gateMessageLink(emailId: string | undefined): FrameLinkRoute {
  return (link, href, listenersRun) => {
    if (href.startsWith('#') || /^mailto:/i.test(href)) return href;
    if (href.startsWith('blob:') || !isOpenableLinkHref(href)) return null;
    if (listenersRun && !linkCheckActive()) return href;
    return gatedLinkHref({ href, target: '_blank', emailId, text: linkText(link) });
  };
}
