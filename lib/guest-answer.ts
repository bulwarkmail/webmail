import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent, GuestAnswer, GuestAnswerOutcome, GuestAnswerReport } from '@/lib/jmap/types';
import { isMailGone, reloadOwnCopies } from '@/lib/invitation-update';

// A guest's answer that came by mail, on a server that writes it into the
// user's event when asked to (CalendarEvent/takeOver, Legacy Proxy). Stalwart
// does it by itself when the mail arrives. The server compares the sender
// with the guest the stored event has; whether the sender can be believed is
// the caller's to judge (getInvitationTrustAssessment).

/** What the answers in `blobId`, the calendar part of a mail, are to the user's event. Null when the server has no such check, `gone` when the mail was deleted, `failed` when it gave no answer. */
export async function checkGuestAnswer(client: IJMAPClient, blobId: string): Promise<GuestAnswerReport | 'failed' | 'gone' | null> {
  try {
    return await client.takeOverGuestAnswer(blobId, { onlyCheck: true });
  } catch (error) {
    return isMailGone(error) ? 'gone' : 'failed';
  }
}

/**
 * Writes the answers in the mail part `blobId` into the user's event, which
 * `reply` names, and reads the event again. The report says what became of
 * them: the event may have changed since the check. Throws when the server
 * didn't do it, not when only the reading failed.
 */
export async function takeOverGuestAnswer(
  client: IJMAPClient, blobId: string, reply: Partial<CalendarEvent>, login: string | null,
): Promise<GuestAnswerReport> {
  const report = await client.takeOverGuestAnswer(blobId);
  if (!report) throw new Error('the server takes no answers over');
  if (report.outcome === 'updated' || report.outcome === 'current') {
    await reloadOwnCopies(client, reply, login).catch((error: unknown) => console.error('[CalendarInvitation] reading the event with the answer failed:', error));
  }
  return report;
}

/** The text on what an answer is to the event; null where there is nothing to say, or for an outcome this version doesn't know. */
const SAID: Partial<Record<GuestAnswerOutcome, string>> = {
  updated: 'answer_current',
  newer: 'answer_open',
  current: 'answer_current',
  olderAnswer: 'answer_older',
  olderVersion: 'answer_old_time',
  dayGone: 'day_gone',
  delegated: 'answer_delegated',
  notInvited: 'answer_not_invited',
  notFromGuest: 'answer_not_from_guest',
  notFound: 'answer_not_found',
};
export const answerText = (outcome: string): string | null => (Object.hasOwn(SAID, outcome) ? SAID[outcome as GuestAnswerOutcome]! : null);

/** The answers with what to say about them: once for neighbours it is the same for. */
export function answerLines(report: GuestAnswerReport): { answer: GuestAnswer; text: string | null }[] {
  return report.answers.map((answer, index) => {
    const text = answerText(answer.outcome);
    const next = report.answers[index + 1];
    return { answer, text: next && answerText(next.outcome) === text ? null : text };
  });
}
