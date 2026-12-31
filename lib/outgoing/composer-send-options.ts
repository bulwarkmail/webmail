import type { MessagePriority } from '@/lib/message-priority';

/**
 * The message a reply or forward answers, flagged once the message is
 * delivered. A send kept in the offline outbox carries it there, so the
 * flag goes on only when the outbox delivers it.
 */
export interface ReplyAnswer {
  emailId: string;
  keyword: '$answered' | '$forwarded';
  /** The login the message is in. */
  login?: string;
  /** Its JMAP account, when not the login's own. */
  accountId?: string;
}

/** What the composer's onSend hands its host beyond the message itself. */
export interface ComposerSendExtras {
  requestReadReceipt?: boolean;
  /** Ask for SMTP delivery status notifications (RFC 3461). */
  requestDsn?: boolean;
  /** Refuse delivery over an unencrypted hop (RFC 8689 REQUIRETLS). */
  requireTls?: boolean;
  /** Importance / X-Priority, absent for normal (#970). */
  priority?: MessagePriority;
  /** Extra headers plugins added in onTransformOutgoingEmail. */
  headers?: Record<string, string>;
  /** The classification label's headers, written after the plugin headers. */
  labelHeaders?: Record<string, string>;
  /** The login that owns the selected identity, even after an account switch. */
  localAccountId?: string;
  /** The account the draft lives in, when different from the login’s own. */
  draftAccountId?: string;
  /** The blob id the draft had when it was opened (ComposerDraftData.draftBlobId). */
  draftBlobId?: string;
  /** Keywords plugins set for the Sent copy (lib/outgoing/outgoing-keywords.ts). */
  keywords?: string[];
  /** The message this one answers, for the offline outbox. */
  answers?: ReplyAnswer;
}

/**
 * The options object of useEmailStore.sendEmail for a composer send. Every
 * host of the composer (the mail page, a Pro compose tab) passes it whole,
 * so none drops the read receipt, DSN, REQUIRETLS, priority, plugin headers
 * and keywords, or the classification label: the Pro tab used to send without them.
 */
export function composerSendOptions(data: ComposerSendExtras): ComposerSendExtras & { outbox: true } {
  return {
    // Every step of the send ran at Send, so offline mode may keep the
    // finished message in its outbox (#523).
    outbox: true,
    requestReadReceipt: data.requestReadReceipt,
    requestDsn: data.requestDsn,
    requireTls: data.requireTls,
    priority: data.priority,
    headers: data.headers,
    labelHeaders: data.labelHeaders,
    localAccountId: data.localAccountId,
    draftAccountId: data.draftAccountId,
    ...(data.draftBlobId ? { draftBlobId: data.draftBlobId } : {}),
    ...(data.keywords?.length ? { keywords: data.keywords } : {}),
    ...(data.answers ? { answers: data.answers } : {}),
  };
}
