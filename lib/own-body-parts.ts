import { POLICY_LAYER } from './device-frame';
import { DARK_PENDING_CLASS } from './email-dark-mode';
import { parseHtmlSafely } from './email-text';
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

/**
 * A sheet of the mail's can define a font under any name, `Roboto` or
 * `Segoe UI` as well, and one that draws nothing would blank the app's lines.
 * So they ask for the two generic families, which it can't define, and for the
 * user's reading font under a name new in every session.
 */
export const OWN_FONT = `bw-font-${OWN}`;
export const OWN_FONT_FALLBACK = 'system-ui,sans-serif';

const TEXT = 'font-family:system-ui,sans-serif;font-size:14px;line-height:1.6;color:#1a1a1a;background:#fff';
/**
 * In px and with a background of their own: the mail may size its root, or
 * colour its page, as it likes. `all` leaves the writing direction alone, so
 * it is taken from the text.
 */
const BOX = 'display:block;position:relative;z-index:2147483647;clear:both;flex:0 0 100%;grid-column:1/-1;column-span:all;box-sizing:border-box;white-space:pre-wrap;overflow-wrap:anywhere;text-align:start;unicode-bidi:plaintext';

const important = (declarations: string) => declarations.split(';').filter(Boolean).map((declaration) => `${declaration}!important`).join(';');

/**
 * Around each stretch of the sender's HTML between the app's elements: a
 * stacking context of its own, below them, so nothing in it can lie on top of
 * them, whatever its CSS says. Fixed boxes stay inside it, and nothing hangs
 * out of it above or below; what is too wide still scrolls with the page. An
 * element of a name no mail can know, with every style of the sender's taken
 * off it: the box itself changes nothing about the layout.
 */
const BOX_TAG = `bw-${OWN}`;
const SENDER_BOX = important('all:unset;display:flow-root;position:relative;z-index:0;isolation:isolate;contain:layout;overflow-y:clip;box-sizing:border-box');

/**
 * The page itself, which the sender's style sheets reach and the app's
 * elements stand on: nothing that moves, shrinks, turns, fades or clips it,
 * whatever would take them out of view along with it. Its width has a floor,
 * and a narrower page of the sender's stays centred.
 */
const PAGE = 'display:block;position:static;inset:auto;float:none;margin:0 auto;border:0;outline:0;box-shadow:none;box-sizing:border-box;width:auto;min-width:min(100%,480px);height:auto;min-height:0;max-height:none;aspect-ratio:auto;transform:none;translate:none;scale:none;rotate:none;perspective:none;offset:none;zoom:1;animation:none;transition:none;opacity:1;filter:none;backdrop-filter:none;clip:auto;clip-path:none;mask:none;mix-blend-mode:normal;content-visibility:visible;contain:none;container-type:normal;writing-mode:horizontal-tb;columns:auto;vertical-align:baseline;text-indent:0;-webkit-box-reflect:none';

/** `html` with each run of the body's nodes between the app's own elements in a box of its own. */
function boxSenderHtml(html: string): string {
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  let box: Element | null = null;
  for (const node of Array.from(doc.body.childNodes)) {
    const element = node.nodeType === 1 ? (node as Element) : null;
    if (element?.getAttribute(BODY_PART_ATTR)?.startsWith(OWN)) {
      box = null;
      continue;
    }
    if (!box) {
      // Blank lines, comments and style sheets alone need none.
      if (element ? element.tagName === 'STYLE' : node.nodeType !== 3 || !node.textContent?.trim()) continue;
      box = doc.createElement(BOX_TAG);
      box.setAttribute(BODY_PART_ATTR, `${OWN}-mail`);
      box.setAttribute('style', SENDER_BOX);
      doc.body.insertBefore(box, node);
    }
    box.appendChild(node);
  }
  return doc.body.innerHTML;
}

export interface OwnPartsFrame {
  /** Space around the text, where the mail's own CSS may have taken the frame's away. */
  padding: string;
  /** The page's own padding, on a wide and on a narrow screen: the mail's can't change it. */
  gutter?: { wide: string; narrow: string };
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
export function protectOwnParts(html: string, { padding, gutter = { wide: '0', narrow: '0' }, text = `${TEXT}` }: OwnPartsFrame): { html: string; css: string } {
  const mark = `${BODY_PART_ATTR}="${OWN}"`;
  if (!html.includes(mark)) return { html, css: '' };
  const style = escapeHtml(important(`all:initial;${BOX};padding:${padding};${text}`));
  const own = `section[${mark}]`;
  const visible = 'visibility:visible;opacity:1;position:static;float:none;transform:none;translate:none;scale:none;rotate:none;filter:none;clip:auto;clip-path:none;mask:none;margin:0;vertical-align:baseline;pointer-events:auto;content-visibility:visible';
  const plain = 'color:inherit;background:none;font:inherit;letter-spacing:inherit;word-spacing:inherit;text-indent:0;text-transform:none;text-shadow:none;-webkit-text-fill-color:currentcolor;max-width:none;max-height:none;overflow:visible;zoom:1;unicode-bidi:plaintext';
  const quote = `${own} [${BODY_QUOTE_ATTR}]`;
  const rules = [
    // The parts stand one below the other on a page that stays where it is,
    // and that paints nothing over them.
    `html,body{${important(PAGE)}}`,
    `html{${important('padding:0;visibility:visible')}}`,
    `html:not(.${DARK_PENDING_CLASS}) body{${important('visibility:visible')}}`,
    `body{${important(`padding:${gutter.wide}`)}}`,
    `@media (max-width:640px){body{${important(`padding-inline:${gutter.narrow}`)}}}`,
    `head,body>style{${important('display:none')}}`,
    ['html', 'head', 'body', BOX_TAG].flatMap((name) => [`${name}::before`, `${name}::after`]).join(',') + `{${important('content:none;display:none')}}`,
    `${own} a{${important(`${visible};${plain};display:inline;color:#1a73e8;text-decoration:underline`)}}`,
    `${own} img{${important(`${visible};display:inline;width:auto;height:auto;min-width:0;min-height:0;max-width:100%;max-height:none;object-fit:fill;object-position:0 0;padding:0;zoom:1`)}}`,
    `${quote}{${important(`${visible};${plain};height:auto;width:auto`)}}`,
    // Unless the quote toggle has it folded.
    `html:not(:has([data-quote-toggle] > input:not(:checked))) ${quote}{${important('display:block')}}`,
    `${own}::before,${own}::after,${own} *::before,${own} *::after{${important('content:none;display:none')}}`,
    [own, `${own} a`, quote].flatMap((selector) => [`${selector}::first-line`, `${selector}::first-letter`]).join(',') + `{${important(`${plain};float:none`)}}`,
  ];
  return {
    html: boxSenderHtml(html.replace(new RegExp(`${mark}(?: style="[^"]*")?`, 'g'), `${mark} style="${style}"`)),
    css: `<style>@layer ${POLICY_LAYER},bulwark-parts;@layer bulwark-parts{${rules.join('')}}</style>`,
  };
}
