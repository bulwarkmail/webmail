import type { Email } from "@/lib/jmap/types";
import type { EmailBlobContext } from "@/stores/email/types";
import { collectReferencedCids, normalizeCid, rewriteCidReferences } from "@/lib/attachment-visibility";
import { getPlainTextBody, getRenderableHtmlBody } from "@/lib/email-body-selection";
import { sanitizeEmailBodyForIframe } from "@/lib/email-sanitization";
import { TRANSPARENT_BLOCKED_PIXEL } from "@/lib/email-external-resources";
import { plainTextToSafeHtml } from "@/lib/email-text";
import { imageDataUrl } from "@/lib/file-preview";
import { htmlToReadableText } from "@/lib/html-to-readable-text";
import { turnOffLinks, type LinksOffText } from "@/lib/phishing-links";
import { phishingMarkedNow } from "@/hooks/use-phishing-report";
import { buildMessagePrintFields, type MessagePrintSource } from "./message-print-fields";
import type { MessagePrintFields } from "./message-print";
import { conversationVisibleAttachments } from "./thread-conversation-view";
import { conversationPrintSource } from "./conversation-print";

interface ConversationPrintOptions extends Pick<MessagePrintSource, 'timeFormat' | 'noSubject' | 'unknownSender'> {
  messages: readonly Email[];
  openMessage: Email;
  openFields: MessagePrintFields;
  source: EmailBlobContext | null;
  externalBlocked: boolean;
  remoteProxyBase: string | null;
  plainView: boolean;
  hideInlineImages: boolean;
  linksOffText: LinksOffText;
}

function hasCompleteBody(email: Email): boolean {
  const { bodyValues } = email;
  return !!bodyValues && [email.htmlBody?.[0], email.textBody?.[0]].every(part =>
    !part?.partId || (!!bodyValues[part.partId] && !bodyValues[part.partId].isTruncated));
}

async function inlineImages(html: string, email: Email, source: EmailBlobContext | null): Promise<string> {
  const cids = collectReferencedCids(html);
  const urls: Record<string, string> = Object.create(null);
  const client = source?.client;
  if (client && cids.size > 0) {
    await Promise.all((email.attachments ?? []).map(async (attachment) => {
      if (!attachment.cid || !attachment.blobId || !attachment.type?.startsWith('image/')) return;
      const cid = normalizeCid(attachment.cid);
      if (!cids.has(cid)) return;
      try {
        const blob = await client.fetchBlob(attachment.blobId, attachment.name || 'inline', attachment.type, source.accountId);
        urls[cid] = await imageDataUrl(blob, attachment.type);
      } catch {
        // A missing image gets the same placeholder as in the reader.
      }
    }));
  }
  return rewriteCidReferences(html, urls, TRANSPARENT_BLOCKED_PIXEL);
}

/** Prepare the messages already listed by the reader, including folded cards.
 * Fetch bodies in a batch through the conversation's account and fail if a text
 * body is missing, so an incomplete conversation is never sent to print.
 */
export async function prepareConversationPrint(options: ConversationPrintOptions): Promise<MessagePrintFields[]> {
  const { messages, openMessage, openFields, source, plainView, externalBlocked, remoteProxyBase, timeFormat, noSubject, unknownSender } = options;
  const members = messages.map(email => email.id === openMessage.id ? openMessage : email);
  const needBodies = members.some(email => !hasCompleteBody(email));
  const fetched = needBodies ? await source?.client?.getThreadEmails(openMessage.threadId, source.accountId) : undefined;
  const byId = new Map((fetched ?? []).map(email => [email.id, email]));
  const fields: MessagePrintFields[] = [];

  for (const member of members) {
    if (member.id === openMessage.id && hasCompleteBody(member)) {
      fields.push(openFields);
      continue;
    }
    const body = hasCompleteBody(member) ? member : byId.get(member.id);
    if (!body || body.threadId !== openMessage.threadId || !hasCompleteBody(body)) {
      throw new Error('Conversation message body unavailable');
    }
    const email = { ...member, ...body, sourceClientAccountId: member.sourceClientAccountId, sourceAccountId: member.sourceAccountId };
    // A message on screen with a winmail.dat's or an attached message's body
    // in place of its own prints that body; the others print their own.
    // Either goes through the same sanitizer and remote-content rule.
    const shown = conversationPrintSource(member.id);
    const decoded = shown?.decoded ?? null;
    const rawHtml = decoded ? decoded.html : getRenderableHtmlBody(email);
    const isHtml = !!rawHtml && !plainView;
    let html = isHtml
      ? sanitizeEmailBodyForIframe(decoded ? rawHtml : await inlineImages(rawHtml, email, source), externalBlocked, remoteProxyBase).html
      : plainTextToSafeHtml((decoded ? decoded.text : getPlainTextBody(email, !!rawHtml))
        || (rawHtml ? htmlToReadableText(sanitizeEmailBodyForIframe(rawHtml, true).html) : ''));
    if (phishingMarkedNow(email)) html = turnOffLinks(html, options.linksOffText);

    fields.push(buildMessagePrintFields({
      email, html, isHtml,
      attachments: decoded ? decoded.attachments : conversationVisibleAttachments(email, options.hideInlineImages, plainView),
      timeFormat, remoteProxyBase, noSubject, unknownSender, invitation: shown?.fields.invitation,
    }));
  }
  return fields;
}
