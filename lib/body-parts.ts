import { collectReferencedCids, normalizeCid } from '@/lib/attachment-visibility';
import type { JmapEmailBodyPart } from '@/lib/jmap/core/mail';
import type { Attachment, EmailBodyPart } from '@/lib/jmap/types';

/**
 * The parts a message's body consists of. JMAP (RFC 8621 section 4.1.4) puts
 * every part to be shown, in order, into `textBody` and `htmlBody`: text, an
 * inline picture and more text as Apple Mail writes them, or the footer a
 * mailing list adds as a part of its own.
 */
export interface BodyLists {
  textBody?: EmailBodyPart[] | null;
  htmlBody?: EmailBodyPart[] | null;
  attachments?: Attachment[] | null;
  bodyValues?: Record<string, { value?: string; isTruncated?: boolean }> | null;
  bodyStructure?: JmapEmailBodyPart | null;
}

export type BodyPartKind = 'html' | 'text' | 'picture' | 'other';

/** `untyped` is what a part without a type counts as: the kind of the list it is in. */
export function bodyPartKind(part: EmailBodyPart, untyped: 'html' | 'text'): BodyPartKind {
  const type = (part.type || '').toLowerCase();
  if (!type) return untyped;
  if (type === 'text/html') return 'html';
  if (type === 'text/plain') return 'text';
  return type.startsWith('image/') ? 'picture' : 'other';
}

/** False for nearly every message: one part, or one text and one HTML part as alternatives. */
export function hasSeveralBodyParts(email: BodyLists): boolean {
  return (email.htmlBody?.length ?? 0) > 1 || (email.textBody?.length ?? 0) > 1;
}

/** Picture types every browser draws. Others (HEIC, TIFF, SVG) stay files to open. */
const DRAWN_PICTURES = new Set(['image/png', 'image/jpeg', 'image/jpg', 'image/pjpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']);
/** Bigger pictures aren't loaded on their own, as with the thumbnails of attachments. */
const MAX_PICTURE_BYTES = 10_000_000;
/** A Content-ID that reads the same in a `cid:` reference, whatever writes or parses it. */
const PLAIN_CID = /^[\w.@+$=-]+$/;

/** Whether the body can show this picture part at its place. */
export function canStandInBody(part: EmailBodyPart): boolean {
  return !!part.blobId && DRAWN_PICTURES.has((part.type || '').toLowerCase()) && (part.size ?? 0) <= MAX_PICTURE_BYTES;
}

const partKey = (part: { partId?: string | null; blobId?: string | null }) => part.partId || part.blobId;

/** Looks up the Content-ID the body shows a picture part under; null when it can't show it. */
export function placedPictureCids(attachments: readonly Attachment[] | null | undefined): (part: EmailBodyPart) => string | null {
  const cids = new Map((attachments ?? []).map((att) => [partKey(att), att.cid ? normalizeCid(att.cid) : '']));
  return (part) => {
    const cid = canStandInBody(part) ? cids.get(partKey(part)) ?? '' : '';
    return PLAIN_CID.test(cid) ? cid : null;
  };
}

/** `part`'s own Content-ID where it is plain and no other part's, else one made from its part id. */
export function cidForPlacing(part: EmailBodyPart, isTaken: (cid: string) => boolean): string {
  const own = part.cid ? normalizeCid(part.cid) : '';
  if (PLAIN_CID.test(own) && !isTaken(own)) return own;
  const base = `body-part-${(partKey(part) || '').replace(/[^\w-]/g, '-')}`;
  let cid = base;
  for (let n = 2; isTaken(cid); n++) cid = `${base}-${n}`;
  return cid;
}

/**
 * How many multipart/signed the message holds, and which of them covers a
 * part. A signature covers what the first part under it holds.
 */
function signedParts(structure: JmapEmailBodyPart | null | undefined): { count: number; signatureOf: Map<string, number> } {
  const signatureOf = new Map<string, number>();
  let count = 0;
  const collect = (part: JmapEmailBodyPart) => {
    if (part.partId) signatureOf.set(part.partId, count);
    part.subParts?.forEach(collect);
  };
  const walk = (part: JmapEmailBodyPart) => {
    if ((part.type || '').toLowerCase() === 'multipart/signed') {
      count++;
      if (part.subParts?.[0]) collect(part.subParts[0]);
      return;
    }
    part.subParts?.forEach(walk);
  };
  if (structure) walk(structure);
  return { count, signatureOf };
}

export interface PartsInBody {
  html: EmailBodyPart[];
  text: EmailBodyPart[];
  /** Listed as body, but not to be shown in one piece with the rest. */
  apart: EmailBodyPart[];
}

const isText = (part: EmailBodyPart) => ['html', 'text'].includes(bodyPartKind(part, 'text'));
/** Text that isn't blank; one the server sent no value for may well be. */
const hasText = (part: EmailBodyPart, values: BodyLists['bodyValues']) => isText(part) && values?.[part.partId]?.value?.trim() !== '';

/** Whether the body leaves out text that its signature doesn't cover. */
export function leavesTextOut(email: BodyLists): boolean {
  return partsInBody(email).apart.some((part) => hasText(part, email.bodyValues));
}

/**
 * Whether a signed message has a version of its text the signature doesn't
 * cover: of text and HTML as alternatives, only one signed. There is nothing
 * to leave out or to add then, only to say.
 */
export function hasUnsignedVersion(email: BodyLists): boolean {
  if (hasSeveralBodyParts(email)) return false;
  const { count, signatureOf } = signedParts(email.bodyStructure);
  return count > 0 && [...(email.htmlBody ?? []), ...(email.textBody ?? [])]
    .some((part) => hasText(part, email.bodyValues) && !signatureOf.has(part.partId));
}

/**
 * The body lists without the parts that must not run together with the rest.
 * Where a signature covers only some of the parts (a mailing list adds its
 * footer around a signed message, or a line above it), text outside it must
 * not look like signed text, nor the other way round: the body is then the
 * signed text. Without any, it is what no signature covers. The reader says
 * when text was left out, and `all` puts every part in, once the user asks.
 */
export function partsInBody(email: BodyLists, all = false): PartsInBody {
  const html = email.htmlBody ?? [];
  const text = email.textBody ?? [];
  if (all || !hasSeveralBodyParts(email)) return { html, text, apart: [] };
  const { count, signatureOf } = signedParts(email.bodyStructure);
  if (count === 0) return { html, text, apart: [] };
  const side = signatureOf.get([...html, ...text].find((part) => signatureOf.has(part.partId) && hasText(part, email.bodyValues))?.partId ?? '');
  const together = (part: EmailBodyPart) => signatureOf.get(part.partId) === side;
  return {
    html: html.filter(together),
    text: text.filter(together),
    // Of text and HTML as alternatives, the HTML, unless that is blank.
    apart: [...html, ...(html.some((part) => hasText(part, email.bodyValues) && !together(part)) ? text.filter((part) => !isText(part)) : text)]
      .filter((part) => !together(part)),
  };
}

/** Content-IDs the HTML among `parts` refers to. */
export function cidsInHtmlParts(parts: readonly EmailBodyPart[], values: BodyLists['bodyValues']): ReadonlySet<string> {
  const cids = new Set<string>();
  for (const part of parts) {
    if (bodyPartKind(part, 'html') !== 'html') continue;
    collectReferencedCids(values?.[part.partId]?.value).forEach((cid) => cids.add(cid));
  }
  return cids;
}

/** Whether the text the body shows, or can show on request, is there and whole. An attached text file cut short doesn't count. */
export function bodyTextState(email: BodyLists): { truncated: boolean; missing: boolean; cutText: string | null } {
  const { html, text } = partsInBody(email, true);
  const parts = [...html.map((part) => ({ part, kind: bodyPartKind(part, 'html') })), ...text.map((part) => ({ part, kind: bodyPartKind(part, 'text') }))]
    .filter(({ part, kind }) => !!part.partId && (kind === 'html' || kind === 'text'));
  const cut = parts.map(({ part }) => email.bodyValues?.[part.partId]).find((value) => value?.isTruncated);
  return {
    truncated: !!cut,
    /** What there is of the first text cut short. */
    cutText: cut ? cut.value ?? '' : null,
    missing: parts.some(({ part }) => !email.bodyValues?.[part.partId]),
  };
}
