import type { CalendarEvent, CalendarParticipant } from './jmap/types';

// Stalwart uses calendarAddress instead of email/sendTo. Exchange also
// writes the scheme in upper case.
export function calendarEmail(address: string): string {
  return address.replace(/^mailto:/i, '');
}

/**
 * Check if a participant matches any of the given email addresses.
 * Checks p.email, p.calendarAddress (mailto:...), and p.sendTo values.
 */
export function participantMatchesEmail(p: CalendarParticipant, lowerEmails: string[]): boolean {
  if (p.email && lowerEmails.includes(p.email.toLowerCase())) return true;
  if (p.calendarAddress) {
    const addr = calendarEmail(p.calendarAddress).toLowerCase();
    if (addr && lowerEmails.includes(addr)) return true;
  }
  if (p.sendTo) {
    for (const addr of Object.values(p.sendTo)) {
      const normalized = calendarEmail(addr).toLowerCase();
      if (normalized && lowerEmails.includes(normalized)) return true;
    }
  }
  return false;
}

/**
 * The user's own participant. When several match, for example a group
 * address of the user invited next to the user (#1793), the one that
 * answered wins, then the one whose address comes first in `emails`.
 */
export function matchingParticipant(event: Partial<CalendarEvent>, emails: string[]) {
  if (!event.participants) return null;
  const lower = emails.map((email) => email.toLowerCase());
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

export function normalizeEmailAddress(value?: string | null): string | null {
  if (!value) return null;

  const normalized = calendarEmail(value.trim()).toLowerCase();
  return normalized || null;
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
