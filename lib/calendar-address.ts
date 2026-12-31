import { toAsciiEmail } from './idn';
import type { CalendarEvent, CalendarParticipant } from './jmap/types';

// Stalwart uses calendarAddress instead of email/sendTo. Exchange also
// writes the scheme in upper case.
export function calendarEmail(address: string): string {
  return address.replace(/^mailto:/i, '');
}

/**
 * An address as two of them compare: without the scheme, lowercased, and its
 * domain in ASCII form, so a guest on an international domain is one person
 * whichever way the domain is written. '' for none.
 */
export function calendarAddressKey(address: string | null | undefined): string {
  return toAsciiEmail(calendarEmail((address ?? '').trim())).toLowerCase();
}

/**
 * Check if a participant matches any of the given email addresses (as calendarAddressKey gives them).
 * Checks p.email, p.calendarAddress (mailto:...), and p.sendTo values.
 */
export function participantMatchesEmail(p: CalendarParticipant, lowerEmails: string[]): boolean {
  return [p.email, p.calendarAddress, ...Object.values(p.sendTo ?? {})].some((address) => {
    const key = calendarAddressKey(address);
    return !!key && lowerEmails.includes(key);
  });
}

/**
 * The user's own participant. When several match, for example a group
 * address of the user invited next to the user (#1793), the one that
 * answered wins, then the one whose address comes first in `emails`.
 */
export function matchingParticipant(event: Partial<CalendarEvent>, emails: string[]) {
  if (!event.participants) return null;
  const lower = emails.map(calendarAddressKey);
  let best: { id: string; participant: CalendarParticipant; rank: number } | null = null;
  for (const [id, participant] of Object.entries(event.participants)) {
    const position = lower.findIndex((email) => participantMatchesEmail(participant, [email]));
    if (position < 0) continue;
    const status = participant.participationStatus;
    const answered = !!status && status !== 'needs-action';
    const rank = (answered ? 0 : lower.length) + position;
    if (!best || rank < best.rank) best = { id, participant, rank };
  }
  return best ? { id: best.id, participant: best.participant } : null;
}

/**
 * Who organizes the event: its ORGANIZER address, and that person among the
 * participants. An event without the address goes by the roles, the owner
 * before a chair: whoever leads a meeting needn't be its organizer.
 */
export function eventOrganizer(event: Partial<CalendarEvent>): { email: string | null; participant: CalendarParticipant | null } {
  const participants = Object.values(event.participants ?? {});
  const address = normalizeEmailAddress(event.organizerCalendarAddress);
  if (address) return { email: address, participant: participants.find((p) => participantMatchesEmail(p, [address])) ?? null };
  const participant = participants.find((p) => p.roles?.owner) ?? participants.find((p) => p.roles?.chair) ?? null;
  return { email: participant && normalizedParticipantEmail(participant), participant };
}

export function normalizeEmailAddress(value?: string | null): string | null {
  return calendarAddressKey(value) || null;
}

export function normalizedParticipantEmail(participant: CalendarParticipant): string | null {
  const directEmail = normalizeEmailAddress(participant.email);
  if (directEmail) {
    return directEmail;
  }

  // Stalwart uses calendarAddress (mailto:...) instead of email/sendTo
  if (participant.calendarAddress) {
    const normalized = normalizeEmailAddress(participant.calendarAddress);
    if (normalized) {
      return normalized;
    }
  }

  if (!participant.sendTo) {
    return null;
  }

  for (const address of Object.values(participant.sendTo)) {
    const normalized = normalizeEmailAddress(address);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}
