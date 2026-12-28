import type { Email } from "@/lib/jmap/types";
import { displayText } from "@/lib/bidi";
import { sanitizeEmailHtml } from "@/lib/email-sanitization";
import { withoutAppOriginResources } from "@/lib/email-external-resources";
import { emailListDate } from "@/lib/email-date";
import { getAttachmentDisplayName } from "@/lib/attachment-name";
import { formatDateTime } from "@/lib/date-format";
import { formatFileSize } from "@/lib/file-size";
import { shownSender } from "@/lib/sender-name";
import { allPartsShown } from "@/lib/all-parts-shown";
import { hasUnsignedVersion, leavesTextOut } from "@/lib/body-parts";
import { escapeHtml } from "@/lib/html-escape";
import type { InvitationPrint } from "@/lib/print/invitation-print";
import type { MessagePrintFields } from "./message-print";
import { formatAddressList } from "@/lib/quote-header";

export interface MessagePrintSource {
  email: Email;
  /** The body as the reader shows it: sanitized HTML, or escaped plain text with its quote toggle. */
  html: string;
  isHtml: boolean;
  /** The attachments the reader lists (inline images in the body left out). */
  attachments: ReadonlyArray<{ name?: string | null; type?: string | null; size?: number | null }>;
  invitation?: InvitationPrint | null;
  timeFormat: '12h' | '24h';
  /** The proxy's folder the body's remote pictures were written to (sanitizeEmailBodyForIframe). */
  remoteProxyBase?: string | null;
  /** The reader's words for a message without a subject or a sender. */
  noSubject: string;
  unknownSender: string;
  /** What the reader says above a message whose body leaves out text its signature doesn't cover. */
  partlySigned: string;
}

/**
 * A printout has no iframe isolation. Drop style sheets and app-host
 * resources, but not the remote pictures that load through this server.
 */
export function messagePrintHtml(sanitizedBody: string, remoteProxyBase: string | null = null): string {
  return withoutAppOriginResources(
    sanitizeEmailHtml(sanitizedBody),
    undefined,
    remoteProxyBase ? (url) => url.href.startsWith(remoteProxyBase) : undefined,
  );
}

/**
 * What a printout of one message shows: the same for the reader's own
 * message and for any message of a conversation. Text fields are unescaped.
 */
export function buildMessagePrintFields(source: MessagePrintSource): MessagePrintFields {
  const { email } = source;
  const sender = shownSender(email.from?.[0]);
  // Plain text prints its trailing quote opened instead of behind the toggle.
  const plain = !source.isHtml;
  const bodyHtml = plain ? source.html.replace(/<details>/g, '<details open>') : messagePrintHtml(source.html, source.remoteProxyBase);
  const note = (leavesTextOut(email) && !allPartsShown(email)) || hasUnsignedVersion(email) ? `<div style="margin-bottom:1em;font-style:italic">${escapeHtml(source.partlySigned)}</div>` : '';
  return {
    subject: displayText(email.subject) || source.noSubject,
    sender: sender?.name && sender.name !== sender.email ? `${sender.name} <${sender.email}>` : sender?.email || source.unknownSender,
    to: formatAddressList(email.to),
    cc: formatAddressList(email.cc),
    date: formatDateTime(emailListDate(email), source.timeFormat, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' }),
    // The reader's list: inline images stay in the body, not here.
    attachments: source.attachments
      .map((a) => `${getAttachmentDisplayName(a.name ?? undefined, a.type ?? undefined)} (${formatFileSize(a.size ?? 0)})`)
      .join(', '),
    bodyHtml: note + bodyHtml,
    plain,
    invitation: source.invitation ?? null,
  };
}
