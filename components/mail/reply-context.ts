import { phishingMarkedNow } from "@/hooks/use-phishing-report";
import { getQuoteBodies } from "@/lib/email-composer-utils";
import type { Email, Mailbox } from "@/lib/jmap/types";
import { labelSourceHeaders } from "@/lib/outgoing/classification";
import type { QuoteHeader } from "@/lib/plugin-types";
import { deliveryAddresses, resolveSharedMailboxEmail } from "@/lib/reply-identity";
import { senderCheckFailed } from "@/lib/sender-doubt";
import type { EmailWriteSource } from "@/stores/email/types";
import type { ProComposerMode, ProReplyContext } from "@/stores/pro-tab-store";

interface ReplyPlace {
  mailboxes: Mailbox[];
  selectedMailbox: string;
  viewingAccountId: string | null;
  source: EmailWriteSource | null | undefined;
  mode: ProComposerMode;
  attachOriginals: boolean;
  quoteHeader: QuoteHeader | null;
}

/** What a composer opened on the mail page's message answers, docked or in a tab of its own. */
export function mailPageReplyContext(email: Email, place: ReplyPlace): ProReplyContext {
  const { source, attachOriginals, quoteHeader } = place;
  const takesOverFiles = place.mode === "forward" || attachOriginals;
  return {
    from: email.from,
    replyToAddresses: email.replyTo,
    to: email.to,
    cc: email.cc,
    bcc: email.bcc,
    deliveredTo: deliveryAddresses(email.headers),
    sharedMailboxEmail: resolveSharedMailboxEmail(place.mailboxes, { selectedMailbox: place.selectedMailbox, email }),
    subject: email.subject,
    phishingMarked: phishingMarkedNow(email),
    senderCheckFailed: senderCheckFailed(email),
    ...getQuoteBodies(email, place.mode === "forward" ? "forward" : "reply"),
    receivedAt: email.receivedAt,
    // The login that holds the message, so the reply defaults to that
    // account's identity (#1104). Same resolution as the invitation banner.
    accountId: email.sourceClientAccountId ?? place.viewingAccountId ?? undefined,
    sourceAccountId: email.sourceAccountId ?? (takesOverFiles ? source?.accountId : undefined),
    sourceClientAccountId: email.sourceClientAccountId ?? (takesOverFiles ? source?.clientAccountId : undefined),
    ...(attachOriginals ? { attachOriginals: true } : {}),
    attachments: email.attachments,
    messageId: email.messageId,
    inReplyTo: email.inReplyTo,
    references: email.references,
    keywords: email.keywords,
    // Its label, for the reply's or forward's classification label.
    headers: labelSourceHeaders(email.headers),
    quoteHeaderHtml: quoteHeader?.html,
    quoteHeaderText: quoteHeader?.text,
    quoteWrapInBlockquote: quoteHeader?.wrapInBlockquote,
  };
}
