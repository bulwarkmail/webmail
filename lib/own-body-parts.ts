import { POLICY_LAYER } from './device-frame';
import { escapeHtml } from './html-escape';

/**
 * The elements the app itself writes around the plain text and pictures of a
 * body it joins from several parts (joinedBody), as opposed to the sender's
 * HTML, which stands in the body as it is. They show what the sender of that
 * HTML may not want seen, a gateway's banner or a mailing list's footer, so
 * its style sheets must not reach them.
 */

/** Marks each such element; what stands between two of them is the sender's HTML. */
export const BODY_PART_ATTR = 'data-body-part';
/** Marks the ">" lines of a plain-text part (markPlainTextQuote). */
export const BODY_QUOTE_ATTR = 'data-body-quote';

/** What the app's marks start with, new in every session: a mail can't know it, so a mark of its own is told apart and taken out. */
const OWN = Array.from(crypto.getRandomValues(new Uint8Array(8)), (byte) => byte.toString(16).padStart(2, '0')).join('');

export const ownPart = (content: string, style = '') => `<section ${BODY_PART_ATTR}="${OWN}"${style && ` style="${style}"`}>${content}</section>`;
/** Between two parts that are both HTML: nothing to see, but the quote toggle knows where one ends. */
export const OWN_GAP = `<section ${BODY_PART_ATTR}="${OWN}-gap" hidden></section>`;
/** `atEnd`: nothing but a signature follows these lines. */
export const ownQuote = (content: string, atEnd: boolean) => `<div ${BODY_QUOTE_ATTR}="${OWN}${atEnd ? '-end' : ''}">${content}</div>`;
export const isQuoteAtEnd = (el: Element) => el.getAttribute(BODY_QUOTE_ATTR) === `${OWN}-end`;

/** Takes marks the app didn't write off an element of the mail. */
export function dropForeignMarks(node: Element): void {
  for (const name of [BODY_PART_ATTR, BODY_QUOTE_ATTR]) {
    const value = node.getAttribute?.(name);
    if (value != null && !value.startsWith(OWN)) node.removeAttribute(name);
  }
}

const TEXT = 'font-family:-apple-system,BlinkMacSystemFont,\'Segoe UI\',Roboto,sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;background:#fff';
/**
 * In px and with a background of their own: the mail may size its root, or
 * colour its page, as it likes. `all` leaves the writing direction alone, so
 * it is taken from the text.
 */
const BOX = 'display:block;position:relative;z-index:2147483647;clear:both;flex:0 0 100%;grid-column:1/-1;column-span:all;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:anywhere;text-align:start;unicode-bidi:plaintext';

const important = (declarations: string) => declarations.split(';').filter(Boolean).map((declaration) => `${declaration}!important`).join(';');

export interface OwnPartsFrame {
  /** Space around the text, where the mail's own CSS may have taken the frame's away. */
  padding: string;
  /** Font, size and colours where the user's replace the mail's (mailOwnTextCss). */
  text?: string;
}

/**
 * The frame's body HTML with the app's own elements closed to the mail's
 * CSS: `all: initial !important` and what they need, in their style
 * attribute, which beats every sheet. The dark colours and text size are
 * written there too, later. The few elements in them, and the first line,
 * which a sheet can style apart, are held by rules in a cascade layer (as
 * the device policies are, see framePolicyStyle).
 */
export function protectOwnParts(html: string, { padding, text = `${TEXT}` }: OwnPartsFrame): { html: string; css: string } {
  const mark = `${BODY_PART_ATTR}="${OWN}"`;
  if (!html.includes(mark)) return { html, css: '' };
  const style = escapeHtml(important(`all:initial;${BOX};padding:${padding};${text}`));
  const own = `section[${mark}]`;
  const visible = 'visibility:visible;opacity:1;position:static;float:none;transform:none;translate:none;scale:none;rotate:none;filter:none;clip:auto;clip-path:none;mask:none;margin:0;vertical-align:baseline;pointer-events:auto;content-visibility:visible';
  const plain = 'color:inherit;background:none;font:inherit;letter-spacing:inherit;word-spacing:inherit;text-indent:0;text-transform:none;text-shadow:none;-webkit-text-fill-color:currentcolor;max-width:none;max-height:none;overflow:visible;zoom:1;unicode-bidi:plaintext';
  const quote = `${own} [${BODY_QUOTE_ATTR}]`;
  const rules = [
    // A page laid out as a row keeps its columns, and these go below them.
    `body{${important('flex-wrap:wrap')}}`,
    `${own} a{${important(`${visible};${plain};display:inline;color:#1a73e8;text-decoration:underline`)}}`,
    `${own} img{${important(`${visible};display:inline;width:auto;height:auto;min-width:0;min-height:0;max-width:100%;max-height:none;object-fit:fill;object-position:0 0;padding:0;zoom:1`)}}`,
    `${quote}{${important(`${visible};${plain};height:auto;width:auto`)}}`,
    // Unless the quote toggle has it folded.
    `html:not(:has([data-quote-toggle] > input:not(:checked))) ${quote}{${important('display:block')}}`,
    `${own}::before,${own}::after,${own} *::before,${own} *::after{${important('content:none;display:none')}}`,
    [own, `${own} a`, quote].flatMap((selector) => [`${selector}::first-line`, `${selector}::first-letter`]).join(',') + `{${important(`${plain};float:none`)}}`,
  ];
  return {
    html: html.replace(new RegExp(`${mark}(?: style="[^"]*")?`, 'g'), `${mark} style="${style}"`),
    css: `<style>@layer ${POLICY_LAYER},bulwark-parts;@layer bulwark-parts{${rules.join('')}}</style>`,
  };
}
