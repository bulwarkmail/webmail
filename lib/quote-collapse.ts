/**
 * Quote collapsing for the email viewer (issue #480).
 *
 * When a reply carries the original message as a trailing quote, hide it by
 * default and inject a Gmail-style dots pill that toggles it. An explicit
 * quote container followed by other content starts expanded, with a manual
 * toggle, so interleaved replies stay visible on open; with "Always collapse
 * quoted text" (Settings > Reading) it starts folded too. Runs against
 * the live iframe DOM from the parent frame AFTER sanitization, so the
 * injected toggle is not subject to the sanitizer.
 *
 * The toggle works without any script: a checkbox inside a <label> holds the
 * state and an injected stylesheet hides the quote while it is unchecked.
 * WebKit does not run parent-attached listeners on nodes of a frame that is
 * sandboxed without allow-scripts, so a click handler never fired in Safari.
 *
 * Two kinds of markers:
 *  - container: an element that wraps the entire quoted original. Hiding the
 *    element hides the quote.
 *  - separator: a header/divider element ("From: …" block, attribution line)
 *    that the quoted original FOLLOWS as siblings. Everything from the marker
 *    to the end of the body is hidden.
 */

import { dotsSvg } from '@/components/icons/markup';
import { escapeHtml } from './html-escape';
import { boundNesting } from './html-nesting';
import { parseHtmlSafely } from './email-text';
import { holdAutoDirections, releaseAutoDirections } from './text-direction';
import { BODY_PART_ATTR, BODY_QUOTE_ATTR, isQuoteAtEnd, ownQuote } from './own-body-parts';

// Order matters only for readability - document order decides which marker
// wins when several are present (querySelector on the comma-joined list).
const CONTAINER_SELECTORS = [
  // The ">" lines of a plain-text part among several (markPlainTextQuote).
  `[${BODY_QUOTE_ATTR}]`,
  // Bulwark's own reply/forward island (see components/email/quoted-html.ts).
  // The attribute survives sanitization via an explicit ADD_ATTR entry.
  'div[data-quoted-html]',
  // Gmail: gmail_quote_container (2023+) wraps gmail_attr + gmail_quote.
  'div.gmail_quote_container',
  'div.gmail_quote',
  // Apple Mail / Thunderbird quoted body.
  'blockquote[type="cite"]',
  'div.yahoo_quoted',
  'blockquote.protonmail_quote',
  'div.protonmail_quote',
];

const SEPARATOR_SELECTORS = [
  // Outlook (desktop + OWA): "From:/Sent:/To:/Subject:" header block; the
  // quoted message body follows as siblings.
  '#divRplyFwdMsg',
  '#appendonsend',
  // Outlook for Windows: the same header block without the id, marked only by
  // its top rule (#1476). Older versions draw it in #B5C4DF.
  'div[style*="border-top:solid #E1E1E1" i]',
  'div[style*="border-top: solid #E1E1E1" i]',
  'div[style*="border-top:solid #B5C4DF" i]',
  'div[style*="border-top: solid #B5C4DF" i]',
  // Outlook for iOS and Android.
  '#mail-editor-reference-message-container',
  // Thunderbird attribution line ("On …, X wrote:"); the blockquote follows.
  'div.moz-cite-prefix',
];

const ALL_SELECTORS = [...CONTAINER_SELECTORS, ...SEPARATOR_SELECTORS].join(',');

/** Give the reader's existing toggle one container for the attribution and quote. */
export function groupNativeReplyQuote(html: string): string {
  if (typeof document === 'undefined' || !html.includes('data-reply-quote-start') || !html.includes('data-quoted-html')) return html;

  // A document of its own keeps the untrusted email inert until it goes through
  // the reader's sanitizer. Not a <template>: Chromium takes quadratic time to
  // fill one with a `dir="auto"` element.
  const doc = document.implementation.createHTMLDocument('');
  const holder = doc.body;
  holder.innerHTML = boundNesting(holdAutoDirections(html));
  const range = doc.createRange();
  for (const quote of holder.querySelectorAll('[data-reply-quote-start="true"] + div[data-quoted-html]')) {
    const attribution = quote.previousElementSibling!;
    if (attribution.closest('[data-quoted-html]')) continue;
    range.setStartAfter(attribution);
    range.setEndBefore(quote);
    if (range.toString().trim()) continue; // An adjacent element can still have authored text before it.
    const group = doc.createElement('div');
    group.setAttribute('data-quoted-html', '');
    range.setStartBefore(attribution);
    range.setEndAfter(quote);
    range.surroundContents(group);
    return releaseAutoDirections(holder.innerHTML);
  }
  return html;
}

/**
 * More elements than this stay open. The stylesheet's `:has()` is asked anew
 * for every element it folds, so the time the reader's passes take grows with
 * the square of their number. No conversation gets near it.
 */
const MAX_FOLDED = 5000;

/** Marks the injected toggle label (also the idempotence guard). */
export const QUOTE_TOGGLE_ATTR = 'data-quote-toggle';
/** Marks the elements the toggle folds; hidden while its checkbox is unchecked. */
export const QUOTE_COLLAPSED_ATTR = 'data-quote-collapsed';
/** Marks the toggle's two labels; value is the state it names ("show" or "hide"). */
export const QUOTE_LABEL_ATTR = 'data-quote-label';

/**
 * Hides the folded elements while the toggle's checkbox is unchecked, and
 * shows the label that matches its state. !important beats the mail's own inline display, which stays untouched and
 * comes back as it was on expand. Without :has() support the quote just stays
 * visible.
 */
const QUOTE_COLLAPSE_CSS =
  `html:has([${QUOTE_TOGGLE_ATTR}] > input:not(:checked)) [${QUOTE_COLLAPSED_ATTR}]{display:none !important}` +
  `[${QUOTE_TOGGLE_ATTR}]>input:checked~[${QUOTE_LABEL_ATTR}="show"],` +
  `[${QUOTE_TOGGLE_ATTR}]>input:not(:checked)~[${QUOTE_LABEL_ATTR}="hide"]{display:none !important}` +
  `[${QUOTE_TOGGLE_ATTR}]:hover{background:#d4d8dd !important}` +
  `[${QUOTE_TOGGLE_ATTR}]:has(> input:focus-visible){outline:2px solid #1a73e8;outline-offset:2px}`;

export interface QuoteCollapseLabels {
  /** Accessible label/tooltip while collapsed, e.g. "Show quoted text". */
  show: string;
  /** Accessible label/tooltip while expanded, e.g. "Hide quoted text". */
  hide: string;
}

export interface QuoteCollapseOptions {
  /**
   * "Always collapse quoted text" (Settings > Reading): a quote with a reply
   * or signature after it starts folded as well.
   */
  always?: boolean;
}

/**
 * An image counts as content (image-only replies exist), but not a hidden one
 * or the 1x1 placeholders left by blocked external images.
 */
function isVisibleImage(node: Node): boolean {
  if ((node as Element).tagName !== 'IMG') return false;
  const img = node as HTMLImageElement;
  return !img.hasAttribute('data-blocked-src') && img.style.display !== 'none';
}

/**
 * One part of a body the app joined from several (joinedBody): the nodes from
 * `start` up to `end`. What follows a quote in the next part, a photo or a
 * mailing list's footer, says nothing about the quote and is never folded
 * with it.
 */
interface BodyPart { start: Node; end: Node | null }

/** An element of the app's own is a part, and so is what stands between two of them. */
function bodyParts(body: HTMLElement): BodyPart[] {
  const isOwn = (node: Node | null) => node?.nodeType === Node.ELEMENT_NODE && (node as Element).hasAttribute(BODY_PART_ATTR);
  const parts: BodyPart[] = [];
  for (let node = body.firstChild; node; node = node.nextSibling) {
    if (parts.length > 0 && !isOwn(node) && !isOwn(node.previousSibling)) continue;
    if (parts.length > 0) parts[parts.length - 1].end = node;
    parts.push({ start: node, end: null });
  }
  return parts;
}

/** The elements and texts of one part, in document order. */
function* nodesOf(body: HTMLElement, part: BodyPart): Generator<Node> {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_COMMENT);
  walker.currentNode = part.start;
  for (let node: Node | null = part.start; node && node !== part.end; node = walker.nextNode()) {
    if (node.nodeType !== Node.COMMENT_NODE) yield node;
  }
}

/**
 * The elements and texts after `marker` and all it holds, in document order, or
 * before it, nearest first (its ancestors among them). The walk starts at the
 * marker: asking of every node in the body where it stands took time with the
 * square of the body's size.
 */
function* beside(body: HTMLElement, marker: Element, side: 'before' | 'after'): Generator<Node> {
  const walker = body.ownerDocument.createTreeWalker(body, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT);
  if (side === 'before') {
    walker.currentNode = marker;
    for (let node = walker.previousNode(); node; node = walker.previousNode()) yield node;
    return;
  }
  let last: Node = marker;
  while (last !== body && !last.nextSibling) last = last.parentNode!;
  if (last === body) return;
  walker.currentNode = last.nextSibling!;
  for (let node: Node | null = walker.currentNode; node; node = walker.nextNode()) yield node;
}

/** Text the reader sees, or an image; the reader's own stylesheets are no mail text. */
function isVisible(node: Node): boolean {
  if (node.nodeType !== Node.TEXT_NODE) return isVisibleImage(node);
  return node.parentElement?.tagName !== 'STYLE' && (node.nodeValue || '').trim() !== '';
}

/** True when any text or image outside `marker` on the given side of it has visible content. */
function hasVisibleContent(body: HTMLElement, marker: Element, side: 'before' | 'after', until: Node | null = null): boolean {
  for (const node of beside(body, marker, side)) {
    if (node === until) break;
    if (isVisible(node)) return true;
  }
  return false;
}

/**
 * True when every visible piece of content after `marker` sits inside a quote
 * container. iPhone Mail puts its attribution line in a cite blockquote of its
 * own and the original in a second one, so the first quote is followed by
 * more quote, not by a reply below it (#1476).
 */
function onlyQuotesAfter(body: HTMLElement, marker: Element, until: Node | null): boolean {
  const containers = CONTAINER_SELECTORS.join(',');
  for (const node of beside(body, marker, 'after')) {
    if (node === until) break;
    if (!isVisible(node)) continue;
    const el = node.nodeType === Node.TEXT_NODE ? node.parentElement : node as Element;
    if (!el?.closest(containers)) return false;
  }
  return true;
}

/**
 * Fallback for replies whose quote is a bare <blockquote> (no type/class -
 * e.g. Bulwark's own reply to a plain-text original, and various mobile
 * clients): an outermost blockquote directly preceded by an attribution line.
 * Attribution is sniffed language-agnostically as the nearest preceding text
 * ending with a colon ("On …, X wrote:", "Am … schrieb X:", "… a écrit :").
 */
function findAttributedBlockquote(body: HTMLElement, part: BodyPart): Element | null {
  // One walk in document order, remembering the last non-blank text: a
  // blockquote is reached before its own text, so that is the text preceding
  // it. Walking from the start again per blockquote cost quadratic time.
  let last: string | null = null;
  for (const node of nodesOf(body, part)) {
    if (node.nodeType === Node.TEXT_NODE) {
      const text = (node.nodeValue || '').trim();
      if (text !== '') last = text;
      continue;
    }
    const el = node as Element;
    if (el.tagName !== 'BLOCKQUOTE' || el.parentElement?.closest('blockquote')) continue; // outermost only
    if (last !== null && last.endsWith(':')) return el;
  }
  return null;
}

/**
 * The elements to hide for a separator marker: the marker itself plus
 * everything after it in document order (climbing to body handles markers
 * nested inside wrapper divs).
 */
function collectSeparatorRange(body: HTMLElement, marker: Element, until: Node | null): HTMLElement[] {
  const range: HTMLElement[] = [marker as HTMLElement];
  let el: Element | null = marker;
  while (el && el !== body) {
    for (let sib = el.nextElementSibling; sib && sib !== until; sib = sib.nextElementSibling) {
      range.push(sib as HTMLElement);
    }
    el = el.parentElement;
  }
  return range;
}

interface FoundQuote {
  marker: Element;
  /** What the quote takes up: the container, or a separator and all that follows it. */
  range: HTMLElement[];
  /** A container with the reply or a signature after it: the reader shows it open. */
  startsExpanded: boolean;
}

/**
 * The quoted original of a message body, as the reader folds it. None when
 * there is no marker, when the quote is the whole message, or when a
 * bare-blockquote fallback has content after it and its boundary is less certain.
 */
function findQuote(body: HTMLElement): FoundQuote | null {
  for (const part of bodyParts(body)) {
    const quote = findQuoteIn(part, body);
    if (quote) return quote;
  }
  return null;
}

function firstMarker(body: HTMLElement, part: BodyPart): Element | null {
  for (let node: Node | null = part.start; node && node !== part.end; node = node.nextSibling) {
    if (node.nodeType !== Node.ELEMENT_NODE) continue;
    const el = node as Element;
    const marker = el.matches(ALL_SELECTORS) ? el : el.querySelector(ALL_SELECTORS);
    if (marker) return marker;
  }
  return findAttributedBlockquote(body, part);
}

function findQuoteIn(part: BodyPart, body: HTMLElement): FoundQuote | null {
  const marker = firstMarker(body, part);
  if (!marker) return null;

  let isSeparator = SEPARATOR_SELECTORS.some((sel) => marker.matches(sel));
  let startsExpanded = false;

  // Never collapse the entire message down to just the toggle.
  if (!hasVisibleContent(body, marker, 'before')) return null;
  if (!isSeparator && !isQuoteAtEnd(marker) && hasVisibleContent(body, marker, 'after', part.end)) {
    if (onlyQuotesAfter(body, marker, part.end)) {
      // More quote follows: fold the whole run from here to the end.
      isSeparator = true;
    } else if (CONTAINER_SELECTORS.some((sel) => marker.matches(sel))) {
      // A reply or signature follows an explicit container. Keep everything
      // visible on open, but let the user fold just that container.
      startsExpanded = true;
    } else {
      return null;
    }
  }

  return {
    marker,
    range: isSeparator ? collectSeparatorRange(body, marker, part.end) : [marker as HTMLElement],
    startsExpanded,
  };
}

/**
 * Detect a quoted original in `doc` and add a "•••" toggle button. Trailing
 * quotes collapse by default; explicit containers followed by other content
 * start expanded and only fold on the user's click, unless `options.always`
 * folds them from the start. No-op when no marker is found, when the quote IS the whole message, or when a bare-blockquote
 * fallback has content after it and its boundary is less certain.
 *
 * `onToggle` runs after each user toggle so the reader can resize its frame,
 * even when the document's scroll height is still pinned to the old viewport.
 * It does not run in Safari (see above), so the reader must not rely on it.
 * Idempotent per document. Returns true when a quote toggle was initialized.
 */
export function setupQuoteCollapse(
  doc: Document,
  labels: QuoteCollapseLabels,
  onToggle?: () => void,
  options: QuoteCollapseOptions = {},
): boolean {
  const body = doc.body;
  if (!body || body.querySelector(`[${QUOTE_TOGGLE_ATTR}]`)) return false;

  const quote = findQuote(body);
  if (!quote || quote.range.length > MAX_FOLDED) return false;
  const { marker, range: hidden } = quote;
  const initiallyExpanded = quote.startsExpanded && !options.always;

  const toggle = doc.createElement('label');
  toggle.setAttribute(QUOTE_TOGGLE_ATTR, '');
  const checkbox = doc.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = initiallyExpanded;
  // Visually hidden but still focusable, so the pill works from the keyboard.
  checkbox.style.cssText =
    'position:absolute;width:1px;height:1px;margin:0;padding:0;opacity:0;pointer-events:none;';
  // Both labels are in the markup and the stylesheet shows the one matching
  // the checkbox, so the tooltip and the checkbox's accessible name follow the
  // state without a listener.
  const stateLabel = (state: 'show' | 'hide') => {
    const span = doc.createElement('span');
    span.setAttribute(QUOTE_LABEL_ATTR, state);
    span.title = labels[state];
    span.style.cssText = 'display:inline-block;padding:1px 10px;';
    const dots = doc.createElement('span');
    dots.setAttribute('aria-hidden', 'true');
    dots.style.cssText = 'display:inline-block;vertical-align:middle;';
    dots.innerHTML = dotsSvg(16);
    const text = doc.createElement('span');
    text.textContent = labels[state];
    text.style.cssText =
      'position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap;';
    span.append(dots, text);
    return span;
  };
  toggle.append(checkbox, stateLabel('show'), stateLabel('hide'));
  // Inline styles only: the iframe has no app CSS, and style-src allows
  // inline. Neutral grays read fine after the dark-mode invert filter too.
  toggle.style.cssText =
    'position:relative;display:inline-block;margin:12px 0 4px;padding:0;border:none;' +
    'border-radius:999px;background:#e3e6ea;color:#3c4043;font-size:11px;' +
    'line-height:1;letter-spacing:2px;cursor:pointer;font-family:inherit;user-select:none;';

  const style = doc.createElement('style');
  style.textContent = QUOTE_COLLAPSE_CSS;
  (doc.head ?? body).appendChild(style);

  marker.parentNode?.insertBefore(toggle, marker);
  hidden.forEach((el) => el.setAttribute(QUOTE_COLLAPSED_ATTR, ''));

  // Only where the frame runs parent listeners (not in Safari): lets the
  // reader resize right away. The fold and the labels never depend on this.
  checkbox.addEventListener('change', () => onToggle?.());

  return true;
}

const isBlankLine = (line: string) => line.trim() === '';

/**
 * Runs of quote lines in escaped plain text as [first, last]. Blank lines
 * BETWEEN quote lines are part of a run, so it starts and ends on a quote line.
 */
function plainQuoteRuns(lines: string[]): Array<[number, number]> {
  const runs: Array<[number, number]> = [];
  let gapIsBlank = true;
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*&gt;/.test(lines[i])) {
      if (!isBlankLine(lines[i])) gapIsBlank = false;
      continue;
    }
    const last = runs[runs.length - 1];
    if (last && gapIsBlank) last[1] = i;
    else runs.push([i, i]);
    gapIsBlank = true;
  }
  return runs;
}

/** Whether nothing but blank lines or a "-- " signature block follows the run. */
function endsWithQuote(lines: string[], run: [number, number]): boolean {
  let inSignature = false;
  for (let i = run[1] + 1; i < lines.length; i++) {
    if (inSignature || isBlankLine(lines[i])) continue;
    if (!/^--\s*$/.test(lines[i].trim())) return false;
    inSignature = true;
  }
  return true;
}

/**
 * Escaped plain text for a part shown among others in the reader's frame. Its
 * last run of ">" lines is marked, so setupQuoteCollapse folds it as it folds
 * a quote in HTML.
 */
export function markPlainTextQuote(safeHtml: string): string {
  const lines = safeHtml.split(/\r?\n/);
  const run = plainQuoteRuns(lines).pop();
  if (!run) return lines.join('\n');
  const [start, end] = run;
  const before = lines.slice(0, start).map((line) => `${line}\n`).join('');
  return `${before}${ownQuote(lines.slice(start, end + 1).join('\n'), endsWithQuote(lines, run))}${lines.slice(end + 1).join('\n')}`;
}

/**
 * Collapse the trailing ">"-quoted block of a plain-text email.
 *
 * Operates on the ESCAPED html produced by plainTextToSafeHtml (lines are
 * plain text with entities plus <a> tags, still newline-separated), because
 * the plain-text branch renders into the main DOM via dangerouslySetInnerHTML
 * - there is no post-render hook to attach a JS toggle to. Instead the quote
 * run is wrapped in native <details>/<summary>, which toggles without any
 * script and survives sanitizePlainTextRenderedHtml (details/summary are
 * whitelisted there for exactly this markup).
 *
 * Collapsed: the last run of "&gt;"-prefixed lines (interior blank lines
 * included). Left visible: everything before it (reply + attribution line),
 * and a trailing "-- " signature block after it. No-op when real content
 * follows the run (bottom-posted/interleaved reply), when there is no content
 * before it, or when there are no quote lines at all.
 *
 * With `options.always`, text after a run no longer keeps it open: every run
 * that has content before it is folded, each behind a toggle of its own.
 */
export function collapsePlainTextQuotes(
  safeHtml: string,
  labels: QuoteCollapseLabels,
  options: QuoteCollapseOptions = {},
): string {
  const lines = safeHtml.split('\n');
  const runs = plainQuoteRuns(lines);
  if (runs.length === 0) return safeHtml;

  let folded = runs;
  if (!options.always) {
    folded = runs.slice(-1);
    if (!endsWithQuote(lines, folded[0])) return safeHtml;
  }

  // Never collapse the entire message down to just the toggle: a run with
  // nothing before it stays open.
  if (lines.slice(0, folded[0][0]).every(isBlankLine)) folded = folded.slice(1);
  if (folded.length === 0) return safeHtml;

  // Same pill look as the HTML-path toggle button; list-style:none hides the
  // native disclosure triangle.
  const summary =
    `<summary title="${escapeHtml(labels.show)}" style="display:inline-block;` +
    'list-style:none;margin:4px 0;padding:3px 12px;border-radius:999px;' +
    'background:#e3e6ea;color:#3c4043;font-size:11px;line-height:1;' +
    `letter-spacing:2px;cursor:pointer;">•••</summary>`;
  const out: string[] = [];
  let pos = 0;
  for (const [start, end] of folded) {
    out.push(...lines.slice(pos, start), `<details>${summary}${lines.slice(start, end + 1).join('\n')}</details>`);
    pos = end + 1;
  }
  const after = lines.slice(pos).join('\n');
  return out.join('\n') + (after ? '\n' + after : '');
}

// ─── Without the quote (a message saved as a template) ───────

const HEADING_BLOCKS = 'p, div, h1, h2, h3, h4, h5, h6, li, td';
/** A forward's header line, in every language: "---------- Forwarded message ----------". */
const FORWARD_LINE = /^\s*-{3,}\s*[^-\s](?:.*[^-\s])?\s*-{3,}\s*$/;
const MAX_ATTRIBUTION = 500;

/**
 * What introduces the quote right before `marker`, to go with it: an
 * attribution ending with a colon ("On …, X wrote:", "Le … a écrit :") or a
 * forward's header, which starts with a row of dashes in every language.
 * The block when it holds that and nothing else, else the line alone.
 */
function quoteHeading(body: HTMLElement, marker: Element): ChildNode | null {
  let last: Text | null = null;
  for (const node of beside(body, marker, 'before')) {
    if (node.nodeType === Node.TEXT_NODE && isVisible(node)) {
      last = node as Text;
      break;
    }
  }
  if (!last) return null;
  const line = (last.nodeValue || '').trim();
  const candidate = last.parentElement?.closest(HEADING_BLOCKS);
  const block = candidate && candidate !== body && body.contains(candidate) && !candidate.contains(marker) ? candidate : null;
  const blockText = block?.textContent?.trim() ?? '';
  // A forward's header block: its first line, then From, Date, Subject, To.
  if (block && /^-{3,}/.test(blockText) && blockText.length <= 4 * MAX_ATTRIBUTION) return block;
  if (!line.endsWith(':') || line.length > MAX_ATTRIBUTION) return null;
  return block && blockText === line ? block : last;
}

/** Drops blank lines and empty blocks the quote leaves at the end. */
function trimTrailingBlank(body: HTMLElement): void {
  for (let node = body.lastChild; node; node = body.lastChild) {
    if (node.nodeType === Node.TEXT_NODE && !(node.nodeValue || '').trim()) {
      node.remove();
      continue;
    }
    if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as Element;
      if (el.tagName === 'BR' || (!(el.textContent || '').trim() && !el.querySelector('img, table, hr'))) {
        el.remove();
        continue;
      }
    }
    break;
  }
}

/**
 * The HTML of a message without the quoted original the reader folds, nor
 * the attribution or forward header that introduces it. Kept whole when the
 * quote is all there is.
 */
export function stripQuotedHtml(html: string): string {
  if (!html || typeof DOMParser === 'undefined') return html;
  // DOMParser documents are inert: nothing in the mail runs or loads.
  const doc = parseHtmlSafely(`<body>${html}</body>`);
  const quote = findQuote(doc.body);
  if (!quote) return html;
  const heading = quoteHeading(doc.body, quote.marker);
  for (const el of quote.range) el.remove();
  heading?.remove();
  trimTrailingBlank(doc.body);
  return doc.body.textContent?.trim() || doc.body.querySelector('img') ? doc.body.innerHTML : html;
}

const HEADER_LINE = /^\s*\p{L}[\p{L}\p{M} .-]{0,30}:\s*\S/u;

/**
 * Whether the lines from `from` on are a forwarded message's header block
 * (From:, Date:, Subject:… in any language): two header lines with an
 * address among them, or three. A `--- Agenda ---` heading has no such block.
 */
function startsHeaderBlock(lines: string[], from: number): boolean {
  let count = 0;
  let address = false;
  for (let i = from; i < lines.length && HEADER_LINE.test(lines[i]); i++) {
    count++;
    if (lines[i].includes('@')) address = true;
  }
  return count >= 3 || (count >= 2 && address);
}

/**
 * A text message without its quoted original: a forwarded message from its
 * separator line on, or the trailing run of ">" lines with the attribution
 * line before it. A "-- " signature after the quote stays. Kept whole when
 * the quote is all there is.
 */
export function stripPlainTextQuotes(text: string): string {
  if (!text) return text;
  const lines = text.split(/\r?\n/);
  const blank = (l: string) => l.trim() === '';
  // trimEnd, not /\s+$/: the pattern rescans every run of spaces inside.
  const join = (part: string[]) => part.join('\n').trimEnd();

  const forward = lines.findIndex((l, i) => FORWARD_LINE.test(l) && startsHeaderBlock(lines, i + 1));
  if (forward > 0 && lines.slice(0, forward).some((l) => !blank(l))) return join(lines.slice(0, forward));

  const isQuote = (l: string) => /^\s*>/.test(l);
  let end = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (isQuote(lines[i])) { end = i; break; }
  }
  if (end === -1) return text;
  // Only blank lines or a "-- " signature may follow; else the reply is interleaved.
  let inSignature = false;
  for (let i = end + 1; i < lines.length; i++) {
    if (inSignature || blank(lines[i])) continue;
    if (/^--\s*$/.test(lines[i].trim())) { inSignature = true; continue; }
    return text;
  }
  let start = end;
  for (let i = end - 1; i >= 0; i--) {
    if (isQuote(lines[i])) start = i;
    else if (!blank(lines[i])) break;
  }
  let cut = start;
  for (let i = start - 1; i >= 0; i--) {
    if (blank(lines[i])) continue;
    const line = lines[i].trim();
    if (line.endsWith(':') && line.length <= MAX_ATTRIBUTION) cut = i;
    break;
  }
  if (!lines.slice(0, cut).some((l) => !blank(l))) return text;
  const before = join(lines.slice(0, cut));
  const after = join(lines.slice(end + 1)).replace(/^\s*\n/, '');
  return after.trim() ? `${before}\n\n${after}` : before;
}
