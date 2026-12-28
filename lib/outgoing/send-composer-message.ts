import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { SendEmailResult } from '@/lib/jmap/types';
import type { EmailStore } from '@/stores/email/types';
import { composerSendOptions, type ComposerSendExtras } from '@/lib/outgoing/composer-send-options';

/** The message a composer hands its host's onSend. */
export interface ComposerMessage extends ComposerSendExtras {
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  body: string;
  htmlBody?: string;
  linkedSignatureImages?: string[];
  draftId?: string;
  fromEmail?: string;
  fromName?: string;
  identityId?: string;
  envelopeMailFrom?: string;
  attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>;
  inReplyTo?: string[];
  references?: string[];
  delayedUntil?: string;
  /** The id plugins know this composer by, for onAfterEmailSend. */
  composerId?: string;
  /** "File in folder": file the message and the original it answers here. */
  fileInMailboxId?: string;
}

/**
 * Sends what a composer wrote through `client`, with the composer's whole
 * options (composerSendOptions). Every host of the composer (the mail page,
 * a Pro compose tab) sends this way.
 */
export function sendComposerMessage(
  sendEmail: EmailStore['sendEmail'],
  client: IJMAPClient,
  data: ComposerMessage,
): Promise<SendEmailResult> {
  return sendEmail(
    client, data.to, data.subject, data.body, data.cc, data.bcc, data.identityId, data.fromEmail,
    data.draftId, data.fromName, data.htmlBody, data.attachments, data.inReplyTo, data.references,
    data.delayedUntil, data.envelopeMailFrom, composerSendOptions(data),
  );
}
