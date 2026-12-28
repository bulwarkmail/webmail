import type { Email, EmailBodyPart } from '@/lib/jmap/types';
import { allPartsShown } from '@/lib/all-parts-shown';
import { collectReferencedCids, normalizeCid } from '@/lib/attachment-visibility';
import { bodyPartKind, cidsInHtmlParts, hasSeveralBodyParts, partsInBody, placedPictureCids } from '@/lib/body-parts';
import { parseHtmlSafely, plainTextToSafeHtml } from '@/lib/email-text';
import { escapeHtml } from '@/lib/html-escape';
import { htmlToReadableText } from '@/lib/html-to-readable-text';
import { htmlDeclaredLanguage } from '@/lib/mail-language';
import { hasMeaningfulHtmlBody } from '@/lib/meaningful-html';
import { OWN_GAP, ownPart } from '@/lib/own-body-parts';
import { markPlainTextQuote } from '@/lib/quote-collapse';
import { holdAutoDirections, releaseAutoDirections } from '@/lib/text-direction';

type BodySource = Pick<Email, 'htmlBody' | 'textBody' | 'bodyValues'> & Partial<Pick<Email, 'attachments' | 'bodyStructure'>>;

type Piece =
  | { kind: 'html' | 'text'; part: EmailBodyPart; value: string; closed?: string }
  | { kind: 'picture'; part: EmailBodyPart; cid: string };

/** The body of a message that has several parts to show. */
export interface JoinedBody {
  /** The parts to show as one HTML body, in order; null when they are all plain text. */
  html: string | null;
  /** `html` as the reader shows it: HTML parts right in the body, everything else in elements of the app's own (lib/own-body-parts.ts). */
  readerHtml: string | null;
  /** `html` without the pictures the app placed in it, for a reply's quote; null when plain text is left. */
  htmlWithoutPictures: string | null;
  /** The plain text to show or quote, joined; null when the message has none of its own. */
  text: string | null;
  /** The parts `text` is joined from. */
  texts: string[];
  /** Each part shown as plain text: its own, or its HTML converted. */
  readable: string[];
  /** The HTML parts alone, one after the other as the sender wrote them. */
  ownHtml: string;
  /** The plain-text parts alone, whichever body they are shown in. */
  ownText: string;
  /** A picture is shown at its place in `html`. */
  hasPicture: boolean;
}

/** `cid:` in what is only text, written so that nothing takes it for a reference. */
const noCidReference = (escaped: string) => escaped.replace(/\b(cid):/gi, '$1&#58;');

/** Whether what comes after `markup` stays outside of it. */
function endsWhereItEnds(markup: string): boolean {
  // With a text in it, which would reopen a <b> or an <a> left open.
  // Parsed as it is: `markup` was written from a document whose CSS is bounded already.
  const last = new DOMParser().parseFromString(`${markup}<section title="end">.</section>`, 'text/html').body.lastElementChild;
  return last?.outerHTML === '<section title="end">.</section>';
}

/**
 * One HTML part as markup that ends where it ends: read into a document and
 * written out again, every tag, comment and style in it is closed. What
 * could be read differently the second time goes first: scripts, templates,
 * SVG and MathML, none of which the sanitizer lets through, and <plaintext>,
 * which has no end and becomes the <pre> it looks like. A part that still
 * doesn't hold together is shown as its text.
 */
function closedHtml(html: string): string {
  const doc = parseHtmlSafely(holdAutoDirections(html));
  doc.querySelectorAll('script, template, svg, math').forEach((el) => el.remove());
  for (let el = doc.querySelector('plaintext'); el; el = doc.querySelector('plaintext')) {
    const pre = doc.createElement('pre');
    pre.append(...el.childNodes);
    el.replaceWith(pre);
  }
  const styles = Array.from(doc.head?.querySelectorAll('style') ?? [], (style) => style.outerHTML).join('');
  const markup = styles + (doc.body?.innerHTML ?? '');
  return endsWhereItEnds(markup) ? releaseAutoDirections(markup) : `<div>${textMarkup(htmlToReadableText(html))}</div>`;
}

const textMarkup = (text: string) => noCidReference(plainTextToSafeHtml(text)).replace(/\r?\n/g, '<br>');

function pictureMarkup(piece: Extract<Piece, { kind: 'picture' }>): string {
  const alt = noCidReference(escapeHtml(piece.part.name || ''));
  return `<img src="cid:${escapeHtml(piece.cid)}" alt="${alt}" style="max-width:100%;height:auto">`;
}

/** The parts as one body to quote, forward or edit. */
function joinHtml(pieces: Piece[]): string {
  if (pieces.length === 1 && pieces[0].kind === 'html') return pieces[0].value;
  return pieces.map((piece) => {
    if (piece.kind === 'picture') return `<div>${pictureMarkup(piece)}</div>`;
    if (piece.kind === 'html') return `<div>${piece.closed ??= closedHtml(piece.value)}</div>`;
    return `<div style="white-space:pre-wrap">${textMarkup(piece.value)}</div>`;
  }).join('');
}

/** The parts as the reader's frame shows them. */
function joinForReader(pieces: Piece[]): string {
  if (pieces.length === 1 && pieces[0].kind === 'html') return pieces[0].value;
  const first = pieces.find((piece) => piece.kind === 'html');
  const lang = first?.kind === 'html' ? htmlDeclaredLanguage(first.value) : null;
  const body = pieces.map((piece, i) => {
    if (piece.kind === 'picture') return ownPart(pictureMarkup(piece));
    if (piece.kind === 'html') return `${pieces[i - 1]?.kind === 'html' ? OWN_GAP : ''}${piece.closed ??= closedHtml(piece.value)}`;
    return ownPart(markPlainTextQuote(noCidReference(plainTextToSafeHtml(piece.value))), 'white-space:pre-wrap');
  }).join('');
  return lang ? `<html lang="${escapeHtml(lang)}">${body}</html>` : body;
}

/** Texts one below the other, each starting on a line of its own. */
export function joinTexts(texts: string[]): string {
  // Each text's own end is asked, never the growing result's: reading that
  // writes the whole of it out again, every time.
  let ends = true;
  let joined = '';
  for (const text of texts) {
    joined += ends ? text : `\n${text}`;
    ends = !text || text.endsWith('\n');
  }
  return joined;
}

const textsOf = (pieces: Piece[]) => pieces.flatMap((piece) => (piece.kind === 'text' ? [piece.value] : []));

function joinBody(email: BodySource, all: boolean): JoinedBody | null {
  const values = email.bodyValues ?? {};
  const { html: htmlList, text: textList } = partsInBody(email, all);
  const inHtmlList = new Set(htmlList.map((part) => part.partId));
  const linked = cidsInHtmlParts([...htmlList, ...textList.filter((part) => part.type)], values);
  const pictureCid = placedPictureCids(email.attachments);
  const pieces = (list: EmailBodyPart[], untyped: (part: EmailBodyPart) => 'html' | 'text'): Piece[] =>
    list.flatMap((part): Piece[] => {
      const kind = bodyPartKind(part, untyped(part));
      if (kind === 'other') return [];
      if (kind === 'picture') {
        const cid = pictureCid(part);
        // One the HTML refers to is already at its place.
        return cid && !linked.has(cid) && !(part.cid && linked.has(normalizeCid(part.cid))) ? [{ kind, part, cid }] : [];
      }
      const value = values[part.partId]?.value;
      return value?.trim() ? [{ kind, part, value }] : [];
    });
  const html = pieces(htmlList, () => 'html');
  const text = pieces(textList, (part) => (inHtmlList.has(part.partId) ? 'html' : 'text'));

  // Nothing beyond the parts the lists start with: a message like any other.
  const onlyFirst = (list: Piece[], from: EmailBodyPart[] | undefined) =>
    list.length === 0 || (list.length === 1 && list[0].kind !== 'picture' && list[0].part === from?.[0]);
  if (onlyFirst(html, email.htmlBody) && onlyFirst(text, email.textBody)) return null;

  const isHtml = (piece: Piece) => piece.kind === 'html';
  const isPicture = (piece: Piece) => piece.kind === 'picture';
  const textHasHtml = text.some(isHtml);
  // As for a single part (getRenderableHtmlBody): HTML that is only a bare
  // wrapper gives way to the text next to it, unless a picture would go with it.
  const hasOwnText = !textHasHtml && text.some((piece) => piece.kind === 'text' && !inHtmlList.has(piece.part.partId));
  const bareBesideText = hasOwnText && !html.some((piece) => piece.kind === 'html' && hasMeaningfulHtmlBody(piece.value));
  const bare = bareBesideText && (text.some(isPicture) || !html.some(isPicture));
  const shown = html.some(isHtml) && !bare ? html : text.length > 0 ? text : html;
  const texts = textsOf(text.some((piece) => piece.kind === 'text') ? text : html);
  const ownText = joinTexts(texts);
  const rich = shown.some((piece) => piece.kind !== 'text');
  // Worked out when asked for: the reader needs the one, a reply or forward the others.
  let plainHtml: string | undefined;
  let readerHtml: string | undefined;
  let withoutPictures: string | undefined;
  let readable: string[] | undefined;
  return {
    get html() { return rich ? plainHtml ??= joinHtml(shown) : null; },
    get readerHtml() { return rich ? readerHtml ??= joinForReader(shown) : null; },
    get htmlWithoutPictures() {
      return shown.some(isHtml) && !bareBesideText ? withoutPictures ??= joinHtml(shown.filter((piece) => !isPicture(piece))) : null;
    },
    text: textHasHtml ? null : ownText || null,
    texts: textHasHtml ? [] : texts,
    get readable() {
      return readable ??= !textHasHtml && texts.length > 0 ? texts : shown.flatMap((piece) => {
        if (piece.kind === 'picture') return [];
        return [piece.kind === 'html' ? htmlToReadableText(piece.value) : piece.value];
      });
    },
    ownHtml: html.flatMap((piece) => (piece.kind === 'html' ? [piece.value] : [])).join('\n'),
    ownText,
    hasPicture: shown.some(isPicture),
  };
}

const joinedBodies = new WeakMap<object, { inputs: unknown[]; joined: JoinedBody | null }>();

/**
 * The body to show, quote, forward and print when the message has several
 * parts to show (RFC 8621 section 4.1.4), joined in order: HTML parts as they are,
 * plain text escaped with its line breaks, inline pictures at their place as
 * `cid:` references. Null for every other message, whose one part (or text
 * and HTML alternative) the callers read as it is. Of a message only partly
 * covered by its signature it is the signed text, or all of it once the user
 * asked for that (allPartsShown).
 *
 * The result is mail content like the parts themselves: it goes through the
 * sanitizer before it is shown.
 */
export function joinedBody(email: BodySource): JoinedBody | null {
  const { bodyValues } = email;
  if (!bodyValues || !hasSeveralBodyParts(email)) return null;
  // The reader, its attachment list and the reply ask for the same body.
  const all = allPartsShown(email);
  const inputs = [all, email.htmlBody, email.textBody, email.attachments, email.bodyStructure,
    ...[...(email.htmlBody ?? []), ...(email.textBody ?? [])].map((part) => bodyValues[part.partId]?.value)];
  const known = joinedBodies.get(bodyValues);
  if (known && known.inputs.length === inputs.length && known.inputs.every((input, i) => input === inputs[i])) return known.joined;
  const joined = joinBody(email, all);
  joinedBodies.set(bodyValues, { inputs, joined });
  return joined;
}

/**
 * Pick the HTML body an email should be rendered from, or null when it should be
 * rendered as plain text instead. Shared by the desktop viewer and the mobile
 * thread view so the two cannot drift apart again (#489: the thread view was
 * missing the part-type guard and rendered plain-text-only mail as HTML,
 * collapsing every line break).
 */
export function getRenderableHtmlBody(email: BodySource): string | null {
  const joined = joinedBody(email);
  if (joined) return joined.readerHtml;

  const htmlPart = email.htmlBody?.[0];
  if (!htmlPart?.partId || !email.bodyValues?.[htmlPart.partId]) return null;

  const htmlContent = email.bodyValues[htmlPart.partId].value;
  if (!htmlContent) return null;

  // Per RFC 8621, a single-part email exposes the same part in both htmlBody and
  // textBody. That shared part may actually be text/plain (plain-text-only mail);
  // rendering it as HTML collapses newlines and skips linkification, so route by
  // the part's media type rather than by which list it appears in.
  if (htmlPart.type && htmlPart.type.toLowerCase() !== 'text/html') return null;

  // Prefer textBody when the HTML is an auto-generated minimal wrapper (no rich
  // formatting). Server-generated HTML from text/plain emails often lacks <br>
  // tags, which would collapse newlines just the same.
  const textPartId = email.textBody?.[0]?.partId;
  const hasDistinctTextBody =
    !!textPartId && textPartId !== htmlPart.partId && !!email.bodyValues[textPartId];
  if (hasDistinctTextBody && !hasMeaningfulHtmlBody(htmlContent)) return null;

  return htmlContent;
}

/**
 * The message's own plain text, optionally excluding a single part also listed
 * in htmlBody. Null when it has none: its HTML has to be converted then.
 */
export function getPlainTextBody(email: BodySource, distinctFromHtml = false): string | null {
  const joined = joinedBody(email);
  if (joined) return joined.text;
  const part = email.textBody?.[0];
  if (!part?.partId || (part.type || 'text/plain').toLowerCase() !== 'text/plain') return null;
  if (distinctFromHtml && part.partId === email.htmlBody?.[0]?.partId) return null;
  return email.bodyValues?.[part.partId]?.value ?? null;
}

/** What the reader shows of a message without a renderable HTML body; null when it has no text part. */
export function getShownText(email: BodySource): string | null {
  const joined = joinedBody(email);
  if (joined) return joined.text;
  const partId = email.textBody?.[0]?.partId;
  return (partId && email.bodyValues?.[partId]?.value) ?? null;
}

/**
 * The plain-text body of a draft being re-opened, taken from the parts the
 * server lists as the body and from nothing else.
 *
 * `bodyValues` is keyed by part id, and `getEmail` asks for
 * `fetchAllBodyValues`, which per RFC 8621 § 4.1.4 covers every `text/*`
 * part of the message - attachments included. Joining all of them put the
 * contents of an attached .csv or .txt into the composer as the message
 * text: a draft carrying only attachments and no body re-opened showing an
 * attachment's contents as what you had written, and saving or sending it
 * then made that the actual message.
 */
export function getDraftTextBody(
  email: Pick<Email, 'textBody' | 'bodyValues'>
): string {
  return (email.textBody ?? [])
    .map(part => (part.partId ? email.bodyValues?.[part.partId]?.value : undefined))
    .filter((value): value is string => !!value)
    .join('\n');
}

/**
 * The body a re-opened draft seeds the composer with, and the format to open
 * it in. Shared by the classic and the Pro "Edit draft" so both re-open a
 * draft the way it was written: a text-only draft used to land raw in the
 * rich-text editor (newlines collapsed) and an HTML draft raw in the
 * plain-text textarea. An empty draft leaves the format to the setting
 * (#1022).
 */
export function getDraftComposerBody(email: BodySource): { body: string; bodyText: string; plainTextMode: boolean | undefined } {
  // Only the parts the server lists as the body: bodyValues also carries
  // every text/* ATTACHMENT, which used to be joined in as the message.
  const bodyText = getDraftTextBody(email);
  // A plain-text-only draft lists its text/plain part under htmlBody
  // (RFC 8621 § 4.1.4 fallback) - only treat it as HTML when it really is.
  // One with pictures between text stays plain text, the pictures its attachments.
  const joined = joinedBody(email);
  if (joined) {
    const html = joined.ownHtml ? joined.html : null;
    return { body: html ?? bodyText, bodyText, plainTextMode: html !== null ? false : bodyText ? true : undefined };
  }
  const htmlPart = email.htmlBody?.[0];
  const htmlBody = htmlPart?.partId
    && (!htmlPart.type || htmlPart.type.toLowerCase() === 'text/html')
    && email.bodyValues?.[htmlPart.partId]
    ? email.bodyValues[htmlPart.partId].value
    : undefined;
  return {
    body: htmlBody || bodyText,
    bodyText,
    plainTextMode: htmlBody != null ? false : bodyText ? true : undefined,
  };
}

/**
 * The Content-IDs the body the reader shows refers to; null while that isn't
 * known, because the body isn't loaded or is cut off.
 */
export function bodyCids(email: BodySource): ReadonlySet<string> | null {
  const values = Object.values(email.bodyValues ?? {});
  if (values.length === 0 || values.some((value) => value.isTruncated)) return null;
  return collectReferencedCids(getRenderableHtmlBody(email));
}
