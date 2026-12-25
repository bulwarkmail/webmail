import { matchingParticipant, normalizeEmailAddress, normalizedParticipantEmail } from './calendar-address';
import type { Email, Attachment, CalendarEvent, CalendarParticipant, EmailBodyPart } from '@/lib/jmap/types';
import { authenticationResultsUsable, hasAlignedAuthenticationPass, isImportedMessage } from '@/lib/email-headers';
import { applyOverridePatch } from '@/lib/recurrence-instances';

export type InvitationMethod =
  | 'publish'
  | 'request'
  | 'reply'
  | 'add'
  | 'cancel'
  | 'refresh'
  | 'counter'
  | 'declinecounter'
  | 'unknown';

export interface InvitationTrustAssessment {
  level: 'trusted' | 'caution' | 'warning';
  reason:
    | 'authentication_failed'
    | 'authentication_missing'
    | 'sender_mismatch'
    | 'sender_mismatch_unverified'
    | 'attendee_mismatch'
    | 'attendee_mismatch_unverified'
    | null;
  senderEmail: string | null;
  organizerEmail: string | null;
  /** The attendee who answers in a reply, counter or refresh. */
  attendeeEmail: string | null;
}

interface InvitationActorSummary {
  name: string | null;
  email: string | null;
  role: 'organizer' | 'attendee';
  participationStatus: CalendarParticipant['participationStatus'] | null;
  participationComment: string | null;
}

const KNOWN_METHODS = new Set<InvitationMethod>([
  'publish',
  'request',
  'reply',
  'add',
  'cancel',
  'refresh',
  'counter',
  'declinecounter',
]);

function parseContentType(value?: string | null): { mimeType: string; params: Record<string, string> } {
  if (!value) {
    return { mimeType: '', params: {} };
  }

  const parts = value.split(';').map((part) => part.trim()).filter(Boolean);
  const [mimeType = '', ...paramParts] = parts;
  const params: Record<string, string> = {};

  for (const part of paramParts) {
    const separatorIndex = part.indexOf('=');
    if (separatorIndex === -1) continue;
    const key = part.slice(0, separatorIndex).trim().toLowerCase();
    const rawValue = part.slice(separatorIndex + 1).trim();
    params[key] = rawValue.replace(/^"|"$/g, '');
  }

  return {
    mimeType: mimeType.toLowerCase(),
    params,
  };
}

export function isCalendarMimeType(value?: string | null): boolean {
  const { mimeType } = parseContentType(value);
  return mimeType === 'text/calendar' || mimeType === 'application/ics' || mimeType === 'application/icalendar';
}

function normalizeInvitationMethod(value?: string | null): InvitationMethod {
  if (!value) return 'unknown';

  const normalized = value.trim().toLowerCase();
  return KNOWN_METHODS.has(normalized as InvitationMethod)
    ? normalized as InvitationMethod
    : 'unknown';
}

function extractMethodFromContentType(value?: string | null): InvitationMethod {
  const { params } = parseContentType(value);
  return normalizeInvitationMethod(params.method);
}

/**
 * Extract METHOD from raw ICS/iCalendar text content.
 * JMAP strips parameters from Content-Type (RFC 8621), so `text/calendar; method=REQUEST`
 * becomes just `text/calendar`. This function reads the METHOD property from the raw
 * VCALENDAR data as a reliable fallback.
 */
function extractMethodFromRawIcs(rawText: string): InvitationMethod {
  const match = rawText.match(/^METHOD(?:;[^:\r\n]*)?:[ \t]*([A-Za-z-]+)/im);
  return match ? normalizeInvitationMethod(match[1]) : 'unknown';
}

function getHeaderValue(headers: Email['headers'] | undefined, headerName: string): string | null {
  if (!headers) return null;

  const target = headerName.toLowerCase();
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase() !== target) continue;
    return Array.isArray(value) ? (value[0] ?? null) : value;
  }

  return null;
}

function getPrimaryAddressEmail(addresses?: Array<{ email?: string | null }>): string | null {
  if (!addresses) return null;

  for (const address of addresses) {
    const normalized = normalizeEmailAddress(address.email);
    if (normalized) {
      return normalized;
    }
  }

  return null;
}

function getParticipantName(participant: CalendarParticipant): string | null {
  return participant.name || normalizedParticipantEmail(participant);
}

function isOrganizerParticipant(participant: CalendarParticipant): boolean {
  return Boolean(participant.roles?.owner || participant.roles?.chair);
}

function getParticipantSignalScore(participant: CalendarParticipant): number {
  let score = 0;

  if (participant.participationStatus && participant.participationStatus !== 'needs-action') {
    score += 2;
  }

  if (participant.participationComment) {
    score += 2;
  }

  if (participant.scheduleStatus?.length) {
    score += 1;
  }

  return score;
}

function getOrganizerEmail(event: Partial<CalendarEvent>): string | null {
  if (event.participants) {
    for (const participant of Object.values(event.participants)) {
      if (isOrganizerParticipant(participant)) {
        return normalizedParticipantEmail(participant);
      }
    }
  }

  // Stalwart uses organizerCalendarAddress instead of roles.owner/chair
  if (event.organizerCalendarAddress) {
    return normalizeEmailAddress(event.organizerCalendarAddress);
  }

  return null;
}

/** The organizer of a stored event: its ORGANIZER address first, as the server keeps it. */
function storedEventOrganizer(event: Partial<CalendarEvent>): string | null {
  return normalizeEmailAddress(event.organizerCalendarAddress) ?? getOrganizerEmail(event);
}

/**
 * Whether the message's From address is the organizer of every one of
 * `events`, the stored copies a cancellation would remove. Only the
 * organizer cancels a meeting (RFC 5546 3.2.5), and the organizer named
 * inside the cancellation is the sender's own text, so the stored events
 * decide. An event without an organizer has nobody who could cancel it.
 */
export function isFromOrganizerOf(
  events: readonly Partial<CalendarEvent>[],
  email: Pick<Email, 'from'> | undefined,
): boolean {
  const sender = getPrimaryAddressEmail(email?.from);
  return !!sender && events.length > 0 && events.every((event) => storedEventOrganizer(event) === sender);
}

/** The organizer of the first of `events` that names one, for the notice that names both addresses. */
export function storedOrganizerEmail(events: readonly Partial<CalendarEvent>[]): string | null {
  for (const event of events) {
    const organizer = storedEventOrganizer(event);
    if (organizer) return organizer;
  }
  return null;
}

/** What the trust assessment reads of the message. */
type TrustEmail = Pick<Email, 'from' | 'authenticationResults' | 'authenticationResultsOnReceipt'> & Partial<Pick<Email, 'keywords' | 'headers' | 'authenticationResultsIgnored'>>;

/**
 * Whether the server's checks tie the message to its From domain. Only an
 * aligned pass counts: a sender passes SPF for their own envelope domain, or
 * signs with their own DKIM key, and still writes the organizer's address in
 * From. With no DMARC policy on that domain the verdict is `dmarc=none`, and
 * the bare `spf=pass` made the forged invitation look trusted. A pass counts
 * only when the message shows its results were written on receipt, and never
 * for a message from an imported file, as for the booking cards
 * (authenticationResultsUsable).
 */
function hasVerifiedAuthentication(email?: TrustEmail): boolean {
  if (!authenticationResultsUsable(email)) return false;
  return hasAlignedAuthenticationPass(email?.authenticationResults, getPrimaryAddressEmail(email?.from) ?? undefined);
}

/**
 * A failed check that leaves the From domain unauthenticated. A DMARC fail
 * always counts; one mechanism failing does not when another aligned pass
 * vouches for the sender, as when a relay breaks SPF but the author's DKIM
 * signature still verifies (#1403).
 */
function hasAuthenticationFailure(email: Pick<Email, 'authenticationResults'> | undefined, verified: boolean): boolean {
  const authenticationResults = email?.authenticationResults;
  if (authenticationResults?.dmarc?.result === 'fail') return true;
  if (verified) return false;
  return Boolean(
    authenticationResults?.dkim?.result === 'fail'
    || authenticationResults?.dkim?.result === 'policy'
    || authenticationResults?.dkim?.result === 'permerror'
    || authenticationResults?.spf?.result === 'fail'
    || authenticationResults?.spf?.result === 'softfail'
    || authenticationResults?.spf?.result === 'permerror'
  );
}

function findCalendarBodyPart(parts?: EmailBodyPart[]): Attachment | null {
  if (!parts) return null;

  for (const part of parts) {
    if (isCalendarMimeType(part.type) || part.name?.toLowerCase().endsWith('.ics') || part.name?.toLowerCase().endsWith('.ical')) {
      return {
        partId: part.partId,
        blobId: part.blobId,
        size: part.size,
        name: part.name || 'invite.ics',
        type: part.type,
        charset: part.charset,
        disposition: part.disposition,
        cid: part.cid,
      };
    }

    const nested = findCalendarBodyPart(part.subParts);
    if (nested) {
      return nested;
    }
  }

  return null;
}

function looksLikeReply(event: Partial<CalendarEvent>): boolean {
  if (!event.participants) return false;

  const participants = Object.values(event.participants);
  return participants.some((participant) =>
    participant.roles?.attendee
    && !isOrganizerParticipant(participant)
    && (
      (participant.participationStatus ?? 'needs-action') !== 'needs-action'
      || !!participant.participationComment
      || !!participant.scheduleStatus?.length
    )
  );
}

export function getInvitationActorSummary(
  event: Partial<CalendarEvent>,
  method: InvitationMethod,
): InvitationActorSummary | null {
  if (!event.participants) {
    return null;
  }

  const participants = Object.values(event.participants);
  let organizer = participants.find((participant) => isOrganizerParticipant(participant)) ?? null;

  // Stalwart uses organizerCalendarAddress instead of roles.owner/chair
  if (!organizer && event.organizerCalendarAddress) {
    organizer = participants.find(
      (p) => p.calendarAddress === event.organizerCalendarAddress
    ) ?? null;
  }

  const attendees = participants.filter((participant) => participant !== organizer && !isOrganizerParticipant(participant));
  const respondingAttendee = [...attendees].sort((left, right) => (
    getParticipantSignalScore(right) - getParticipantSignalScore(left)
  ))[0] ?? null;

  const sourceParticipant = (() => {
    switch (method) {
      case 'reply':
      case 'counter':
      case 'refresh':
        return respondingAttendee;
      case 'declinecounter':
      case 'request':
      case 'publish':
      case 'add':
      case 'cancel':
        return organizer ?? respondingAttendee;
      default:
        return respondingAttendee ?? organizer;
    }
  })();

  if (!sourceParticipant) {
    return null;
  }

  return {
    name: getParticipantName(sourceParticipant),
    email: normalizedParticipantEmail(sourceParticipant),
    role: isOrganizerParticipant(sourceParticipant) ? 'organizer' : 'attendee',
    participationStatus: sourceParticipant.participationStatus ?? null,
    participationComment: sourceParticipant.participationComment ?? null,
  };
}

function getMethodFromEmail(email?: Pick<Email, 'headers' | 'attachments' | 'textBody' | 'htmlBody'>, attachment?: Pick<Attachment, 'type'> | null): InvitationMethod {
  const explicitAttachmentMethod = extractMethodFromContentType(attachment?.type);
  if (explicitAttachmentMethod !== 'unknown') {
    return explicitAttachmentMethod;
  }

  if (email?.attachments) {
    for (const item of email.attachments) {
      if (!isCalendarMimeType(item.type)) continue;
      const method = extractMethodFromContentType(item.type);
      if (method !== 'unknown') return method;
    }
  }

  for (const bodyPart of [findCalendarBodyPart(email?.textBody), findCalendarBodyPart(email?.htmlBody)]) {
    const method = extractMethodFromContentType(bodyPart?.type);
    if (method !== 'unknown') return method;
  }

  return extractMethodFromContentType(getHeaderValue(email?.headers, 'Content-Type'));
}

export function findCalendarAttachment(email: Email): Attachment | null {
  if (email.attachments) {
    for (const att of email.attachments) {
      if (
        isCalendarMimeType(att.type) ||
        att.name?.toLowerCase().endsWith('.ics') ||
        att.name?.toLowerCase().endsWith('.ical')
      ) {
        return att;
      }
    }
  }

  const inlineAttachment = findCalendarBodyPart(email.textBody) || findCalendarBodyPart(email.htmlBody);
  if (inlineAttachment) return inlineAttachment;

  return null;
}

/**
 * The iTIP method of an invitation message. The method the sender stated wins:
 * the MIME part's method parameter, then the .ics METHOD (as CalendarEvent/parse
 * reports it, or read from the raw file). Only without one is it guessed from
 * the participants, which misreads a reply whose attendee has no roles, as
 * Stalwart sends it (#1688).
 */
export function getInvitationMethod(
  event: Partial<CalendarEvent>,
  options?: {
    email?: Pick<Email, 'headers' | 'attachments' | 'textBody' | 'htmlBody'>;
    attachment?: Pick<Attachment, 'type'> | null;
    /** The raw .ics text, for its METHOD line. */
    rawIcs?: string | null;
  }
): InvitationMethod {
  const explicitMethod = getMethodFromEmail(options?.email, options?.attachment);
  if (explicitMethod !== 'unknown') {
    return explicitMethod;
  }

  const parsedMethod = normalizeInvitationMethod(event.method);
  if (parsedMethod !== 'unknown') {
    return parsedMethod;
  }

  const rawMethod = options?.rawIcs ? extractMethodFromRawIcs(options.rawIcs) : 'unknown';
  if (rawMethod !== 'unknown') {
    return rawMethod;
  }

  if (event.status === 'cancelled') {
    return 'cancel';
  }

  if (looksLikeReply(event)) {
    return 'reply';
  }

  if (event.participants && Object.keys(event.participants).length > 0) {
    const hasOrganizer = Object.values(event.participants).some(
      (p: CalendarParticipant) => isOrganizerParticipant(p)
    );
    if (hasOrganizer) {
      return 'request';
    }
  }

  return 'unknown';
}

/**
 * `ownAddresses` are the reader's own addresses. Mail from another user on
 * the reader's domains that carries no Authentication-Results header at all
 * was handed in by a signed-in user rather than received from outside:
 * Stalwart adds the header to everything that arrives on port 25 (#1374).
 *
 * `internalMailDomains` are the organisation's other domains, as the
 * "External" sender chip counts them (lib/external-mail.ts internalDomains,
 * in ASCII form; a domain covers its subdomains): a server that hosts
 * several domains hands mail between them over the same way (#1593). The
 * missing header stays the condition, so a listed domain hosted elsewhere,
 * whose mail arrives on port 25, is still checked. A message with a header
 * that was not written on receipt, or one left out as another server's
 * (authenticationResultsIgnored), is not internal, and its pass does not
 * verify it (hasVerifiedAuthentication). Neither is a message from an
 * imported file: it was not handed in here.
 */
export function getInvitationTrustAssessment(
  event: Partial<CalendarEvent>,
  email?: TrustEmail & Pick<Email, 'replyTo'>,
  method: InvitationMethod = getInvitationMethod(event),
  ownAddresses: string[] = [],
  internalMailDomains: readonly string[] = []
): InvitationTrustAssessment {
  const organizerEmail = getOrganizerEmail(event);
  const senderEmail = getPrimaryAddressEmail(email?.from) || getPrimaryAddressEmail(email?.replyTo);
  // A reply, counter or refresh is sent by the attendee who answers; the
  // organizer is usually the user reading it.
  const fromAttendee = method === 'reply' || method === 'counter' || method === 'refresh';
  const attendeeEmail = fromAttendee ? getInvitationActorSummary(event, method)?.email ?? null : null;
  const expectedEmail = fromAttendee ? attendeeEmail : organizerEmail;
  const verifiedAuthentication = hasVerifiedAuthentication(email);
  const authenticationFailure = hasAuthenticationFailure(email, verifiedAuthentication);
  const senderMismatch = Boolean(senderEmail && expectedEmail && senderEmail !== expectedEmail);
  const senderDomain = senderEmail?.split('@').pop();
  const internal = Boolean(email && !email.authenticationResults && !email.authenticationResultsIgnored && !isImportedMessage(email) && senderDomain
    && (ownAddresses.some((address) => address.toLowerCase().split('@').pop() === senderDomain)
      || internalMailDomains.some((domain) => senderDomain === domain || senderDomain.endsWith(`.${domain}`))));
  const expectsAuthenticatedTransport = method !== 'unknown' && !internal;
  const addresses = { senderEmail, organizerEmail, attendeeEmail };

  if (senderMismatch && (authenticationFailure || !verifiedAuthentication)) {
    return {
      level: 'warning',
      reason: fromAttendee ? 'attendee_mismatch_unverified' : 'sender_mismatch_unverified',
      ...addresses,
    };
  }

  if (authenticationFailure) {
    return {
      level: 'warning',
      reason: 'authentication_failed',
      ...addresses,
    };
  }

  if (senderMismatch) {
    return {
      level: 'caution',
      reason: fromAttendee ? 'attendee_mismatch' : 'sender_mismatch',
      ...addresses,
    };
  }

  if (expectsAuthenticatedTransport && !verifiedAuthentication) {
    return {
      level: 'caution',
      reason: 'authentication_missing',
      ...addresses,
    };
  }

  return {
    level: 'trusted',
    reason: null,
    ...addresses,
  };
}


/**
 * The ux_pim_event key of the banner's line once the user has answered an
 * invitation (pim-23), "You accepted on {date}." in place of the prompt to
 * answer; null while it is unanswered, and for any other message.
 */
export function invitationAnsweredKey(
  method: InvitationMethod,
  status: string | null | undefined,
  withDate: boolean,
): string | null {
  if (method !== 'request') return null;
  if (status !== 'accepted' && status !== 'declined' && status !== 'tentative') return null;
  return `answered_${status}${withDate ? '' : '_nodate'}`;
}

/**
 * When the user answered: just now in this banner, else the time the server
 * keeps for the answer (scheduleUpdated), else the last change of their copy
 * of the event, which an answer is. Null when none of them is known.
 */
export function invitationAnsweredAt(
  answeredNow: Date | null,
  participant: Pick<CalendarParticipant, 'scheduleUpdated'> | null | undefined,
  copyUpdated: string | null | undefined,
): Date | null {
  if (answeredNow) return answeredNow;
  for (const value of [participant?.scheduleUpdated, copyUpdated]) {
    if (!value) continue;
    const date = new Date(value);
    if (!Number.isNaN(date.getTime())) return date;
  }
  return null;
}

/**
 * An invitation to a series is answered as a series: the answer is the series'
 * own, and occurrences answered no on their own are listed apart (pim-p2-8).
 * The card said "You declined" for a weekly meeting when one week was declined,
 * read from whichever occurrence the calendar held first. `master` is the
 * series as stored, with its recurrenceOverrides; `declined` holds the
 * recurrence ids (wall clock in the event's zone), oldest first.
 */
export function seriesAnswers(
  master: Partial<CalendarEvent>,
  emails: readonly string[],
): { status: string | null; declined: string[] } {
  const own = findParticipantByEmails(master, emails);
  const status = own?.participant.participationStatus ?? null;
  const declined: string[] = [];
  for (const [recurrenceId, patch] of Object.entries(master.recurrenceOverrides ?? {})) {
    if (!patch || typeof patch !== 'object' || (patch as { excluded?: unknown }).excluded === true) continue;
    const occurrence = applyOverridePatch(master, patch as Record<string, unknown>);
    const mine = findParticipantByEmails(occurrence, emails);
    if (mine?.participant.participationStatus === 'declined' && status !== 'declined') declined.push(recurrenceId);
  }
  return { status, declined: declined.sort() };
}

/** Whether a parsed invitation is for a whole series, not one occurrence of it. */
export function isSeriesInvitation(event: Partial<CalendarEvent> | null | undefined): boolean {
  return !!event?.recurrenceRules?.length && !event.recurrenceId;
}

/**
 * The participant matching the first of `emails` found in the event. The
 * user's identities, primary first: an invite may be addressed to an alias
 * identity rather than the primary address (#1283).
 */
export function findParticipantByEmails(
  event: Partial<CalendarEvent>,
  emails: readonly string[]
): { id: string; participant: CalendarParticipant } | null {
  for (const email of emails) {
    const found = findParticipantByEmail(event, email);
    if (found) return found;
  }
  return null;
}

export function findParticipantByEmail(
  event: Partial<CalendarEvent>,
  email: string
): { id: string; participant: CalendarParticipant } | null {
  return email ? matchingParticipant(event, [email]) : null;
}
