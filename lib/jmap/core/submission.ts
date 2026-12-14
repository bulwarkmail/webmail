/**
 * Sending mail (RFC 8621 section 7): the EmailSubmission object and its
 * standard calls.
 */
import type { ChangesResult, ErrorPolicy, GetResult } from './calls';
import { changesOf, getObjects } from './methods';
import { MAIL_CAPABILITY, SUBMISSION_CAPABILITY, usingCapabilities } from './protocol';
import type { JmapTransport } from './transport';

/** An SMTP envelope address with its MAIL FROM or RCPT TO parameters (RFC 8621 section 7). */
export interface JmapEnvelopeAddress {
  email: string;
  parameters?: Record<string, string | null> | null;
}

export interface JmapDeliveryStatus {
  smtpReply: string;
  delivered: 'queued' | 'yes' | 'no' | 'unknown';
  displayed: 'unknown' | 'yes';
}

export interface JmapEmailSubmission {
  id: string;
  identityId: string;
  emailId: string;
  threadId?: string;
  envelope?: { mailFrom: JmapEnvelopeAddress; rcptTo: JmapEnvelopeAddress[] } | null;
  sendAt?: string;
  undoStatus: 'pending' | 'final' | 'canceled';
  deliveryStatus?: Record<string, JmapDeliveryStatus> | null;
  dsnBlobIds?: string[];
  mdnBlobIds?: string[];
}

const SUBMISSION_USING = usingCapabilities(MAIL_CAPABILITY, SUBMISSION_CAPABILITY);

/** EmailSubmission/get of `ids` with `properties`. */
export function getEmailSubmissions<T = JmapEmailSubmission, E = GetResult<T>>(
  t: JmapTransport,
  accountId: string,
  ids: string[],
  properties: string[],
  policy: ErrorPolicy<GetResult<T> | E>,
): Promise<GetResult<T> | E> {
  return getObjects<T, E>(t, 'EmailSubmission', { accountId, ids, properties }, [...SUBMISSION_USING], policy);
}

/** EmailSubmission/changes since `sinceState`. */
export function emailSubmissionChanges<E = ChangesResult>(
  t: JmapTransport,
  accountId: string,
  sinceState: string,
  policy: ErrorPolicy<ChangesResult | E>,
): Promise<ChangesResult | E> {
  return changesOf<E>(t, 'EmailSubmission', { accountId, sinceState }, [...SUBMISSION_USING], policy);
}
