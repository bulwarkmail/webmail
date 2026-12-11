import type { Email } from '@/lib/jmap/types';
import { stripMessageIdBrackets } from '@/lib/email-threading';
import { messageIdsOf } from '@/lib/reply-drafts';
import { isSelfSent } from '@/lib/reply-recipients';
import { hasForwardPrefix } from '@/lib/subject-prefix';

/**
 * When the user replied to or forwarded a message, for the reader's "You
 * replied to this message on <date>." (#2081). $answered and $forwarded
 * carry no time, so the time is the sentAt of the user's own message that
 * answers this one directly: its In-Reply-To names it, or it closes its
 * References. A forward is told from a reply by its subject prefix (Fwd:,
 * WG:, ...). Bulwark's own forwards carry neither header and get no date.
 */

/** What is read of a message that may be one of the user's answers. */
export type OwnResponseCandidate = Pick<Email, 'from' | 'sentAt' | 'receivedAt' | 'subject' | 'inReplyTo' | 'references' | 'keywords'>;

export interface OwnResponseDates {
  repliedAt: string | null;
  forwardedAt: string | null;
}

function answersDirectly(candidate: OwnResponseCandidate, messageIds: string[]): boolean {
  const lastReference: string | undefined = candidate.references?.at(-1);
  const parents: string[] = [...(candidate.inReplyTo ?? []), ...(lastReference ? [lastReference] : [])];
  return parents.some((id) => messageIds.includes(stripMessageIdBrackets(id)));
}

function laterOf(current: string | null, next: string): string {
  return current !== null && Date.parse(current) >= Date.parse(next) ? current : next;
}

/** The newest reply and the newest forward among `candidates` that the user sent in answer to `message`. */
export function findOwnResponseDates(
  message: Pick<Email, 'messageId'>,
  candidates: readonly OwnResponseCandidate[],
  ownEmails: string[],
): OwnResponseDates {
  const messageIds: string[] = messageIdsOf(message);
  const dates: OwnResponseDates = { repliedAt: null, forwardedAt: null };
  for (const candidate of candidates) {
    if (candidate.keywords?.$draft || !isSelfSent(candidate, ownEmails) || !answersDirectly(candidate, messageIds)) continue;
    const sentAt: string = candidate.sentAt ?? candidate.receivedAt;
    if (hasForwardPrefix(candidate.subject)) dates.forwardedAt = laterOf(dates.forwardedAt, sentAt);
    else dates.repliedAt = laterOf(dates.repliedAt, sentAt);
  }
  return dates;
}
