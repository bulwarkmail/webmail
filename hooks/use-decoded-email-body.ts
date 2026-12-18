"use client";

import { useEffect } from "react";
import type { Attachment as PostalMimeAttachment } from "postal-mime";
import type { Email } from "@/lib/jmap/types";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import { parseTnef, isTnefAttachment, type TnefAttachment } from "@/lib/tnef";
import { useQuietState } from "@/hooks/use-quiet-state";
import { debug } from "@/lib/debug";

// Shared "nothing here" values for the per-message state. Every open resets
// that state; a fresh [] each time is a new value, so React renders the
// reader once more even though nothing changed.
const NO_POSTAL_ATTACHMENTS: PostalMimeAttachment[] = [];
/**
 * Largest winmail.dat or message/rfc822 part the reader downloads and parses
 * on its own, on the UI thread, when a message is merely selected. A bigger
 * one stays an attachment chip; a sender must not be able to make every
 * selection of their message decode tens of megabytes.
 */
const MAX_INLINE_PARSE_BYTES = 5 * 1024 * 1024;
const NO_TNEF_ATTACHMENTS: TnefAttachment[] = [];

/**
 * Check if an HTML body string is effectively empty (just boilerplate/whitespace).
 * Outlook often generates HTML bodies with Word CSS + &nbsp; but no real text.
 */
function isHtmlBodyEffectivelyEmpty(html: string): boolean {
  const textContent = html
    .replace(/<style[^>]*>[\s\S]*?<\/style>/gi, '')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&#160;/g, ' ')
    .replace(/\s+/g, '')
    .trim();
  return textContent.length === 0;
}

/**
 * Bodies a message carries in an attachment, decoded in the browser: an
 * Outlook winmail.dat (TNEF) and a message/rfc822 forwarded as an attachment
 * under an empty outer body. Each takes the place of the message's own body
 * in the reader (useEmailBodyHtml) and adds its parts to the attachments.
 */
export function useDecodedEmailBody(
  email: Email | null | undefined,
  blobClient: IJMAPClient | null | undefined,
  blobAccountId: string | undefined,
  /** False until the message's body is shown (a conversation message off screen). */
  enabled = true,
) {
  // TNEF (winmail.dat) support
  const [tnefHtml, setTnefHtml] = useQuietState<string | null>(null);
  const [tnefText, setTnefText] = useQuietState<string | null>(null);
  const [tnefAttachments, setTnefAttachments] = useQuietState<TnefAttachment[]>(NO_TNEF_ATTACHMENTS);

  // Embedded message/rfc822 unwrapping (Outlook forward-as-attachment)
  const [embeddedEmailHtml, setEmbeddedEmailHtml] = useQuietState<string | null>(null);
  const [embeddedEmailText, setEmbeddedEmailText] = useQuietState<string | null>(null);
  const [embeddedEmailAttachments, setEmbeddedEmailAttachments] = useQuietState<PostalMimeAttachment[]>(NO_POSTAL_ATTACHMENTS);

  // What the decoding reads, as plain values: a keyword change (marking the
  // message read) replaces the email object, and must not fetch and parse
  // the same part again. Nothing is decoded before the message's own body
  // has loaded, which decides whether the part stands in for it.
  const emailId = email?.id;
  const bodyLoaded = !!email?.bodyValues;
  const tnefPart = email?.attachments?.find(att => isTnefAttachment(att.name, att.type));
  const tnefBlobId = tnefPart?.blobId;
  const tnefName = tnefPart?.name;
  const tnefType = tnefPart?.type;
  const tnefSize = tnefPart?.size;
  const rfc822Part = email?.attachments?.find(att => att.type === 'message/rfc822' && att.blobId);
  const rfc822BlobId = rfc822Part?.blobId;
  const rfc822Name = rfc822Part?.name;
  const rfc822Size = rfc822Part?.size;
  const htmlPartId = email?.htmlBody?.[0]?.partId;
  const outerHtml = htmlPartId ? email?.bodyValues?.[htmlPartId]?.value?.trim() ?? '' : '';
  const textPartId = email?.textBody?.[0]?.partId;
  const outerText = textPartId ? email?.bodyValues?.[textPartId]?.value?.trim() ?? '' : '';

  // Another message starts empty.
  useEffect(() => {
    setTnefHtml(null);
    setTnefText(null);
    setTnefAttachments(NO_TNEF_ATTACHMENTS);
    setEmbeddedEmailHtml(null);
    setEmbeddedEmailText(null);
    setEmbeddedEmailAttachments(NO_POSTAL_ATTACHMENTS);
  }, [email?.id, setTnefHtml, setTnefText, setTnefAttachments, setEmbeddedEmailHtml, setEmbeddedEmailText, setEmbeddedEmailAttachments]);

  // TNEF (winmail.dat) detection and processing
  useEffect(() => {
    if (!enabled || !bodyLoaded || !blobClient) return;

    if (!tnefBlobId) {
      debug.log('email', 'TNEF: No winmail.dat attachment found in email', emailId);
      return;
    }
    const tnefAtt = { blobId: tnefBlobId, name: tnefName, type: tnefType, size: tnefSize };

    debug.group('TNEF Processing', 'email');
    debug.log('email', 'Found TNEF attachment:', tnefAtt.name, 'type:', tnefAtt.type, 'blobId:', tnefAtt.blobId, 'size:', tnefAtt.size);

    // Check if the email already has a usable HTML body with real content
    // Outlook often forwards TNEF emails with an HTML body that's just Word
    // boilerplate (CSS + &nbsp;) - treat these as effectively empty.
    const htmlValue = outerHtml;
    let hasRealHtmlBody = !!htmlValue;
    if (hasRealHtmlBody && htmlValue && isHtmlBodyEffectivelyEmpty(htmlValue)) {
      hasRealHtmlBody = false;
      debug.log('email', 'TNEF: Email HTML body is effectively empty (only boilerplate/whitespace), treating as no body');
    }
    if (hasRealHtmlBody) {
      debug.log('email', 'TNEF: Email has real HTML body, will extract attachments only');
    } else {
      debug.log('email', 'TNEF: Email has no usable HTML body, proceeding with full TNEF extraction');
    }
    if ((tnefAtt.size ?? 0) > MAX_INLINE_PARSE_BYTES) {
      debug.log('email', 'TNEF: attachment too large to decode on open, leaving it as a chip');
      debug.groupEnd();
      return;
    }

    let cancelled = false;

    async function processTnef() {
      try {
        debug.time('TNEF fetch blob', 'email');
        const blobBytes = await blobClient!.fetchBlobArrayBuffer(tnefAtt!.blobId!, undefined, undefined, blobAccountId);
        debug.timeEnd('TNEF fetch blob', 'email');
        debug.log('email', 'TNEF: Fetched blob, size:', blobBytes.byteLength, 'bytes');

        if (cancelled) {
          debug.log('email', 'TNEF: Processing cancelled after fetch');
          debug.groupEnd();
          return;
        }
        if (blobBytes.byteLength === 0) {
          debug.warn('email', 'TNEF: Fetched blob is empty (0 bytes)');
          debug.groupEnd();
          return;
        }

        const tnefData = new Uint8Array(blobBytes);
        debug.time('TNEF parse', 'email');
        const parsed = parseTnef(tnefData);
        debug.timeEnd('TNEF parse', 'email');

        if (cancelled) {
          debug.log('email', 'TNEF: Processing cancelled after parse');
          debug.groupEnd();
          return;
        }

        debug.log('email', 'TNEF parse result - htmlBody:', !!parsed.htmlBody, '(' + (parsed.htmlBody?.length ?? 0) + ' chars)', ', body:', !!parsed.body, '(' + (parsed.body?.length ?? 0) + ' chars)', ', attachments:', parsed.attachments.length);

        if (parsed.htmlBody && !hasRealHtmlBody) {
          setTnefHtml(parsed.htmlBody);
        }
        if (parsed.body && !hasRealHtmlBody) {
          setTnefText(parsed.body);
        }
        if (parsed.attachments.length > 0) {
          setTnefAttachments(parsed.attachments);
          debug.log('email', 'TNEF extracted attachments:', parsed.attachments.map(a => a.name + ' (' + a.mimeType + ', ' + a.data.byteLength + ' bytes)').join(', '));
        }

        if (!parsed.htmlBody && !parsed.body && parsed.attachments.length === 0) {
          debug.warn('email', 'TNEF: Parsing succeeded but no content was extracted - the winmail.dat may use an unsupported format');
        }

        debug.groupEnd();
      } catch (err) {
        debug.error('TNEF processing failed for email', emailId, err);
        debug.groupEnd();
      }
    }

    processTnef();

    return () => { cancelled = true; };
  }, [enabled, bodyLoaded, emailId, tnefBlobId, tnefName, tnefType, tnefSize, outerHtml, blobClient, blobAccountId, setTnefHtml, setTnefText, setTnefAttachments]);

  // Embedded message/rfc822 unwrapping
  // When Outlook forwards an email as an attachment, the outer email body is
  // often empty Word boilerplate and the real content is inside a message/rfc822
  // attachment. Detect this pattern and unwrap the embedded email.
  useEffect(() => {
    if (!enabled || !bodyLoaded || !blobClient) return;

    // Find message/rfc822 attachment
    if (!rfc822BlobId) return;
    const rfc822Att = { blobId: rfc822BlobId, name: rfc822Name, size: rfc822Size };
    if ((rfc822Att.size ?? 0) > MAX_INLINE_PARSE_BYTES) return;

    // Only unwrap if the outer body is effectively empty
    const htmlValue = outerHtml;
    const textValue = outerText;

    const hasRealHtml = !!htmlValue && !isHtmlBodyEffectivelyEmpty(htmlValue);
    const hasRealText = !!textValue;

    if (hasRealHtml || hasRealText) {
      debug.log('email', 'Embedded RFC822: Outer email has real body content, not unwrapping');
      return;
    }

    debug.group('Embedded RFC822 Unwrapping', 'email');
    debug.log('email', 'Found message/rfc822 attachment:', rfc822Att.name, 'blobId:', rfc822Att.blobId, 'size:', rfc822Att.size);
    debug.log('email', 'Outer email body is empty, will unwrap embedded email');

    let cancelled = false;

    async function unwrapEmbedded() {
      try {
        const blobBytes = await blobClient!.fetchBlobArrayBuffer(rfc822Att!.blobId!, undefined, undefined, blobAccountId);
        if (cancelled) { debug.groupEnd(); return; }
        if (blobBytes.byteLength === 0) {
          debug.warn('email', 'Embedded RFC822: Fetched blob is empty');
          debug.groupEnd();
          return;
        }

        const { default: PostalMime } = await import('postal-mime');
        const parser = new PostalMime();
        const parsed = await parser.parse(new Uint8Array(blobBytes));
        if (cancelled) { debug.groupEnd(); return; }

        debug.log('email', 'Embedded RFC822 parsed - html:', !!parsed.html, '(' + (parsed.html?.length ?? 0) + ' chars)',
          ', text:', !!parsed.text, '(' + (parsed.text?.length ?? 0) + ' chars)',
          ', attachments:', parsed.attachments?.length ?? 0);

        if (parsed.html) {
          setEmbeddedEmailHtml(parsed.html);
        }
        if (parsed.text) {
          setEmbeddedEmailText(parsed.text);
        }
        if (parsed.attachments && parsed.attachments.length > 0) {
          setEmbeddedEmailAttachments(parsed.attachments as PostalMimeAttachment[]);
          debug.log('email', 'Embedded RFC822 attachments:', parsed.attachments.map(
            a => (a.filename || 'unnamed') + ' (' + a.mimeType + ')'
          ).join(', '));
        }
        debug.groupEnd();
      } catch (err) {
        debug.error('Embedded RFC822 unwrapping failed:', err);
        debug.groupEnd();
      }
    }

    unwrapEmbedded();

    return () => { cancelled = true; };
  }, [enabled, bodyLoaded, rfc822BlobId, rfc822Name, rfc822Size, outerHtml, outerText, blobClient, blobAccountId, setEmbeddedEmailHtml, setEmbeddedEmailText, setEmbeddedEmailAttachments]);

  return {
    tnefHtml,
    tnefText,
    tnefAttachments,
    embeddedHtml: embeddedEmailHtml,
    embeddedText: embeddedEmailText,
    embeddedAttachments: embeddedEmailAttachments,
  };
}
