import { normalizeCid } from '@/lib/attachment-visibility';
import { bodyPartKind, canStandInBody, cidForPlacing, cidsInHtmlParts, hasSeveralBodyParts, partsInBody, type BodyLists } from '@/lib/body-parts';
import type { Attachment, EmailBodyPart } from './types';

const INLINE_MEDIA = /^(image|audio|video)\//i;

/**
 * Whether only the HTML can say what a picture of the body is: a file, or
 * part of the text by its Content-ID. False once the text is loaded.
 */
export function needsHtmlForPictures(email: BodyLists): boolean {
  if (email.bodyValues || !hasSeveralBodyParts(email)) return false;
  const parts = [...(email.htmlBody ?? []), ...(email.textBody ?? [])];
  return parts.some((part) => !!part.cid && /^image\//i.test(part.type || '')) && parts.some((part) => bodyPartKind(part, 'html') === 'html');
}

/**
 * Lists inline images, audio and video from the body as attachments.
 *
 * Apple Mail sends a picture as an inline part between text parts of a
 * multipart/mixed. RFC 8621 (section 4.1.4) puts such a part into textBody
 * and htmlBody and leaves it out of `attachments` when both body lists can
 * show it. Stalwart 0.16 listed it as an attachment as well; 1.0 follows the
 * RFC. The viewers find every part they fetch or save among the attachments
 * (#1478). Each such part is added once, after the real attachments, in body
 * order.
 *
 * A picture the body can show at its place gets a Content-ID of its own, by
 * which the joined body refers to it (joinedBody), and is marked `placed`: a
 * photo sent between text is a file, unlike a picture the sender's HTML
 * refers to. Its `inline` goes, so nothing takes it for one of those. Any
 * other part keeps its Content-ID only when the HTML body links to it.
 *
 * Text the body leaves out because a signature covers only one of the two
 * (partsInBody) is listed too, so it isn't missing without a word.
 *
 * Changes `email` in place and returns it.
 */
export function addBodyMediaToAttachments<T extends BodyLists>(email: T): T {
  const lists = [...(email.textBody ?? []), ...(email.htmlBody ?? [])];
  const joins = hasSeveralBodyParts(email);
  const apart = new Set<EmailBodyPart>(joins ? partsInBody(email).apart : []);
  const isListed = (part: EmailBodyPart) => INLINE_MEDIA.test(part.type || '')
    || (apart.has(part) && ['html', 'text'].includes(bodyPartKind(part, 'text')));
  const wanted = lists.filter((part) => part && isListed(part));
  if (wanted.length === 0) return email;

  const linked = cidsInHtmlParts([...(email.htmlBody ?? []), ...(email.textBody ?? []).filter((part) => part.type)], email.bodyValues);
  const isLinked = (part: { cid?: string | null }) => !!part.cid && linked.has(normalizeCid(part.cid));
  const attachments = [...(email.attachments ?? [])];
  const places = new Map<string, number>();
  const cidUses = new Map<string, number>();
  const countCid = (cid: string | null | undefined, by: 1 | -1) => {
    if (cid) cidUses.set(normalizeCid(cid), (cidUses.get(normalizeCid(cid)) ?? 0) + by);
  };
  attachments.forEach((att, i) => {
    const key = att.partId || att.blobId;
    if (!places.has(key)) places.set(key, i);
    countCid(att.cid, 1);
  });
  const seen = new Set<string>();
  let changed = false;
  for (const part of wanted) {
    const key = part.partId || part.blobId;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    let at = places.get(key);
    if (at === undefined) {
      at = attachments.push({
        partId: part.partId,
        blobId: part.blobId,
        size: part.size,
        type: part.type,
        ...(part.name ? { name: part.name } : {}),
        ...(part.charset ? { charset: part.charset } : {}),
        ...(isLinked(part) ? { cid: part.cid } : {}),
        ...(part.disposition ? { disposition: part.disposition } : {}),
      } as Attachment) - 1;
      changed = true;
    }
    if (!joins || isLinked(part) || !/^image\//i.test(part.type || '')) continue;
    // A list row is read without its text, which may refer to a Content-ID.
    if (part.cid && needsHtmlForPictures(email)) continue;
    const { disposition: _declared, ...listed } = attachments[at];
    if (apart.has(part) || !canStandInBody(part)) {
      attachments[at] = listed;
    } else {
      countCid(listed.cid, -1);
      const cid = cidForPlacing(part, (candidate) => linked.has(candidate) || !!cidUses.get(candidate));
      countCid(cid, 1);
      attachments[at] = { ...listed, cid, placed: true };
    }
    changed = true;
  }
  if (changed) email.attachments = attachments;
  return email;
}
