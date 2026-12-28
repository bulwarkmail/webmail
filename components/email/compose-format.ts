import { hasSignature, withSignatureContent } from "@/lib/compose/signature-content";
import { parseHtmlSafely } from "@/lib/email-text";
import { htmlToPlainText } from "@/lib/html-to-text";
import { extractUserAuthoredText } from "@/lib/email-composer-utils";
import { plainTextToComposerBody } from "@/lib/text-to-paragraph-html";
import { isPlainQuoteLine } from "@/lib/compose/plain-quote";
import {
  appendPlainTextSignature,
  getPlainTextSignature,
  plainTextBodyHasSignature,
  plainTextBodyWithoutSignature,
  signatureHtmlSource,
} from "@/lib/signature-utils";
import { wantsSignatureSeparator } from "@/lib/signature-delimiter";
import { buildSignatureBlock, SIGNATURE_RANGE_MARKER } from "@/components/email/signature-markers";
import { FILE_LINKS_MARKER, fileLinksAsText } from "@/lib/compose/file-links";

/**
 * A generated RFC 3676 separator is a line of the signature, not a
 * paragraph of its own. Convert each side with normal paragraph spacing
 * so a "-- " typed by the author, or in a quote, is left alone.
 */
export function composerTextPart(body: string, imageAlt?: (alt: string) => string): string {
  const html = fileLinksAsText(body);
  const convert = (value: string) => htmlToPlainText(value, { paragraphSpacing: true, mailMarkup: true, imageAlt });
  if (!html.includes(SIGNATURE_RANGE_MARKER)) return convert(html);
  const template = document.createElement('template');
  template.innerHTML = html;
  const separator = Array.from(template.content.children).find(node =>
    node.getAttribute(SIGNATURE_RANGE_MARKER) === 'separator' && node.textContent?.trim() === '--');
  if (!separator) return convert(html);
  const head = document.createElement('template');
  while (template.content.firstChild !== separator) head.content.append(template.content.firstChild!);
  separator.remove();
  // Everything under "-- " counts as the signature, so the files the message
  // links to go above it.
  head.content.append(...Array.from(template.content.children).filter(node => node.hasAttribute(FILE_LINKS_MARKER)));
  const before = convert(head.innerHTML);
  const signature = convert(template.innerHTML);
  if (!signature) return convert(html);
  return `${before ? before + '\n\n' : ''}-- \n${signature}`;
}

/**
 * Helpers for the composer's per-message HTML <-> plain-text switch (#1022).
 *
 * Both directions preserve the one invariant the send and draft-save paths
 * rely on: whether the body *carries* the signature. An HTML body carries it
 * as a marker-bracketed range (`containsEmbeddedSignature`), a plain-text
 * body by ending with the signature text (`plainTextBodyHasSignature`). The
 * converters strip the signature in the source format and re-append it in
 * the target format, so a switch never produces a doubled or lost signature.
 */

export type SignatureIdentityLike = {
  htmlSignature?: string;
  textSignature?: string;
} | null | undefined;

// Render the embedded signature. Bracketed with `data-signature-block` marker
// paragraphs so we can swap the inner content when the user switches identity
// without losing the surrounding draft or quoted message. The markers are
// preserved through TipTap by the StyledParagraph extension. The HTML
// signature itself is wrapped in a SignatureBlock atom node so its inline
// styling survives the editor (see signature-block.ts) instead of being
// flattened by the schema.
export function buildEmbeddedSignatureHtml(
  identity: SignatureIdentityLike,
  options: { embed: boolean; separator: boolean }
): string {
  if (!options.embed) return '';
  const source = signatureHtmlSource(withSignatureContent(identity));
  if (!source) return '';
  const startMarker = wantsSignatureSeparator(options.separator, identity)
    ? `<p ${SIGNATURE_RANGE_MARKER}="separator">-- </p>`
    : `<p ${SIGNATURE_RANGE_MARKER}="start"></p>`;
  const endMarker = `<p ${SIGNATURE_RANGE_MARKER}="end"></p>`;
  const content = source.kind === 'html' ? buildSignatureBlock(source.html) : `<p>${source.html}</p>`;
  return `${startMarker}${content}${endMarker}`;
}

const QUOTE_HEADER = '[data-reply-quote-start], [data-forward-header]';
/** Where the quoted original starts in a body, for blocks that go above it. */
export const QUOTE_START = `${QUOTE_HEADER}, [data-quoted-html]`;

function isQuoteBoundary(node: Node | null): boolean {
  if (!node || node.nodeType !== 1) return false;
  const el = node as Element;
  return el.tagName === 'BLOCKQUOTE' || el.hasAttribute('data-quoted-html') || isFileLinks(el);
}

const isFileLinks = (node: Element) => node.hasAttribute(FILE_LINKS_MARKER);

/**
 * Remove the embedded signature range [start/separator marker … end marker]
 * from a parsed body. Without an end marker the removal stops before the next
 * quote boundary (a legacy <blockquote> or the QuotedHtml island) or the block
 * of linked files, so it never eats into what follows. Returns the removed nodes' former position so
 * a caller can splice a replacement in, or null when the body has no range.
 */
export function removeSignatureRange(
  doc: Document,
): { parent: Node; insertBefore: Node | null } | null {
  const startEl = doc.querySelector(
    `[${SIGNATURE_RANGE_MARKER}="separator"], [${SIGNATURE_RANGE_MARKER}="start"]`
  );
  if (!startEl) return null;
  const parent = startEl.parentNode;
  if (!parent) return null;
  const endEl = doc.querySelector(`[${SIGNATURE_RANGE_MARKER}="end"]`);
  const removeUntil = endEl && endEl.parentNode === parent ? endEl : null;

  const toRemove: Node[] = [];
  let cursor: Node | null = startEl;
  while (cursor) {
    toRemove.push(cursor);
    if (cursor === removeUntil) break;
    const next: Node | null = cursor.nextSibling;
    if (!removeUntil && isQuoteBoundary(next)) break;
    cursor = next;
  }
  let insertBefore = toRemove[toRemove.length - 1]?.nextSibling ?? null;
  toRemove.forEach((node) => parent.removeChild(node));
  // The end marker is the empty line under the signature, so a click below
  // the signature puts the caret there. Text typed into it is the user's,
  // not part of the signature: keep it as an ordinary paragraph after it.
  if (removeUntil && removeUntil.textContent?.trim()) {
    const kept = removeUntil.cloneNode(true) as Element;
    kept.removeAttribute(SIGNATURE_RANGE_MARKER);
    parent.insertBefore(kept, insertBefore);
    insertBefore = kept;
  }
  return { parent, insertBefore };
}

/**
 * The HTML body with its embedded signature range removed, plus whether one
 * was there. A bare signature atom without range markers (a body whose marker
 * paragraphs were dropped) is left in place - it has no defined extent.
 */
export function stripEmbeddedSignature(html: string): { html: string; hadSignature: boolean } {
  if (!html.includes(SIGNATURE_RANGE_MARKER)) return { html, hadSignature: false };
  const doc = parseHtmlSafely(html);
  const removed = removeSignatureRange(doc);
  if (!removed) return { html, hadSignature: false };
  return { html: doc.body.innerHTML, hadSignature: true };
}

/**
 * The HTML body with its embedded signature swapped for `signatureHtml` (from
 * buildEmbeddedSignatureHtml; empty for an identity without a signature).
 * The new signature goes where the old one was. A body without one - the
 * previous identity had none - gets it where getInitialBody would have put
 * it: above the quote header of a reply or forward (`quoteHeader`, the
 * header's first line, e.g. "On ... wrote:"), else before the quote, else at
 * the end; and above the files the message links to.
 */
export function replaceEmbeddedSignature(
  html: string,
  signatureHtml: string,
  options: { quoteHeader?: string } = {},
): string {
  const doc = parseHtmlSafely(html);
  let removed = removeSignatureRange(doc);
  if (!removed) {
    if (!signatureHtml) return html;
    const children = Array.from(doc.body.childNodes);
    const header = options.quoteHeader
      ? children.find((node) => node.textContent?.includes(options.quoteHeader!))
      : undefined;
    const blocks = Array.from(doc.body.children);
    const quote = blocks.find(isFileLinks) ?? blocks.find(node => node.matches(QUOTE_HEADER))
      ?? header ?? children.find(isQuoteBoundary) ?? null;
    // With no line above it, the signature would open the body and leave no
    // place to type (#1503). Put an empty one first, as getInitialBody does,
    // and keep the bare line breaks for the gap down to the quote.
    const above = quote ? children.slice(0, children.indexOf(quote)) : children;
    const hasLineAbove = above.some((node) => node.nodeType === 1
      ? (node as Element).tagName !== 'BR'
      : !!node.textContent?.trim());
    if (!hasLineAbove) {
      removed = { parent: doc.body, insertBefore: above[0] ?? quote };
      signatureHtml = `<p></p>${signatureHtml}`;
    } else {
      removed = { parent: doc.body, insertBefore: quote };
    }
  }
  const host = doc.createElement('div');
  host.innerHTML = signatureHtml;
  Array.from(host.childNodes).forEach((node) =>
    removed.parent.insertBefore(node, removed.insertBefore)
  );
  return doc.body.innerHTML;
}

/**
 * The plain-text body with the previous identity's trailing signature swapped
 * for the next one's. A body that doesn't end with the previous signature was
 * edited there (or never had one) and is only given the new signature when
 * the previous identity had none.
 */
export function replacePlainTextSignature(
  body: string,
  previous: SignatureIdentityLike,
  next: SignatureIdentityLike,
  options: { separator: boolean; atEnd?: boolean },
): string {
  // Known not to end with the composer's signature: the same closing at the
  // end of a forwarded mail stays.
  const hadSignature = options.atEnd !== false && plainTextBodyHasSignature(body, previous);
  if (!hadSignature && hasSignature(previous)) return body;
  const bare = hadSignature ? plainTextBodyWithoutSignature(body, previous) : body;
  return appendPlainTextSignature(bare, next, options);
}

/**
 * replacePlainTextSignature for a plain-text reply or forward with the
 * signature above the quote: the signature ends the part before the quote
 * header (`quoteHeader`, its first line). A body whose header can't be found
 * is returned unchanged, unless the signature ends it.
 */
export function replacePlainTextSignatureAboveQuote(
  body: string,
  quoteHeader: string,
  previous: SignatureIdentityLike,
  next: SignatureIdentityLike,
  options: { separator: boolean; quote?: ConvertedQuote; atEnd?: boolean },
): string {
  const at = plainQuoteStart(body, quoteHeader, options.quote);
  // With the quote gone, a signature that ends the message is still the one to swap.
  if (at < 0) return options.atEnd !== false && plainTextBodyHasSignature(body, previous) ? replacePlainTextSignature(body, previous, next, options) : body;
  const head = body.slice(0, at).replace(/\n+$/, '');
  // The part above the quote ends where the user's text does.
  return `${replacePlainTextSignature(head, previous, next, { ...options, atEnd: undefined })}\n\n${body.slice(at)}`;
}

/**
 * The HTML body with the signature put in by hand (Signature in the
 * composer's bar), where the signature setting would have put it: above the
 * quote, or at the end of the message. A body that already has one gets it
 * replaced where it is.
 */
export function insertEmbeddedSignature(
  html: string,
  signatureHtml: string,
  options: { position: 'above_quote' | 'below_quote'; quoteHeader?: string },
): string {
  if (!signatureHtml) return html;
  const doc = parseHtmlSafely(html);
  if (options.position === 'above_quote' || doc.body.querySelector(`[${SIGNATURE_RANGE_MARKER}]`)) {
    return replaceEmbeddedSignature(html, signatureHtml, { quoteHeader: options.quoteHeader });
  }
  // An empty body keeps a line to type on above the signature (#1503).
  const hasLine = Array.from(doc.body.childNodes).some((node) => node.nodeType === 1
    ? (node as Element).tagName !== 'BR'
    : !!node.textContent?.trim());
  return `${hasLine ? doc.body.innerHTML : '<p></p>'}${signatureHtml}`;
}

/** The part of a plain-text reply or forward above its quote header. */
function plainTextHeadAboveQuote(body: string, quoteHeader: string, quote?: ConvertedQuote): string | null {
  const at = plainQuoteStart(body, quoteHeader, quote);
  return at < 0 ? null : body.slice(0, at).replace(/\n+$/, '');
}

/**
 * Whether the signature's lines are in what the user wrote, one after the
 * other, with or without the composer's marking: not in the mail quoted or
 * forwarded below, which is often the user's own and ends with the same
 * closing.
 */
export function plainTextHasSignatureLines(
  provided: string, identity: SignatureIdentityLike, plainTextMode: boolean, forwardedSeparator: string | undefined,
): boolean {
  const lines = (value: string) => value.split('\n').map(line => line.trim()).filter(Boolean);
  const signature = lines(getPlainTextSignature(identity));
  if (!signature.length) return false;
  const body = lines(extractUserAuthoredText(provided, { plainTextMode, forwardedSeparator }));
  for (let start = 0; start + signature.length <= body.length; start++) {
    if (signature.every((line, i) => body[start + i] === line)) return true;
  }
  return false;
}

/**
 * Where the composer's own signature is in a plain-text body: `atEnd` true
 * when the composer put it at the end, false when it knows it didn't (a
 * forward or reply it built, a draft saved so), undefined when nothing says
 * (a draft of another client): then a body ending with the signature has it.
 */
export interface PlainSignatureEnd {
  atEnd?: boolean;
  /** The "Forwarded message" line in the UI language, where the user's text ends. */
  forwardedSeparator?: string;
}

/**
 * Whether a plain-text compose body carries the signature: at its end, or at
 * the end of the part above the quote header of a reply or forward. With the
 * end known not to be the composer's, in what the user wrote (#2130).
 */
export function plainComposeBodyHasSignature(
  body: string,
  identity: SignatureIdentityLike,
  quoteHeader = '',
  quote?: ConvertedQuote,
  end: PlainSignatureEnd = {},
): boolean {
  if (end.atEnd !== false && plainTextBodyHasSignature(body, identity)) return true;
  const head = plainTextHeadAboveQuote(body, quoteHeader, quote);
  if (head !== null && plainTextBodyHasSignature(head, identity)) return true;
  return end.atEnd === false && plainTextHasSignatureLines(body, identity, true, end.forwardedSeparator);
}

/** Whether insertPlainTextSignature puts the signature at the end of `body`. */
export function plainSignatureGoesAtEnd(
  body: string,
  options: { position: 'above_quote' | 'below_quote'; quoteHeader?: string; quote?: ConvertedQuote },
): boolean {
  return !(options.position === 'above_quote' && plainTextHeadAboveQuote(body, options.quoteHeader ?? '', options.quote) !== null);
}

/**
 * insertEmbeddedSignature for a plain-text body: above the quote header when
 * the signature goes there and the header is found, else at the end.
 */
export function insertPlainTextSignature(
  body: string,
  identity: SignatureIdentityLike,
  options: { separator: boolean; position: 'above_quote' | 'below_quote'; quoteHeader?: string; quote?: ConvertedQuote } & PlainSignatureEnd,
): string {
  if (plainComposeBodyHasSignature(body, identity, options.quoteHeader, options.quote, options)) return body;
  if (options.position === 'above_quote' && plainTextHeadAboveQuote(body, options.quoteHeader ?? '', options.quote) !== null) {
    return replacePlainTextSignatureAboveQuote(body, options.quoteHeader!, null, identity, options);
  }
  return appendPlainTextSignature(body.replace(/\n+$/, ''), identity, options);
}

/**
 * Convert the rich-text editor's body to a plain-text body. Formatting is
 * dropped (that is the point of plain text); an embedded signature comes back
 * as the identity's plain-text signature so the body still "carries" it.
 * The quote keeps its "> " lines and lists their markers, as in the text part
 * the send path builds: the attachment reminder and plugin edits find the
 * quote by them.
 */
export function htmlComposeBodyToPlainText(
  html: string,
  identity: SignatureIdentityLike,
  options: { separator: boolean; imageAlt?: (alt: string) => string },
): string {
  const stripped = stripEmbeddedSignature(fileLinksAsText(html));
  const text = htmlToPlainText(stripped.html, { paragraphSpacing: true, mailMarkup: true, imageAlt: options.imageAlt });
  if (!stripped.hadSignature) return text;
  return appendPlainTextSignature(text, identity, { separator: options.separator });
}

export interface ConvertedQuote {
  header: string;
  text: string;
  html: string;
}

// The author's text can include a copy of the header, and the quoted
// message can contain nested forwards. Only the marked DOM boundary
// identifies which text may be replaced by the original HTML (#2094).
export function htmlReplyToPlainText(
  html: string,
  identity: SignatureIdentityLike,
  options: { separator: boolean; imageAlt?: (alt: string) => string },
): { text: string; quote?: ConvertedQuote } {
  const body = document.createElement('template');
  body.innerHTML = html;
  const markers = Array.from(body.content.children).filter(node => node.matches(QUOTE_HEADER));
  if (markers.length !== 1) return { text: composerTextPart(html, options.imageAlt) };

  const head = document.createElement('template');
  while (body.content.firstChild !== markers[0]) head.content.append(body.content.firstChild!);
  const intro = htmlComposeBodyToPlainText(head.innerHTML, identity, options);
  const text = htmlToPlainText(body.innerHTML, { paragraphSpacing: true, mailMarkup: true, imageAlt: options.imageAlt });
  if (!text) return { text: intro };
  const quote = { html: body.innerHTML, text, header: text.split('\n')[0] };
  return { text: intro ? intro + '\n\n' + text : text, quote };
}

function plainQuoteStart(body: string, header?: string, quote?: ConvertedQuote): number {
  if (quote && body.endsWith(quote.text)) {
    const at = body.length - quote.text.length;
    if (at === 0 || body[at - 1] === '\n') return at;
  }
  // An edited quote or a plain-text original has no exact HTML equivalent.
  // Leave repeated lines alone instead of guessing which one starts the quote.
  if (!header) return -1;
  let at = -1;
  let offset = 0;
  for (const line of body.split('\n')) {
    if (line === header) {
      if (at !== -1) return -1;
      at = offset;
    }
    offset += line.length + 1;
  }
  // The quote this composer converted is gone, its header with it: a copy of
  // the header left in the author's text is no quote.
  // An edited quote still has some of its lines after the header.
  const quoted = quote?.text.split('\n').slice(1).filter(line => line.trim()) ?? [];
  if (at >= 0 && quoted.length) {
    const after = new Set(body.slice(at).split('\n').slice(1));
    if (!quoted.some(line => after.has(line))) return -1;
  }
  return at;
}

// Plain text to editor HTML, with runs of "> " lines as a <blockquote> (one
// level per ">"), so a quote stays a quote in the rich editor. Inside a
// quote every ">" is one more level: ">>text" is text two levels down.
function plainTextWithQuotesToHtml(text: string, nested = false): string {
  const isQuote = nested ? (line: string) => line.startsWith('>') : isPlainQuoteLine;
  const lines = text.replace(/\r\n?/g, '\n').split('\n');
  if (!lines.some(isQuote)) return plainTextToComposerBody(text);
  const parts: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const quoted = isQuote(lines[i]);
    const run: string[] = [];
    while (i < lines.length && isQuote(lines[i]) === quoted) run.push(lines[i++]);
    if (quoted) {
      parts.push(`<blockquote>${plainTextWithQuotesToHtml(run.map((line) => line.replace(/^> ?/, '')).join('\n'), true) || '<p></p>'}</blockquote>`);
    } else {
      parts.push(plainTextToComposerBody(run.join('\n').replace(/^\n+|\n+$/g, '')));
    }
  }
  return parts.join('');
}

/**
 * Convert a plain-text body to editor HTML: paragraphs per blank line, <br>
 * per newline, "> " lines as a quote. A trailing plain-text signature is
 * swapped for the embedded (marker-bracketed) HTML signature so identity
 * switches and the send path keep working as in a body that started out as
 * HTML.
 */
export function plainComposeBodyToHtml(
  text: string,
  identity: SignatureIdentityLike,
  options: { separator: boolean; quoteHeader?: string; quote?: ConvertedQuote; forward?: boolean },
): string {
  const { quoteHeader, quote } = options;
  const at = plainQuoteStart(text, quoteHeader, quote);
  if (at >= 0) {
    const head = text.slice(0, at).replace(/\n+$/, '');
    const tail = text.slice(at);
    const before = plainComposeBodyToHtml(head, identity, { separator: options.separator });
    if (quote && tail === quote.text) return before + quote.html;
    // A reply begun in plain text, or a quote edited there. Mark only
    // the header; the fold plugin requires its quote immediately after it.
    const marker = options.forward ? 'data-forward-header' : 'data-reply-quote-start';
    const quoted = plainTextWithQuotesToHtml(tail).replace(/^<p>/, `<p ${marker}="true">`);
    return before + quoted;
  }
  const hadSignature = plainTextBodyHasSignature(text, identity);
  const userText = hadSignature ? plainTextBodyWithoutSignature(text, identity) : text;
  const html = plainTextWithQuotesToHtml(userText);
  if (!hadSignature) return html;
  const embedded = buildEmbeddedSignatureHtml(identity, { embed: true, separator: options.separator });
  return `${html || '<p></p>'}${embedded}`;
}
