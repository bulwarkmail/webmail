import type { ComposerMessage } from '@/lib/outgoing/send-composer-message';
import { appendHtmlSignature, appendPlainTextSignature } from '@/lib/signature-utils';
import { composerTextPart, type SignatureIdentityLike } from './compose-format';
import { rewriteInlineImages, type InlineImage } from './composer-blobs';
import type { ComposerAttachment } from './composer-attachments';

interface MessageBody {
  body: string;
  plainTextMode: boolean;
  style: string;
  inlineImages: InlineImage[];
  imageAlt: (alt: string) => string;
  // Only a signature not already embedded in the body belongs here.
  signature: SignatureIdentityLike;
  separator: boolean;
}

/** The user's message before organisation finalisers and plugin transforms. */
export function buildComposerBody(input: MessageBody) {
  const { body, plainTextMode, signature, separator, style } = input;
  const text = plainTextMode ? body : composerTextPart(body, input.imageAlt);
  const rewritten = plainTextMode ? null : rewriteInlineImages(body, input.inlineImages);
  const styled = rewritten
    ? `${style ? `<div style="${style}">` : '<div>'}${rewritten.html}</div>`
    : undefined;
  return {
    text: signature ? appendPlainTextSignature(text, signature, { separator }) : text,
    html: signature && styled !== undefined ? appendHtmlSignature(styled, signature, { separator }) : styled,
    inlineAttachments: rewritten?.attachments ?? [],
  };
}

type Parts = NonNullable<ComposerMessage['attachments']>;

/** Only the attachments accepted at the send check, plus images still in use. */
export function outgoingParts(checked: ComposerAttachment[], inline: Parts): Parts {
  return [...checked.map(att => ({
    blobId: att.blobId!,
    name: att.name,
    type: att.type || 'application/octet-stream',
    size: att.size,
    // Preserve a reopened draft's cid references (#849).
    ...(att.cid ? { cid: att.cid } : {}),
    ...(att.disposition ? { disposition: att.disposition } : {}),
  })), ...inline];
}

/** Assemble the host request after the final checks and plugin transforms. */
export function buildComposerMessage(
  message: Pick<ComposerMessage, 'to' | 'cc' | 'bcc'>,
  content: { subject: string; headers?: Record<string, string>; labelHeaders?: Record<string, string> },
  bodies: { text: string; html?: string },
  options: Omit<ComposerMessage, 'to' | 'cc' | 'bcc' | 'subject' | 'headers' | 'labelHeaders' | 'body' | 'htmlBody'>,
): ComposerMessage {
  const { attachments, keywords, priority, fileInMailboxId, ...rest } = options;
  return {
    to: message.to, cc: message.cc, bcc: message.bcc,
    subject: content.subject,
    body: bodies.text,
    htmlBody: bodies.html || undefined,
    ...rest,
    attachments: attachments?.length ? attachments : undefined,
    priority: priority !== 'normal' ? priority : undefined,
    headers: content.headers,
    labelHeaders: content.labelHeaders,
    ...(keywords?.length ? { keywords } : {}),
    ...(fileInMailboxId ? { fileInMailboxId } : {}),
  };
}
