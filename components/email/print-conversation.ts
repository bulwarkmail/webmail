import type { Email } from "@/lib/jmap/types";
import type { EmailBlobContext } from "@/stores/email/types";
import { collectReferencedCids, normalizeCid, rewriteCidReferences } from "@/lib/attachment-visibility";
import { bodyTextState } from "@/lib/body-parts";
import { getPlainTextBody, getRenderableHtmlBody, joinedBody, joinTexts } from "@/lib/email-body-selection";
import { sanitizeEmailBodyForIframe } from "@/lib/email-sanitization";
import { TRANSPARENT_BLOCKED_PIXEL } from "@/lib/email-external-resources";
import { formatFileSize } from "@/lib/file-size";
import { escapeHtmlText } from "@/lib/html-escape";
import { plainTextToSafeHtml } from "@/lib/email-text";
import { imageDataUrl } from "@/lib/file-preview";
import { htmlToReadableText } from "@/lib/html-to-readable-text";
import { turnOffLinks, type LinksOffText } from "@/lib/phishing-links";
import { phishingMarkedNow } from "@/hooks/use-phishing-report";
import { buildMessagePrintFields, type MessagePrintSource } from "./message-print-fields";
import type { MessagePrintFields } from "./message-print";
import { conversationVisibleAttachments } from "./thread-conversation-view";
import { conversationPrintSource } from "./conversation-print";

interface ConversationPrintOptions extends Pick<MessagePrintSource, 'timeFormat' | 'noSubject' | 'unknownSender' | 'partlySigned'> {
  messages: readonly Email[];
  openMessage: Email;
  openFields: MessagePrintFields;
  source: EmailBlobContext | null;
  externalBlocked: boolean;
  remoteProxyBase: string | null;
  plainView: boolean;
  hideInlineImages: boolean;
  linksOffText: LinksOffText;
  /** What to print under a message too long to load in full; `size` is how much of its text there is. */
  cutShortText: (size: string) => string;
}

/** All of the text is there, though it may be cut short. */
function hasBody(email: Email | undefined): email is Email {
  return !!email?.bodyValues && !bodyTextState(email).missing;
}

function hasCompleteBody(email: Email): boolean {
  return hasBody(email) && !bodyTextState(email).truncated;
}

/** `html` with a note under it when the message's text is cut short. */
function withCutNote(html: string, email: Email, cutShortText: ConversationPrintOptions['cutShortText']): string {
  const { cutText } = bodyTextState(email);
  if (cutText === null) return html;
  return `${html}<div style="margin-top:1em;font-style:italic">${escapeHtmlText(cutShortText(formatFileSize(new Blob([cutText]).size)))}</div>`;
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
 * body is missing, so an incomplete conversation is never sent to print. One
 * longer than the server is asked for prints with a note that it is cut short.
 */
export async function prepareConversationPrint(options: ConversationPrintOptions): Promise<MessagePrintFields[]> {
  const { messages, openMessage, openFields, source, plainView, externalBlocked, remoteProxyBase, timeFormat, noSubject, unknownSender, partlySigned } = options;
  const members = messages.map(email => email.id === openMessage.id ? openMessage : email);
  const needBodies = members.some(email => !hasCompleteBody(email));
  const fetched = needBodies
    ? await source?.client?.getThreadEmails(openMessage.threadId, source.accountId).catch((error: unknown) => {
      if (members.every(hasBody)) return undefined;
      throw error;
    })
    : undefined;
  const byId = new Map((fetched ?? []).map(email => [email.id, email]));
  const fields: MessagePrintFields[] = [];

  for (const member of members) {
    const loaded = byId.get(member.id);
    const body = hasCompleteBody(member) || !hasBody(loaded) ? member : loaded;
    // The open message prints as the reader shows it, unless more of it was loaded now.
    if (member.id === openMessage.id && hasBody(member) && (body === member || !hasCompleteBody(body))) {
      fields.push({ ...openFields, bodyHtml: withCutNote(openFields.bodyHtml, member, options.cutShortText) });
      continue;
    }
    if (body.threadId !== openMessage.threadId || !hasBody(body)) {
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
        || (!decoded && joinedBody(email) ? joinTexts(joinedBody(email)!.readable) : '')
        || (rawHtml ? htmlToReadableText(sanitizeEmailBodyForIframe(rawHtml, true).html) : ''));
    if (phishingMarkedNow(email)) html = turnOffLinks(html, options.linksOffText);

    const printed = buildMessagePrintFields({
      email, html, isHtml,
      attachments: decoded ? decoded.attachments : conversationVisibleAttachments(email, options.hideInlineImages, plainView),
      timeFormat, remoteProxyBase, noSubject, unknownSender, partlySigned, invitation: shown?.fields.invitation,
    });
    fields.push(decoded ? printed : { ...printed, bodyHtml: withCutNote(printed.bodyHtml, body, options.cutShortText) });
  }
  return fields;
}
