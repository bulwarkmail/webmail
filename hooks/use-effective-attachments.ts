"use client";

import { useCallback, useEffect, useMemo } from "react";
import type { Attachment as PostalMimeAttachment } from "postal-mime";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { TnefAttachment } from "@/lib/tnef";
import { isTnefAttachment } from "@/lib/tnef";
import { collectReferencedCids, isEmbeddedInBody, isLikelyEmbedded, isReportPart } from "@/lib/attachment-visibility";
import { bodyCids } from "@/lib/email-body-selection";
import { findCalendarAttachment, isCalendarMimeType } from "@/lib/calendar-invitation";
import { getAttachmentDisplayName } from "@/lib/attachment-name";
import { bytesToArrayBuffer, getAttachmentContentBytes, getDecodedAttachmentSize } from "@/lib/decoded-attachment";
import { imageBlobUrl, isSvgType } from "@/lib/file-preview";
import { useQuietState } from "@/hooks/use-quiet-state";
import { useSettingsStore } from "@/stores/settings-store";

/** An attachment as the reader lists it: a JMAP part, or one decoded in the browser. */
export interface EffectiveAttachment {
  id: string;
  name: string | null;
  type: string;
  size: number;
  blobId?: string;
  cid?: string;
  /** The body shows it at its place as well (Attachment.placed). */
  placed?: boolean;
  decryptedAttachment?: PostalMimeAttachment;
  tnefData?: Uint8Array;
  /** The user renamed it in this reader: `name` is theirs, saved as typed. */
  renamed?: boolean;
}

/** Attachment names the user changed, by attachment id, for the message they were changed in. */
interface AttachmentRenames { emailId: string | undefined; names: Record<string, string> }
const NO_RENAMES: AttachmentRenames = { emailId: undefined, names: {} };
// No blob URLs: one object, so resetting to none on every open is no change
// (a new {} each time drew the whole reader once more after its body came).
// The resets on a new message go through useQuietState for the same reason.
const NO_URLS: Record<string, string> = {};

interface EffectiveAttachmentsInput {
  email: Email | null | undefined;
  /** A crypto plugin's decrypted parts, in place of the message's own (usePluginRenderedBody). */
  decrypted: PostalMimeAttachment[];
  /** The plugin's decrypted body, for the inline parts it references. */
  decryptedHtml: string | null;
  /** The plugin opened an encrypted message: `decrypted` counts also when it is empty. */
  opened?: boolean;
  /** A winmail.dat's content (useDecodedEmailBody). */
  tnefHtml: string | null;
  tnefText: string | null;
  tnefAttachments: TnefAttachment[];
  /** The parts of an attached message shown in place of the body. */
  embeddedAttachments: PostalMimeAttachment[];
  /** The body is shown as plain text: it embeds nothing. */
  plainView: boolean;
  blobClient: IJMAPClient | null | undefined;
  blobAccountId: string | undefined;
  /** blob: URLs of the pictures in the body (useCidBlobUrls): a placed photo's is its thumbnail too. */
  cidUrls?: Record<string, string>;
}

/**
 * Whether a winmail.dat gave up its content: then it is no attachment of its
 * own any more, its body and parts are shown in its place.
 */
export function tnefDecoded(tnefHtml: string | null, tnefText: string | null, tnefAttachments: TnefAttachment[]): boolean {
  return !!(tnefHtml || tnefText || tnefAttachments.length > 0);
}

/**
 * The parts decoded in the browser, as attachments: a winmail.dat's, and an
 * attached message's (its inline cid: pictures left out). They have no
 * blob: they open and save from their bytes.
 */
export function decodedAttachmentParts(tnefAttachments: TnefAttachment[], embeddedAttachments: PostalMimeAttachment[]): EffectiveAttachment[] {
  // Append attachments extracted from TNEF
  const tnefExtracted: EffectiveAttachment[] = tnefAttachments.map((att, index) => ({
    id: `tnef-${index}-${att.name}`,
    name: att.name,
    type: att.mimeType,
    size: att.data.byteLength,
    tnefData: att.data,
  }));

  // Append attachments extracted from embedded message/rfc822
  const likes = embeddedAttachments.map((att) => (
    { cid: att.contentId, type: att.mimeType, disposition: att.disposition, size: getDecodedAttachmentSize(att) }));
  const embeddedExtracted: EffectiveAttachment[] = embeddedAttachments
    .filter((_, index) => !isLikelyEmbedded(likes[index], likes))
    .map((att, index) => ({
      id: `embedded-${index}-${att.filename || att.mimeType}`,
      name: att.filename || null,
      type: att.mimeType || 'application/octet-stream',
      size: getDecodedAttachmentSize(att),
      decryptedAttachment: att,
    }));
  return [...tnefExtracted, ...embeddedExtracted];
}

/** The parts a crypto plugin decrypted, as attachments, without those its body embeds while inline images are hidden (shown as plain text, it embeds none). */
export function decryptedAttachmentParts(decrypted: PostalMimeAttachment[], html: string | null, hideInlineImages: boolean): EffectiveAttachment[] {
  const cids = collectReferencedCids(hideInlineImages ? html : null);
  return decrypted
    // Any cid image counts as embedded here, plus whatever the decrypted
    // body references by cid (see lib/attachment-visibility.ts).
    .filter(att => !(hideInlineImages && (
      (att.contentId && (att.mimeType || '').startsWith('image/'))
      || isEmbeddedInBody({ cid: att.contentId, type: att.mimeType, disposition: att.disposition }, cids)
    )))
    .map((attachment, index) => ({
      id: `smime-${index}-${attachment.filename || attachment.mimeType}`,
      name: attachment.filename,
      type: attachment.mimeType || 'application/octet-stream',
      size: getDecodedAttachmentSize(attachment),
      cid: attachment.contentId,
      decryptedAttachment: attachment,
    }));
}

/**
 * The reader's attachment list: the message's parts without those the body
 * embeds, the invitation's calendar part or the report parts of a bounce;
 * plus the parts of a winmail.dat or an attached message, or a plugin's
 * decrypted parts instead. Names the user changed for saving copies, and
 * thumbnails of the pictures.
 */
export function useEffectiveAttachments({
  email,
  decrypted: pluginRenderedAttachments,
  decryptedHtml: pluginRenderedHtml,
  opened: pluginOpened = false,
  tnefHtml,
  tnefText,
  tnefAttachments,
  embeddedAttachments: embeddedEmailAttachments,
  plainView,
  blobClient,
  blobAccountId,
  cidUrls = NO_URLS,
}: EffectiveAttachmentsInput) {
  const calendarInvitationParsingEnabled = useSettingsStore((state) => state.calendarInvitationParsingEnabled);
  const hideInlineImageAttachments = useSettingsStore((state) => state.hideInlineImageAttachments);
  const attachmentImagePreviewsEnabled = useSettingsStore((state) => state.attachmentImagePreviewsEnabled);

  const effectiveAttachments = useMemo<EffectiveAttachment[]>(() => {
    const decryptedParts = decryptedAttachmentParts(pluginRenderedAttachments, pluginRenderedHtml, hideInlineImageAttachments && !plainView);
    if (pluginOpened) {
      return decryptedParts;
    }

    const hasCalInvitation = calendarInvitationParsingEnabled && !!email && !!findCalendarAttachment(email);
    // Parts the rendered body embeds via cid: must not double as chips. The
    // scan reads the same HTML the body renders from (null when the message
    // renders as plain text, or is shown as plain text: nothing embedded,
    // nothing hidden), so a part only recognisable by its reference -
    // octet-stream, no disposition, no name - is caught as well (see
    // lib/attachment-visibility.ts).
    const shownCids = hideInlineImageAttachments && email && !plainView ? bodyCids(email) : null;
    const jmapAttachments = (email?.attachments ?? [])
      // Hide winmail.dat when we have successfully extracted TNEF content or attachments
      .filter(att => !tnefDecoded(tnefHtml, tnefText, tnefAttachments) || !isTnefAttachment(att.name, att.type))
      // Keep the message/rfc822 attachment itself visible in the attachment list even
      // when we've unwrapped it for inline preview - it's a real, downloadable
      // attachment (e.g. "Forward as attachment" sends), not just preview scaffolding.
      // Hide calendar MIME parts (text/calendar, application/ics) when the invitation
      // banner is shown - prevents raw ICS files appearing as spurious attachments.
      .filter(att => !hasCalInvitation || !isCalendarMimeType(att.type))
      // Hide body-embedded parts, and attached copies of them, when the user
      // has opted to keep them out of the attachment list (default on).
      .filter(att => !(hideInlineImageAttachments && isEmbeddedInBody(att, shownCids, email?.attachments, { plainText: plainView })))
      // Hide machine-readable report parts (MDN read-receipts, DSN bounce
      // reports). These are required MIME parts, not real user attachments.
      .filter(att => !isReportPart(att.type))
      .map((attachment, index) => ({
        id: attachment.blobId || `${attachment.name || 'attachment'}-${index}`,
        name: attachment.name || null,
        type: attachment.type || 'application/octet-stream',
        size: attachment.size,
        blobId: attachment.blobId,
        cid: attachment.cid,
        ...(attachment.placed ? { placed: true } : {}),
      }));

    return [...jmapAttachments, ...decodedAttachmentParts(tnefAttachments, embeddedEmailAttachments), ...decryptedParts];
    // The memo derives only from `email.attachments` (findCalendarAttachment
    // scans that array) and the body parts the cid scan reads; depending on
    // the whole `email` object would rebuild the attachment list — and its
    // downstream layout measurement — on every email field change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [email?.attachments, email?.htmlBody, email?.textBody, email?.bodyValues, pluginRenderedAttachments, pluginRenderedHtml, pluginOpened, tnefHtml, tnefText, tnefAttachments, embeddedEmailAttachments, calendarInvitationParsingEnabled, hideInlineImageAttachments, plainView]);

  // Renamed attachments, for saving copies under another name. Only here:
  // the message stays as it is, and another message (or this one opened
  // again) shows the original names.
  const [attachmentRenames, setAttachmentRenames] = useQuietState<AttachmentRenames>(NO_RENAMES);
  useEffect(() => { setAttachmentRenames(NO_RENAMES); }, [email?.id, setAttachmentRenames]);
  const listedAttachments = useMemo<EffectiveAttachment[]>(() => {
    // Not yet reset for a new message: none of its names were changed.
    if (attachmentRenames.emailId !== email?.id) return effectiveAttachments;
    const { names } = attachmentRenames;
    return effectiveAttachments.map((attachment) =>
      names[attachment.id] !== undefined ? { ...attachment, name: names[attachment.id], renamed: true } : attachment);
  }, [effectiveAttachments, attachmentRenames, email?.id]);
  const renameAttachment = useCallback((attachment: EffectiveAttachment, name: string) => {
    const original = effectiveAttachments.find((a) => a.id === attachment.id);
    setAttachmentRenames((prev) => {
      const names = { ...(prev.emailId === email?.id ? prev.names : {}) };
      // Back to its own name: the download template applies again.
      if (original && name === getAttachmentDisplayName(original.name, original.type)) delete names[attachment.id];
      else names[attachment.id] = name;
      return { emailId: email?.id, names };
    });
  }, [effectiveAttachments, email?.id, setAttachmentRenames]);

  const [imageThumbUrls, setImageThumbUrls] = useQuietState<Record<string, string>>(NO_URLS);
  // Pre-fetch URLs for image attachments so their actual contents can be
  // rendered as thumbnails inside the chip. Skips images larger than 10 MB.
  // An SVG keeps its file icon: it is a drawing the browser works out, and
  // only opening it starts that.
  useEffect(() => {
    let cancelled = false;
    const createdUrls: string[] = [];

    if (!attachmentImagePreviewsEnabled) {
      setImageThumbUrls(NO_URLS);
      return;
    }

    const imageAttachments = effectiveAttachments.filter(
      (att) => !att.placed && (att.type || '').startsWith('image/') && !isSvgType(att.type) && att.size <= 10_000_000,
    );

    if (imageAttachments.length === 0) {
      setImageThumbUrls(NO_URLS);
      return;
    }

    (async () => {
      const next: Record<string, string> = {};
      await Promise.all(imageAttachments.map(async (att) => {
        let url: string | undefined;
        try {
          if (att.blobId && blobClient) {
            url = await imageBlobUrl(await blobClient.fetchBlob(att.blobId, att.name || 'thumb', att.type, blobAccountId), att.type);
          } else if (att.decryptedAttachment) {
            const bytes = getAttachmentContentBytes(att.decryptedAttachment);
            if (!bytes || bytes.byteLength === 0) return;
            url = await imageBlobUrl(new Blob([bytesToArrayBuffer(bytes)]), att.type);
          } else if (att.tnefData) {
            url = await imageBlobUrl(new Blob([bytesToArrayBuffer(att.tnefData)]), att.type);
          }
        } catch {
          return;
        }
        if (!url) return;
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrls.push(url);
        next[att.id] = url;
      }));
      if (!cancelled) setImageThumbUrls(next);
    })();

    return () => {
      cancelled = true;
      createdUrls.forEach((url) => URL.revokeObjectURL(url));
    };
  }, [effectiveAttachments, blobClient, blobAccountId, attachmentImagePreviewsEnabled, setImageThumbUrls]);

  const thumbUrls = useMemo(() => {
    const placed = attachmentImagePreviewsEnabled
      ? effectiveAttachments.flatMap((att) => (att.placed && att.cid && cidUrls[att.cid] ? [[att.id, cidUrls[att.cid]]] : []))
      : [];
    return placed.length > 0 ? { ...imageThumbUrls, ...Object.fromEntries(placed) as Record<string, string> } : imageThumbUrls;
  }, [effectiveAttachments, cidUrls, imageThumbUrls, attachmentImagePreviewsEnabled]);

  return { effectiveAttachments, listedAttachments, renameAttachment, thumbUrls };
}
