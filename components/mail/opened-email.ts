import { type Email } from "@/lib/jmap/types";
import { mayShareOrigin, originOf } from "@/lib/jmap/core/origin";
import { annotateScheduledEmail } from "@/stores/email/scheduled";
import type { StoreGet } from "@/stores/email/types";

type OpenTarget = { id: string } & Partial<Pick<Email, 'sourceClientAccountId' | 'sourceAccountId'>>;

/**
 * The list row a message being opened stands for. JMAP email ids are only
 * unique per account (RFC 8621 §1.3) and Stalwart hands out overlapping id
 * ranges, so in aggregate views one bare id can name unrelated mails in
 * different accounts. Prefers the clicked object itself (it is the list row)
 * and only falls back to an id lookup that also matches the source stamps,
 * never the first bare-id hit. (#847) A message held that says where it was
 * read, and has no row, stands for itself.
 */
export function listEmailFor(activeEmails: Email[], email: OpenTarget): Partial<Email> | undefined {
  // Nor a row read from elsewhere than the message held.
  const sameId = activeEmails.filter(e => e.id === email.id && mayShareOrigin(email, e));
  return activeEmails.find(e => e === email)
    ?? sameId.find(e =>
      e.sourceClientAccountId === email.sourceClientAccountId
      && e.sourceAccountId === email.sourceAccountId)
    ?? sameId.find(e =>
      (email.sourceClientAccountId === undefined || e.sourceClientAccountId === email.sourceClientAccountId)
      && (email.sourceAccountId === undefined || e.sourceAccountId === email.sourceAccountId))
    ?? (email.sourceClientAccountId || email.sourceAccountId || originOf(email) ? email : undefined);
}

/**
 * What a fetched message lacks and the reader needs: its scheduled send, from
 * the pending submissions or the list row, and the list row's account stamps.
 */
export function stampOpenedEmail(
  get: StoreGet, fullEmail: Email,
  listEmail: Partial<Email> | undefined,
  scheduledSubmissionByEmailId: Parameters<typeof annotateScheduledEmail>[2],
): void {
  // Re-stamp the source reference first so scheduled lookup resolves against
  // the row's login and account, not the primary account.
  if (listEmail?.sourceClientAccountId) {
    fullEmail.accountId = listEmail.accountId;
    fullEmail.accountLabel = listEmail.accountLabel;
    fullEmail.sourceFolder = listEmail.sourceFolder;
  }
  // Only stamped rows are re-stamped. A direct-folder row stays
  // unstamped, since threadKeyFor scopes keys by these stamps.
  fullEmail.sourceAccountId = listEmail?.sourceAccountId;
  fullEmail.sourceClientAccountId = listEmail?.sourceClientAccountId;
  if (listEmail?.keywords) fullEmail.keywords = { ...listEmail.keywords };
  if (listEmail?.mailboxIds) fullEmail.mailboxIds = { ...listEmail.mailboxIds };

  const annotated = annotateScheduledEmail(get, fullEmail, scheduledSubmissionByEmailId);
  if (annotated.isScheduled) {
    fullEmail.scheduledSendAt = annotated.scheduledSendAt;
    fullEmail.emailSubmissionId = annotated.emailSubmissionId;
    fullEmail.scheduledIdentityId = annotated.scheduledIdentityId;
    fullEmail.scheduledUndoStatus = annotated.scheduledUndoStatus;
    fullEmail.scheduledAccountId = annotated.scheduledAccountId;
    fullEmail.isScheduled = true;
    if (listEmail?.isSmimeScheduled) fullEmail.isSmimeScheduled = true;
  } else if (listEmail?.isScheduled) {
    fullEmail.scheduledSendAt = listEmail.scheduledSendAt;
    fullEmail.emailSubmissionId = listEmail.emailSubmissionId;
    fullEmail.scheduledIdentityId = listEmail.scheduledIdentityId;
    fullEmail.scheduledUndoStatus = listEmail.scheduledUndoStatus;
    fullEmail.scheduledAccountId = listEmail.scheduledAccountId;
    fullEmail.isScheduled = true;
    fullEmail.isSmimeScheduled = listEmail.isSmimeScheduled;
  }
}
