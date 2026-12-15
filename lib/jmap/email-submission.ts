/**
 * Sending mail (RFC 8621 section 7): the SMTP envelope of a submission,
 * what a send request's answer says, the errors a send ends in, and which
 * submission records may go.
 */
import { call, type Call } from "./core/batch";
import { answerFor } from './core/calls';
import type { JmapErrorInfo } from './core/errors';
import type { JmapResponse } from './core/protocol';
import type { DeliveryStatus, Email, EmailAddress, EmailSubmission, RejectedRecipient } from './types';
import type { MessagePriority } from '@/lib/message-priority';
import { splitMailbox } from '@/lib/rfc5322-mailbox';
import { generateUUID } from '@/lib/uuid';

/** A scheduled send later than the server's hold limit. */
export class ScheduleTooLateError extends Error {
  constructor(readonly maxSeconds?: number) {
    super('Scheduled send time is later than the server allows');
    this.name = 'ScheduleTooLateError';
  }
}

/**
 * The server refused a new EmailSubmission with `overQuota`, and removing the
 * records that can no longer be cancelled did not make room. Stalwart 1.0
 * counts every record, whatever its status or age, against `maxSubmissions`
 * (500 by default) - not to be confused with Email/set's `overQuota`, which
 * means the mailbox storage is full.
 */
export class SubmissionQuotaError extends Error {
  readonly jmapType = 'overQuota';
  constructor(
    /** The server's own description, if it gave one. */
    readonly description?: string,
    /**
     * The submission account is on Stalwart (`urn:stalwart:jmap`), whose
     * limit is the count of submission records. Another server's overQuota
     * may stand for any sending limit.
     */
    readonly countsRecords = false,
  ) {
    super(description || 'There are too many email submissions');
    this.name = 'SubmissionQuotaError';
  }
}

/**
 * "Send now" or "Reschedule" found the original submission no longer pending
 * after making room for its replacement, which can take a while: it went out
 * (`sent`), or was cancelled or removed elsewhere. No replacement was made.
 */
export class NoLongerScheduledError extends Error {
  constructor(readonly sent: boolean) {
    super(sent ? 'The scheduled message was already sent' : 'The message is no longer scheduled');
    this.name = 'NoLongerScheduledError';
  }
}

/**
 * How often the background prune may sweep one account's submission records
 * (see JMAPClient.pruneEmailSubmissions).
 */
export const SUBMISSION_PRUNE_INTERVAL_MS = 10 * 60 * 1000;

/**
 * How long an account where making room found nothing that could go is not
 * searched again for an automatic read receipt; see makeRoomForSubmission.
 */
export const SUBMISSION_ROOM_RECHECK_MS = 5 * 60 * 1000;

/** Upper bound on the pages one prune or change-log walk reads. */
export const SUBMISSION_SCAN_MAX_PAGES = 40;

/**
 * Stalwart advertises `maxDelayedSend` as a fixed 30 days, while its MTA
 * rejects any hold beyond the `futureRelease` limit, 7 days by default,
 * with "501 5.5.4 Requested hold time exceeds maximum of N seconds".
 */
export const STALWART_ADVERTISED_MAX_DELAYED_SEND = 30 * 24 * 60 * 60;

export const STALWART_DEFAULT_MAX_HOLD = 7 * 24 * 60 * 60;

/** The hold limit named in a rejected submission, if that was the reason. */
export function parseHoldLimit(description: string | undefined): number | null {
  const m = description?.match(/hold time exceeds maximum of (\d+) seconds/i);
  return m ? Number(m[1]) : null;
}

/**
 * The method errors of a send request. JMAP names a failed call `"error"`
 * (RFC 8620 §3.6.2), not `"<Method>/error"`. An error after a created
 * EmailSubmission comes from its implicit onSuccessUpdateEmail /
 * onSuccessDestroyEmail call: the message has already left, so it is a filing
 * problem, not a failed send (reporting it as one invites a duplicate resend).
 *
 * A refused create ahead of the submission (the Email/set or Email/import of
 * the message itself) is the failure: the submission's `#creationId` then points at
 * nothing and Stalwart fails the whole call with "Invalid reference to
 * non-existing object", which says nothing about why the message was refused.
 */
export function sendMethodErrors(
  methodResponses: JmapResponse['methodResponses'] | undefined,
): { failure?: JmapErrorInfo; filing?: JmapErrorInfo } {
  let submitted = false;
  let failure: JmapErrorInfo | undefined;
  let filing: JmapErrorInfo | undefined;
  for (const [name, result] of methodResponses ?? []) {
    if (name === 'EmailSubmission/set' && Object.keys(result?.created ?? {}).length > 0) {
      submitted = true;
    } else if (!submitted && name !== 'EmailSubmission/set' && name !== 'error') {
      const refused = Object.values((result?.notCreated ?? {}) as Record<string, JmapErrorInfo>)[0];
      if (refused) failure ??= refused;
    } else if (name === 'error') {
      if (submitted) filing ??= result;
      else failure ??= result;
    }
  }
  return { failure, filing };
}

/** Call id of the deliveryStatus read-back that rides along with a send. */
const DELIVERY_STATUS_CALL_ID = 'deliveryStatus';

/**
 * Reads back the deliveryStatus of the submission an earlier call of the same
 * request creates as `creationId`. Stalwart runs RCPT TO while creating the
 * submission - for a held send as well, only the delivery waits - and records
 * a refused recipient on it as delivered "no" instead of failing the create,
 * so the set response alone reads as a success - even when every recipient
 * was refused and nothing was queued (#1123). Stalwart answers this way to a
 * relay it doesn't allow ("550 5.1.2 Relay not allowed.") and to a throttle
 * that is used up ("452 4.4.5 Rate limit exceeded, try again later."), on
 * 0.16 and 1.0 alike.
 *
 * A creation-id reference (RFC 8620 §5.3), not a `#ids` result reference:
 * Stalwart does not evaluate result references into /set responses.
 */
export function deliveryStatusCall(accountId: string, creationId: string): Call {
  return call('EmailSubmission/get', {
    accountId,
    ids: [`#${creationId}`],
    properties: ['deliveryStatus'],
  }, DELIVERY_STATUS_CALL_ID);
}

/**
 * Splits the deliveryStatus read-back off a send response. It only reports:
 * an error from it (a failed set leaves its back-reference dangling) must not
 * be taken for a failed send or a filing problem by sendMethodErrors.
 */
export function takeDeliveryStatus(response: JmapResponse): {
  response: JmapResponse;
  deliveryStatus?: Record<string, DeliveryStatus>;
} {
  const entry = answerFor(response, DELIVERY_STATUS_CALL_ID);
  if (!entry) return { response };
  const [name, result] = entry;
  return {
    response: {
      ...response,
      methodResponses: response.methodResponses.filter(([, , callId]) => callId !== DELIVERY_STATUS_CALL_ID),
    },
    deliveryStatus: name === 'EmailSubmission/get' ? (result?.list?.[0]?.deliveryStatus ?? undefined) : undefined,
  };
}

/**
 * The recipients a submission's deliveryStatus (RFC 8621 §7) marks as not
 * delivered, and whether that is all of them - then the message went nowhere.
 */
export function rejectedRecipients(deliveryStatus: Record<string, DeliveryStatus> | null | undefined): {
  rejected: RejectedRecipient[];
  all: boolean;
} {
  const entries = Object.entries(deliveryStatus ?? {});
  const rejected = entries
    .filter(([, status]) => status?.delivered === 'no')
    .map(([email, status]) => ({ email, smtpReply: status.smtpReply?.trim() ?? '' }));
  return { rejected, all: rejected.length > 0 && rejected.length === entries.length };
}

/** "a@example.com (550 5.1.2 Mailbox does not exist.), b@example.com" */
export function formatRejectedRecipients(recipients: RejectedRecipient[]): string {
  return recipients.map(({ email, smtpReply }) => (smtpReply ? `${email} (${smtpReply})` : email)).join(', ');
}

/** The server refused every recipient of a send, so nothing went out. */
export class RecipientsRejectedError extends Error {
  constructor(readonly recipients: RejectedRecipient[]) {
    super(`The server rejected every recipient: ${formatRejectedRecipients(recipients)}`);
    this.name = 'RecipientsRejectedError';
  }
}

/**
 * The send request came back without an EmailSubmission, or without an answer
 * at all: nothing confirms the message left, and it may still have. The draft
 * is kept. `reason` is the failure that cost the answer, when there was one.
 */
export class SendUnconfirmedError extends Error {
  constructor(readonly keepsCopy = true, readonly reason?: unknown) {
    super(keepsCopy
      ? 'Send confirmation was not received. Check Sent before sending again. Your draft has been kept.'
      : 'Send confirmation was not received.');
    this.name = 'SendUnconfirmedError';
  }
}

// Refusals that come before anything runs: the client never sent the request
// (offline, still waiting out a rate limit, a login it won't try again), or
// the server turned it away as a whole. RequestNotSentError: it waited too
// long for a free connection to the server and never left the client.
const NEVER_RAN = new Set(['OfflineUnavailableError', 'SendNotStartedError', 'RateLimitError', 'CredentialsRefusedError', 'AccountUnavailableError', 'RequestNotSentError']);

/**
 * Whether a request that failed without an answer certainly never ran on the
 * server: one the client refused to send, or a 4xx for the request as a whole
 * (JMAP's request-level errors, a 429, a 401). Everything else may come after
 * the server took it: a dropped connection, a timeout, a 5xx from the server
 * or a proxy in front of it, an answer that isn't JSON. fetch() rejects with
 * the same TypeError for a connection refused before the request left (DNS,
 * no route) and one dropped after it, so that one counts as "may have".
 */
export function requestNeverRan(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if (NEVER_RAN.has(error.name)) return true;
  return error.name !== 'GatewayError' && /^Request failed: 4\d\d\b/.test(error.message);
}

/**
 * What a send request that failed without an answer ends in: the error itself
 * when nothing ran, else SendUnconfirmedError with it as the reason.
 */
export function submissionFailure(error: unknown, keepsCopy = true): unknown {
  return requestNeverRan(error) ? error : new SendUnconfirmedError(keepsCopy, error);
}

/** The SetError an EmailSubmission/set create came back with, if it failed that way. */
export function submissionCreateError(response: JmapResponse, creationId: string): JmapErrorInfo | undefined {
  return response.methodResponses
    ?.find(([name]) => name === 'EmailSubmission/set')?.[1]?.notCreated?.[creationId];
}

export function submissionDestroyCall(ids: string[], accountId: string, callId: string): Call {
  return call('EmailSubmission/set', { accountId, destroy: ids }, callId);
}

/**
 * The ids an EmailSubmission/set destroy removed. `notFound` means the record
 * is gone already - another tab or device got there first - which is what the
 * caller wanted. Any other failure is only logged: a leftover record costs
 * quota, never mail.
 */
export function readSubmissionDestroy(response: JmapResponse, callId: string): string[] {
  const [name, result] = answerFor(response, callId) ?? [];
  if (name !== 'EmailSubmission/set') {
    console.warn('[EmailSubmission] destroy failed:', result);
    return [];
  }
  const failures = Object.entries((result?.notDestroyed ?? {}) as Record<string, JmapErrorInfo>)
    .filter(([, error]) => error?.type !== 'notFound');
  if (failures.length > 0) {
    console.warn('[EmailSubmission] not destroyed:', Object.fromEntries(failures));
  }
  return Array.isArray(result?.destroyed) ? result.destroyed as string[] : [];
}

/**
 * The submissions that can no longer be cancelled, going by the undoStatus
 * EmailSubmission/get reports: canceled ones, and final ones whose sendAt has
 * passed. Stalwart computes that status from its queue on every version, so
 * it is the one to trust - unlike the status a create returns (0.16.10-0.16.16
 * say final for a held send) or the query's undoStatus filter (0.16.6-0.16.16
 * match the stored status). A pending submission is never among them, whatever
 * its sendAt: the queue still holds its mail, held or retrying, and without
 * the record it could no longer be cancelled - while destroying it would not
 * stop the delivery either.
 */
export function prunableSubmissionIds(
  submissions: Array<Pick<EmailSubmission, 'id' | 'sendAt' | 'undoStatus'>>,
  now: number,
): string[] {
  return submissions
    .filter((submission) => {
      if (submission.undoStatus === 'canceled') return true;
      if (submission.undoStatus !== 'final' || !submission.sendAt) return false;
      const sendAt = Date.parse(submission.sendAt);
      return Number.isFinite(sendAt) && sendAt <= now;
    })
    .map((submission) => submission.id);
}

const PKCS7_MIME = new Set(['application/pkcs7-mime', 'application/x-pkcs7-mime']);

const PKCS7_SIGNATURE = new Set(['application/pkcs7-signature', 'application/x-pkcs7-signature']);

const mediaType = (type: string | undefined): string => (type ?? '').split(';')[0].trim().toLowerCase();

/**
 * Whether a scheduled message is S/MIME as a whole, which a cancelled send
 * can't bring back as a draft: the plugin has to sign or encrypt it again.
 * The message's own type decides, as in the S/MIME plugin, which builds
 * and reads S/MIME at the top level only:
 *
 * - encrypted or opaque signed: the message itself is application/pkcs7-mime;
 * - detached signed: the message itself is multipart/signed and holds a
 *   pkcs7 signature part;
 * - without a body structure from the server: every attachment listed is
 *   pkcs7-mime.
 *
 * A pkcs7 type further down decides nothing: a certificate chain (.p7b),
 * the smime.p7s of a forwarded signed message, a .p7m file sent along or a
 * signed part inside another multipart belong to an ordinary message,
 * which "Cancel and edit" has to restore, not delete.
 */
export function isSmimeEmail(email: Pick<Email, 'bodyStructure' | 'attachments'>): boolean {
  const root = email.bodyStructure;
  if (!root) {
    const attachments = email.attachments ?? [];
    return attachments.length > 0 && attachments.every((att) => PKCS7_MIME.has(mediaType(att.type)));
  }
  if (PKCS7_MIME.has(mediaType(root.type))) return true;
  return mediaType(root.type) === 'multipart/signed'
    && (root.subParts ?? []).some((sub) => PKCS7_SIGNATURE.has(mediaType(sub.type)));
}

// Generate a Message-ID for outgoing mail (bare msg-id, no angle brackets, per
// RFC 8621 §4.1.2.3). Without one the server synthesizes it from its OS
// hostname, which leaks internal names (e.g. @ip-10-0-12-97.ec2.internal) into
// headers — an anti-spam signal and an information disclosure. Use the sender's
// domain instead, matching what receivers expect a Message-ID to look like.
export function generateMessageId(fromEmail: string): string {
  const at = fromEmail.lastIndexOf('@');
  const domain = at > 0 ? fromEmail.slice(at + 1) : 'localhost';
  // FTM fix (2026-08-22): crypto.randomUUID() only exists in SECURE contexts (https/localhost).
  // On a plain-http LAN origin it is undefined, so this line threw AFTER the draft was saved and
  // BEFORE EmailSubmission/set — send silently failed with drafts piling up. generateUUID() from
  // lib/uuid falls back to crypto.getRandomValues, which insecure contexts do provide.
  return `${Date.now().toString(36)}.${generateUUID()}@${domain}`;
}

export function normalizeEnvelopeRecipients(recipients?: Array<string | EmailAddress>): Array<{ email: string }> {
  // The JMAP envelope rcptTo/mailFrom take a bare addr-spec, not an RFC 5322
  // mailbox. `to`/`cc`/`bcc` may arrive as "Name <addr>"; strip the display
  // name or the submission validator rejects the whole envelope (#…).
  return (recipients || [])
    .map((recipient) => typeof recipient === 'string' ? splitMailbox(recipient).email : recipient.email)
    .map((email) => email.trim())
    .filter(Boolean)
    .map((email) => ({ email }));
}

/**
 * Per-message SMTP submission options (RFC 8621 §7.1 envelope parameters).
 * `requestDsn` asks the next hops for delivery status notifications (RFC
 * 3461 NOTIFY / RET); `requireTls` refuses relaying over an unencrypted hop
 * (RFC 8689 REQUIRETLS). Both need the matching entry in the account's
 * `submissionExtensions`; see JMAPClient.supportsSubmissionExtension.
 */
export interface SubmissionSendOptions {
  requestReadReceipt?: boolean;
  requestDsn?: boolean;
  requireTls?: boolean;
  /** Importance / X-Priority headers (#970); see lib/message-priority.ts. */
  priority?: MessagePriority;
  /** Extra headers plugins added; see lib/outgoing/custom-headers.ts. */
  headers?: Record<string, string>;
  /** The account the replaced draft (`draftId`) lives in; default the primary. */
  draftAccountId?: string;
  /**
   * Leave no copy in Sent: the copy made for the send is destroyed once it
   * has gone (a phishing report, which the user doesn't keep).
   */
  noSentCopy?: boolean;
  /**
   * Classification label headers (lib/outgoing/classification.ts) as
   * Email/set create properties. Written after `headers`; a plugin header
   * of the same name is dropped, so a plugin can't change the label.
   */
  labelHeaders?: Record<string, string>;
  /**
   * Custom keywords plugins set in onTransformOutgoingEmail, on the created
   * message and so on its copy in Sent (lib/outgoing/outgoing-keywords.ts;
   * checked again here).
   */
  keywords?: string[];
}

/** The MAIL FROM / RCPT TO parameters the options translate to. */
export function submissionEnvelopeParameters(options: SubmissionSendOptions | undefined, holdForSeconds?: number): {
  mailFrom: Record<string, string | null>;
  rcptTo: Record<string, string | null>;
} {
  const mailFrom: Record<string, string | null> = {};
  const rcptTo: Record<string, string | null> = {};
  if (holdForSeconds) mailFrom.HOLDFOR = String(holdForSeconds);
  if (options?.requireTls) mailFrom.REQUIRETLS = null;
  if (options?.requestDsn) {
    // Return the headers only (not the full message) with the notification.
    mailFrom.RET = 'HDRS';
    rcptTo.NOTIFY = 'SUCCESS,FAILURE,DELAY';
  }
  return { mailFrom, rcptTo };
}

export function createDelayedSubmissionEnvelope(fromEmail: string, holdForSeconds?: number, recipients?: Array<string | EmailAddress>, options?: SubmissionSendOptions): Record<string, unknown> | undefined {
  const parameters = submissionEnvelopeParameters(options, holdForSeconds);
  // Raw sends (S/MIME) leave Bcc out of the message, so the server cannot
  // derive those recipients from the headers. Explicit recipients always
  // need an envelope, even without SMTP parameters (#1206).
  const recipientList = normalizeEnvelopeRecipients(recipients);
  if (Object.keys(parameters.mailFrom).length === 0 && Object.keys(parameters.rcptTo).length === 0 && recipientList.length === 0) return undefined;
  const rcptTo = recipientList.map((r) =>
    Object.keys(parameters.rcptTo).length > 0 ? { ...r, parameters: parameters.rcptTo } : r,
  );
  return {
    mailFrom: {
      email: fromEmail,
      ...(Object.keys(parameters.mailFrom).length > 0 ? { parameters: parameters.mailFrom } : {}),
    },
    rcptTo,
  };
}

export type EnvelopeAddress = { email: string; parameters?: Record<string, string | null> | null };

/**
 * The envelope of a submission that replaces `original` (reschedule, Send
 * now): MAIL FROM and RCPT TO keep the parameters the original asked for
 * (RET, NOTIFY, REQUIRETLS ...), and only the hold changes (#1987).
 */
export function rescheduledEnvelope(
  fromEmail: string,
  holdForSeconds: number | undefined,
  original: { mailFrom?: EnvelopeAddress | null; rcptTo?: EnvelopeAddress[] | null } | undefined,
  recipients: Array<string | EmailAddress>,
): Record<string, unknown> | undefined {
  const mailFromParameters: Record<string, string | null> = Object.fromEntries(
    Object.entries(original?.mailFrom?.parameters ?? {}).filter(([key]) => !/^HOLD(?:FOR|UNTIL)$/i.test(key)),
  );
  if (holdForSeconds) mailFromParameters.HOLDFOR = String(holdForSeconds);
  const rcptTo = original?.rcptTo?.length
    ? original.rcptTo.map((rcpt) => (rcpt.parameters && Object.keys(rcpt.parameters).length > 0
      ? { email: rcpt.email, parameters: rcpt.parameters }
      : { email: rcpt.email }))
    : normalizeEnvelopeRecipients(recipients);
  if (Object.keys(mailFromParameters).length === 0 && rcptTo.length === 0) return undefined;
  return {
    mailFrom: {
      email: fromEmail,
      ...(Object.keys(mailFromParameters).length > 0 ? { parameters: mailFromParameters } : {}),
    },
    rcptTo,
  };
}

export type SubmissionCapability = {
  maxDelayedSend?: number;
  submissionExtensions?: unknown;
};

/** An identity address that is exactly `from` (both lower-cased by the caller or here). */
export function identityEmailMatchesExactly(identityEmail: string | undefined, from: string): boolean {
  return !!identityEmail && identityEmail.toLowerCase() === from;
}

/** An identity address `from` is a sub-address of (team+tag@ for team@, with the common "+" / "-" delimiters). */
export function identityEmailIsSubAddressOf(identityEmail: string | undefined, from: string): boolean {
  if (!identityEmail) return false;
  const [idLocal, idDomain] = identityEmail.toLowerCase().split('@');
  const [fromLocal, fromDomain] = from.split('@');
  if (!idDomain || !fromDomain || idDomain !== fromDomain || idLocal === '*') return false;
  return fromLocal.startsWith(`${idLocal}+`) || fromLocal.startsWith(`${idLocal}-`);
}

/** A wildcard identity for the domain of `from` (RFC 8621 §6, "*@example.com"). */
export function identityEmailIsWildcardFor(identityEmail: string | undefined, from: string): boolean {
  if (!identityEmail) return false;
  const [idLocal, idDomain] = identityEmail.toLowerCase().split('@');
  return idLocal === '*' && !!idDomain && idDomain === from.split('@')[1];
}
