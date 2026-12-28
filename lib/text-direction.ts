import { parseHtmlSafely } from './email-text';
import { decodeReferences } from './html-nesting';

/**
 * The writing direction `dir="auto"` would take, worked out once. Chromium
 * works it out again while it parses, any parser of the page's too, for every
 * part that arrives, so the time a large mail takes to show grows with the
 * square of its size. A mail's own `dir="auto"` and `<bdi>` are therefore
 * held under names no parser acts on until their direction is set.
 */

/** A letter or a direction mark: what decides the direction. */
const STRONG = /[\p{L}\u200E\u200F\u061C]/u;
/** The blocks of the right-to-left scripts, and their mark. */
const RIGHT_TO_LEFT = /[\u0590-\u08FF\u200F\uFB1D-\uFDFF\uFE70-\uFEFC\u{10800}-\u{10FFF}\u{1E800}-\u{1EFFF}]/u;

/** Elements whose text says nothing about the direction around them. */
const APART = /^(?:BDI|BW-BDI-[0-9A-F]+|SCRIPT|STYLE|TEXTAREA)$/;

export type Direction = 'ltr' | 'rtl';

/** The direction of `root`'s text, by the first letter outside elements with a direction of their own. */
function directionOf(root: Element): Direction {
  const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, (node) => {
    if (node.nodeType !== Node.ELEMENT_NODE) return NodeFilter.FILTER_ACCEPT;
    const element = node as Element;
    const own = /^(?:ltr|rtl|auto|bw-auto-[0-9a-f]+)$/i.test(element.getAttribute('dir') ?? '');
    return own || APART.test(element.tagName) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_SKIP;
  });
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const first = STRONG.exec(node.nodeValue ?? '');
    if (first) return RIGHT_TO_LEFT.test(first[0]) ? 'rtl' : 'ltr';
  }
  return 'ltr';
}

/** The direction of a whole body. */
export function htmlDirection(html: string): Direction {
  // Without any right-to-left character there is nothing to look for.
  if (!RIGHT_TO_LEFT.test(html)) return 'ltr';
  return directionOf(parseHtmlSafely(`<body>${html}</body>`).body);
}

/**
 * What a `dir="auto"` of the mail says while it is held, and what its `<bdi>`
 * is called: names new in every session, so no mail has them already.
 */
const SESSION = Array.from(crypto.getRandomValues(new Uint8Array(4)), (byte) => byte.toString(16).padStart(2, '0')).join('');
const HELD = `bw-auto-${SESSION}`;
const HELD_BDI = `bw-bdi-${SESSION}`;

/** Inside these the parser reads no tags, up to their own end tag. */
const RAW_TEXT = new Set(['style', 'script', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes', 'plaintext']);

const isSpace = (c: string) => c === ' ' || c === '\n' || c === '\t' || c === '\r' || c === '\f';
const isLetter = (c: string | undefined) => c !== undefined && /[a-z]/i.test(c);
/** Where the name or unquoted value from `i` ends: at a space, `>` or one of `also`. */
function endOfWord(html: string, i: number, also: string): number {
  while (i < html.length && !isSpace(html[i]) && html[i] !== '>' && !also.includes(html[i])) i++;
  return i;
}

/**
 * `html` as it may be given to a parser: every `dir` attribute that says
 * "auto" and every `<bdi>` tag under the held names, and every other
 * character as it was. Read as the parser reads it, so that text, comments,
 * style sheets and other attributes are told apart from tags; in one pass.
 */
export function holdAutoDirections(html: string): string {
  if (!/<bdi|dir[\t\n\f\r ]*=/i.test(html)) return html;
  const out: string[] = [];
  let kept = 0;
  const put = (start: number, end: number, text: string) => {
    out.push(html.slice(kept, start), text);
    kept = end;
  };
  // In SVG and MathML a <style> or <title> holds tags like any element.
  let foreign = false;
  let i = 0;
  while ((i = html.indexOf('<', i)) >= 0) {
    const next = html[i + 1];
    if (next === '!' && html.startsWith('--', i + 2)) {
      const end = /--!?>/g;
      end.lastIndex = i + 2;
      i = end.exec(html) ? end.lastIndex : html.length;
      continue;
    }
    const closing = next === '/';
    const from = i + (closing ? 2 : 1);
    if (!isLetter(html[from])) {
      // A declaration or the like runs to the next `>`; anything else is text.
      if (next === '!' || next === '?' || closing) {
        const end = html.indexOf('>', i + 2);
        i = end < 0 ? html.length : end + 1;
      } else i++;
      continue;
    }
    let at = endOfWord(html, from, '/');
    const name = html.slice(from, at).toLowerCase();
    if (name === 'bdi') put(from, at, HELD_BDI);
    while (at < html.length && html[at] !== '>') {
      if (isSpace(html[at]) || html[at] === '/') {
        at++;
        continue;
      }
      const start = at;
      at = endOfWord(html, at + 1, '/=');
      const attribute = html.slice(start, at).toLowerCase();
      while (isSpace(html[at] ?? '')) at++;
      if (html[at] !== '=') continue;
      at++;
      while (isSpace(html[at] ?? '')) at++;
      const quote = html[at] === '"' || html[at] === "'" ? html[at] : '';
      const value = at;
      let end: number;
      if (quote) {
        const close = html.indexOf(quote, at + 1);
        end = close < 0 ? html.length : close;
        at = close < 0 ? html.length : close + 1;
      } else {
        end = at = endOfWord(html, at, '');
      }
      // Trimmed, as the sanitizer trims every value before it writes it out.
      if (!closing && attribute === 'dir' && decodeReferences(html.slice(value + quote.length, end), true).trim().toLowerCase() === 'auto') {
        put(value, at, `"${HELD}"`);
      }
    }
    i = at + 1;
    if (closing) continue;
    if (name === 'svg' || name === 'math') foreign = true;
    else if (RAW_TEXT.has(name) && !foreign) {
      if (name === 'plaintext') break;
      const end = new RegExp(`</${name}(?=[\\t\\n\\f\\r />])`, 'gi');
      end.lastIndex = i;
      i = end.exec(html)?.index ?? html.length;
    }
  }
  out.push(html.slice(kept));
  return out.join('');
}

/** Markup written out from a held document, with the mail's own names back. */
export function releaseAutoDirections(html: string): string {
  return html.replaceAll(`"${HELD}"`, '"auto"').replaceAll(`<${HELD_BDI}`, '<bdi').replaceAll(`</${HELD_BDI}`, '</bdi');
}

/** The element a mail's `<bdi>` is while it is held: the sanitizer has to let it through. */
export const HELD_BDI_TAG = HELD_BDI;

/** Sanitized, held markup with every `dir="auto"` and `<bdi>` given the direction it stands for. */
export function resolveAutoDirections(html: string): string {
  if (!html.includes(HELD) && !html.includes(HELD_BDI)) return html;
  const body = parseHtmlSafely(`<body>${html}</body>`).body;
  body.querySelectorAll(`[dir="${HELD}"], ${HELD_BDI}:not([dir="ltr" i]):not([dir="rtl" i])`).forEach((element) => {
    element.setAttribute('dir', directionOf(element));
  });
  return releaseAutoDirections(body.innerHTML);
}
