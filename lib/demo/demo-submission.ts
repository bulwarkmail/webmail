import type { Email, EmailAddress, ScheduledEmail, SendEmailResult } from '@/lib/jmap/types';
import { generateDemoId } from './demo-utils';
import { withEmlBlob } from './demo-eml';
import { stripMessageIdBrackets } from '@/lib/email-threading';
import type { MessagePriority } from '@/lib/message-priority';
import { outgoingKeywordMap } from '@/lib/outgoing/outgoing-keywords';
import { DemoDomain, type DemoHost } from './demo-domain';

export class DemoSubmission extends DemoDomain {
  private scheduledSubmissions = new Map<string, { id: string; emailId: string; identityId: string; sendAt: string; undoStatus: 'pending' | 'final' | 'canceled'; isSmime: boolean }>();

  constructor(host: DemoHost) {
    super(host);
    for (const s of this.data.scheduled) {
      const id = generateDemoId('submission');
      this.scheduledSubmissions.set(id, { id, emailId: s.emailId, identityId: s.identityId, sendAt: s.sendAt, undoStatus: 'pending', isSmime: false });
    }
  }

  // ── Compose / Send ────────────────────────────────────────────

  async resolveSendAccountId(_fromEmail?: string): Promise<string> {
    return this.host.api.getAccountId();
  }

  async draftBlobIdOf(draftId: string): Promise<string | undefined> {
    return this.data.emails.find((email) => email.id === draftId)?.blobId;
  }

  async isDraftVersion(): Promise<boolean> {
    return true;
  }

  async removeDraftVersion(draftId: string): Promise<boolean> {
    await this.host.api.deleteEmail(draftId);
    return true;
  }

  async createDraft(
    to: string[],
    subject: string,
    body: string,
    cc?: string[],
    bcc?: string[],
    _identityId?: string,
    _fromEmail?: string,
    draftId?: string,
    attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>,
    _fromName?: string,
    htmlBody?: string,
    inReplyTo?: string[],
    references?: string[],
    options?: { priority?: MessagePriority; accountId?: string; previousDraftAccountId?: string; classification?: string | null; keywords?: string[] },
  ): Promise<string> {
    const draftsMb = this.data.mailboxes.find(m => m.role === 'drafts');
    const id = draftId || generateDemoId('email');
    const existing = draftId ? this.data.emails.findIndex(e => e.id === draftId) : -1;

    const email: Email = {
      id, threadId: this.#threadFor(inReplyTo, references),
      mailboxIds: { [draftsMb?.id || this.data.mailboxes[0].id]: true },
      keywords: { ...outgoingKeywordMap(options?.keywords), $seen: true, $draft: true },
      size: body.length,
      receivedAt: new Date().toISOString(),
      from: [this.#fromAddress(_identityId, _fromEmail, _fromName)],
      to: to.map(e => ({ email: e })),
      cc: cc?.length ? cc.map(e => ({ email: e })) : undefined,
      bcc: bcc?.length ? bcc.map(e => ({ email: e })) : undefined,
      subject,
      sentAt: new Date().toISOString(),
      preview: body.substring(0, 200),
      hasAttachment: !!attachments?.length,
      textBody: [{ partId: htmlBody ? 'text' : '1', blobId: generateDemoId('blob'), size: body.length, type: 'text/plain' }],
      htmlBody: htmlBody
        ? [{ partId: 'html', blobId: generateDemoId('blob'), size: htmlBody.length, type: 'text/html' }]
        : [],
      bodyValues: htmlBody
        ? { text: { value: body }, html: { value: htmlBody } }
        : { '1': { value: body } },
      attachments: attachments?.map(a => ({ ...a, partId: generateDemoId('part') })),
      messageId: `<${id}@demo.example.com>`,
      inReplyTo: inReplyTo?.length ? inReplyTo : undefined,
      references: references?.length ? references : undefined,
    };

    if (existing >= 0) {
      this.data.emails[existing] = withEmlBlob(email);
    } else {
      this.data.emails.push(withEmlBlob(email));
    }
    this.host.recalcMailboxCounts();
    return id;
  }

  async sendEmail(
    to: string[],
    subject: string,
    body: string,
    cc?: string[],
    bcc?: string[],
    _identityId?: string,
    _fromEmail?: string,
    draftId?: string,
    _fromName?: string,
    htmlBody?: string,
    attachments?: Array<{ blobId: string; name: string; type: string; size: number; disposition?: 'attachment' | 'inline'; cid?: string }>,
    inReplyTo?: string[],
    references?: string[],
    delayedUntil?: string,
    _envelopeMailFrom?: string,
    options?: { requestReadReceipt?: boolean; requestDsn?: boolean; requireTls?: boolean; priority?: MessagePriority; headers?: Record<string, string>; draftAccountId?: string; noSentCopy?: boolean; labelHeaders?: Record<string, string>; keywords?: string[] },
  ): Promise<SendEmailResult> {
    // Remove draft if updating
    if (draftId) {
      this.data.emails = this.data.emails.filter(e => e.id !== draftId);
    }
    const sentMb = this.data.mailboxes.find(m => m.role === 'sent');
    const email: Email = {
      id: generateDemoId('email'), threadId: this.#threadFor(inReplyTo, references),
      mailboxIds: { [delayedUntil ? (this.data.mailboxes.find(m => m.role === 'drafts')?.id || this.data.mailboxes[0].id) : (sentMb?.id || this.data.mailboxes[0].id)]: true },
      keywords: delayedUntil
        ? { ...outgoingKeywordMap(options?.keywords), $seen: true, $draft: true }
        : { ...outgoingKeywordMap(options?.keywords), $seen: true },
      size: body.length + (htmlBody?.length || 0),
      receivedAt: new Date().toISOString(),
      from: [this.#fromAddress(_identityId, _fromEmail, _fromName)],
      to: to.map(e => ({ email: e })),
      cc: cc?.length ? cc.map(e => ({ email: e })) : undefined,
      bcc: bcc?.length ? bcc.map(e => ({ email: e })) : undefined,
      subject,
      sentAt: new Date().toISOString(),
      preview: body.substring(0, 200),
      hasAttachment: !!attachments?.length,
      textBody: [{ partId: '1', blobId: generateDemoId('blob'), size: body.length, type: 'text/plain' }],
      htmlBody: htmlBody ? [{ partId: '2', blobId: generateDemoId('blob'), size: htmlBody.length, type: 'text/html' }] : [],
      bodyValues: htmlBody ? { '1': { value: body }, '2': { value: htmlBody } } : { '1': { value: body } },
      attachments: attachments?.map(a => ({ ...a, partId: generateDemoId('part') })),
      messageId: `<${generateDemoId('msg')}@demo.example.com>`,
      inReplyTo: inReplyTo?.length ? inReplyTo : undefined,
      references: references?.length ? references : undefined,
    };
    this.data.emails.push(withEmlBlob(email));
    let emailSubmissionId: string | undefined;
    if (delayedUntil) {
      emailSubmissionId = generateDemoId('submission');
      this.scheduledSubmissions.set(emailSubmissionId, {
        id: emailSubmissionId,
        emailId: email.id,
        identityId: _identityId || this.data.identities[0]?.id || 'demo-identity',
        sendAt: delayedUntil,
        undoStatus: 'pending',
        isSmime: false,
      });
    }
    this.host.recalcMailboxCounts();
    return delayedUntil
      ? { scheduled: true, emailId: email.id, emailSubmissionId, sendAt: delayedUntil }
      : { scheduled: false, emailId: email.id };
  }

  /**
   * The thread a new message joins. A server threads a reply by In-Reply-To
   * and References, so the reply shows up in the conversation it answers;
   * without a known parent the message starts a thread of its own.
   */
  #threadFor(inReplyTo?: string[], references?: string[]): string {
    const wanted = new Set([...(inReplyTo ?? []), ...(references ?? [])].map(stripMessageIdBrackets));
    const parent = wanted.size > 0
      ? this.data.emails.find(e => e.messageId && wanted.has(stripMessageIdBrackets(e.messageId)))
      : undefined;
    return parent?.threadId ?? generateDemoId('thread');
  }

  /** The From address of new mail: the chosen identity, else the account's own address. */
  #fromAddress(identityId?: string, fromEmail?: string, fromName?: string): EmailAddress {
    const identity = identityId ? this.data.identities.find(i => i.id === identityId) : undefined;
    if (identity) return { name: identity.name, email: identity.email };
    if (fromEmail) return { name: fromName || this.data.self.name, email: fromEmail };
    return { ...this.data.self };
  }

  // ── S/MIME raw-email helpers ──────────────────────────────────

  async importRawEmail(): Promise<string> { return generateDemoId('email'); }
  async copyEmailAcrossAccounts(): Promise<string> { return generateDemoId('email'); }
  async submitEmail(): Promise<void> { /* no-op */ }
  async submitRawEmail(blob: Blob,
    identityId: string,
    delayedUntil?: string,
    _envelopeRecipients?: string[],): Promise<SendEmailResult> {
    const emailId = generateDemoId('email');
    let emailSubmissionId: string | undefined;
    if (delayedUntil) {
      emailSubmissionId = generateDemoId('submission');
      this.scheduledSubmissions.set(emailSubmissionId, { id: emailSubmissionId, emailId, identityId, sendAt: delayedUntil, undoStatus: 'pending', isSmime: true });
    }
    return delayedUntil ? { scheduled: true, emailId, emailSubmissionId, sendAt: delayedUntil, isSmime: true } : { scheduled: false, emailId, isSmime: true };
  }
  async sendRawEmail(_blob?: Blob, identityId = 'demo-identity-primary', _sentMailboxId?: string, _draftMailboxId?: string, delayedUntil?: string, _envelopeRecipients?: string[]): Promise<SendEmailResult> {
    const emailId = generateDemoId('email');
    const draftsMailbox = this.data.mailboxes.find(m => m.role === 'drafts');
    const sentMailbox = this.data.mailboxes.find(m => m.role === 'sent');
    const email: Email = {
      id: emailId,
      threadId: generateDemoId('thread'),
      mailboxIds: { [(delayedUntil ? draftsMailbox?.id : sentMailbox?.id) || this.data.mailboxes[0].id]: true },
      keywords: delayedUntil ? { $seen: true, $draft: true } : { $seen: true },
      size: 1024,
      receivedAt: new Date().toISOString(),
      from: [this.#fromAddress(identityId)],
      to: [],
      subject: 'S/MIME message',
      preview: 'Signed/encrypted demo message',
      hasAttachment: false,
    };
    this.data.emails.push(withEmlBlob(email));
    let emailSubmissionId: string | undefined;
    if (delayedUntil) {
      emailSubmissionId = generateDemoId('submission');
      this.scheduledSubmissions.set(emailSubmissionId, { id: emailSubmissionId, emailId, identityId, sendAt: delayedUntil, undoStatus: 'pending', isSmime: true });
    }
    this.host.recalcMailboxCounts();
    return delayedUntil ? { scheduled: true, emailId, emailSubmissionId, sendAt: delayedUntil, isSmime: true } : { scheduled: false, emailId, isSmime: true };
  }

  async getScheduledEmails(limit = 50, position = 0, _options?: { batch?: boolean }): Promise<{ emails: ScheduledEmail[]; hasMore: boolean; total: number; nextPosition: number }> {
    const pending = Array.from(this.scheduledSubmissions.values())
      .filter(s => s.undoStatus === 'pending')
      .sort((a, b) => new Date(a.sendAt).getTime() - new Date(b.sendAt).getTime());
    const page = pending.slice(position, position + limit);
    const emails = page.map((submission) => {
      const email = this.data.emails.find(e => e.id === submission.emailId);
      if (!email) return null;
      return {
        ...email,
        scheduledSendAt: submission.sendAt,
        emailSubmissionId: submission.id,
        scheduledIdentityId: submission.identityId,
        scheduledUndoStatus: submission.undoStatus,
        isScheduled: true,
        isSmimeScheduled: submission.isSmime,
      } satisfies ScheduledEmail;
    }).filter((email): email is ScheduledEmail => email !== null);
    const nextPosition = position + page.length;
    return { emails, hasMore: nextPosition < pending.length, total: pending.length, nextPosition };
  }

  async cancelEmailSubmission(submissionId: string): Promise<void> {
    const submission = this.scheduledSubmissions.get(submissionId);
    if (submission) submission.undoStatus = 'canceled';
  }

  async rescheduleEmailSubmission(submissionId: string, emailId: string, identityId: string, delayedUntil: string): Promise<SendEmailResult> {
    await this.host.api.cancelEmailSubmission(submissionId);
    const replacement = generateDemoId('submission');
    this.scheduledSubmissions.set(replacement, { id: replacement, emailId, identityId, sendAt: delayedUntil, undoStatus: 'pending', isSmime: false });
    return { scheduled: true, emailId, emailSubmissionId: replacement, sendAt: delayedUntil };
  }

  // The demo has no submission limit to keep under.
  async destroyEmailSubmissions(): Promise<string[]> { return []; }
  async pruneEmailSubmissions(): Promise<number> { return 0; }

  // Mirrors JMAPClient.restoreEmailToDraft: the third parameter is ignored and
  // the message ends up in Drafts only (full mailboxIds replacement).
  async restoreEmailToDraft(emailId: string, draftMailboxId: string, _sentMailboxId?: string): Promise<void> {
    const email = this.data.emails.find(e => e.id === emailId);
    if (!email) return;
    email.mailboxIds = { [draftMailboxId]: true };
    email.keywords.$draft = true;
    this.host.recalcMailboxCounts();
  }
}
