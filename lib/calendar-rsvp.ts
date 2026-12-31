// Answering a calendar invitation: the reader's invitation banner and the
// plugin call calendar.respond take the same steps, here.
//
// The iMIP REPLY to the organiser is sent by the server: rsvpEvent and
// updateEvent pass sendSchedulingMessages=true to CalendarEvent/set and
// Stalwart queues the iTIP REPLY itself. A reply sent from here as well
// produced duplicate emails.

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent, CalendarParticipant, Email } from '@/lib/jmap/types';
import {
  findCalendarAttachment, findParticipantByEmails, getInvitationMethod,
  type InvitationMethod,
} from '@/lib/calendar-invitation';
import { isOrganizer } from '@/lib/calendar-participants';
import { dayToAnswer, inInvitationAccount } from '@/lib/invitation-update';
import { calendarAddressKey } from '@/lib/calendar-address';

export type RsvpStatus = 'accepted' | 'tentative' | 'declined';
export type ParticipantMatch = { id: string; participant: CalendarParticipant };

/** The calendar store's calls the answer goes through (so plugin hooks run and the calendar shows it). */
export interface RsvpStore {
  rsvpEvent: (client: IJMAPClient, eventId: string, participantId: string, status: string, replyTo?: Record<string, string> | null, scope?: 'occurrence' | 'series', options?: { sentBy?: string }) => Promise<boolean>;
  updateEvent: (client: IJMAPClient, id: string, updates: Partial<CalendarEvent>, sendSchedulingMessages?: boolean) => Promise<boolean>;
  importEvents: (client: IJMAPClient, events: Partial<CalendarEvent>[], calendarId: string, options?: { throwIfNoneImported?: boolean; sendSchedulingMessages?: boolean }) => Promise<number | null>;
  /** The store's events right now (read after an import). */
  events: () => CalendarEvent[];
}

export interface RsvpRequest {
  client: IJMAPClient;
  /** The active login that received this invitation. */
  login: string | null;
  store: RsvpStore;
  /** The invitation as parsed from the message. */
  parsedEvent: Partial<CalendarEvent>;
  /** The copy in the calendar, if it is there. */
  existingEvent: CalendarEvent | null | undefined;
  /** The user's participant as found before (stored copy first, else the invitation). */
  myParticipant: ParticipantMatch | null;
  /** The addresses that pick "your" participant. */
  actingEmails: readonly string[];
  /** The calendar a new copy goes into. */
  calendarId: string | undefined;
  /** The shared or group account the message belongs to, else null. */
  sharedMailAccount: string | null;
  /** Answering for a person as their delegate: SENT-BY names the user. */
  answerOptions?: { sentBy: string };
  /**
   * Who answers when the invitation doesn't list the user (it was
   * forwarded to them, or sent to a list): they join as an attendee, and
   * the server sends the organiser their REPLY (RFC 5546 §3.2.2.6).
   * Without it, the event is only added.
   */
  joinAs?: { email: string; name?: string };
  /** The stored copy with its participants loaded (or the shared account's copy). */
  resolveExisting: () => Promise<CalendarEvent | null | undefined>;
  /**
   * The copy an import just made, from the server, when the store doesn't
   * hold it (an event outside the range the calendar has loaded).
   */
  findImported?: (uid: string) => Promise<CalendarEvent | null>;
}

/**
 * What came of an answer: sent; only added to the calendar (the user isn't
 * in its participants); stopped by a plugin (which said why); or failed.
 */
export type RsvpOutcome = 'answered' | 'added' | 'stopped' | 'failed';

/**
 * The address a user who isn't listed joins with: the one of theirs the
 * message went to (To, then Cc), else the first of `identities`.
 */
export function joinAddress(
  email: Pick<Email, 'to' | 'cc'>,
  identities: ReadonlyArray<{ email?: string | null; name?: string | null }>,
): { email: string; name?: string } | undefined {
  const own = identities.filter((i): i is { email: string; name?: string | null } => Boolean(i.email));
  const recipients = [...(email.to ?? []), ...(email.cc ?? [])].map((a) => calendarAddressKey(a.email));
  const match = own.find((i) => recipients.includes(calendarAddressKey(i.email))) ?? own[0];
  if (!match) return undefined;
  return { email: match.email, ...(match.name ? { name: match.name } : {}) };
}

/**
 * The invitation with the user added as an attendee who answered `status`.
 * Stalwart sends the REPLY only when the copy is created with the user
 * among its participants: added by a later update, it sends none.
 */
export function joinedInvitation(
  event: Partial<CalendarEvent>,
  joinAs: { email: string; name?: string },
  status: RsvpStatus,
): Partial<CalendarEvent> {
  const participants = { ...(event.participants ?? {}) };
  let key = 'joined';
  for (let n = 2; key in participants; n++) key = `joined-${n}`;
  participants[key] = {
    '@type': 'Participant',
    ...(joinAs.name ? { name: joinAs.name } : {}),
    email: joinAs.email,
    calendarAddress: `mailto:${joinAs.email}`,
    roles: { attendee: true },
    participationStatus: status,
    expectReply: false,
  } as unknown as CalendarParticipant;
  return { ...event, participants };
}

function buildParticipantsForRsvp(
  event: Partial<CalendarEvent>,
  participantId: string,
  status: RsvpStatus,
): Record<string, NonNullable<CalendarEvent['participants']>[string]> | null {
  if (!event.participants) return null;
  return Object.fromEntries(
    Object.entries(event.participants).map(([id, participant]) => [
      id,
      { ...participant, participationStatus: id === participantId ? status : participant.participationStatus },
    ]),
  );
}

/**
 * Answer the invitation: on the stored copy (for an invitation to one day of
 * a series, on that day) when the user is among its participants; by repairing a stored copy that lost its participants; or by
 * adding the invitation to the calendar first and answering on the new copy.
 * Throws what the server refused (said to the user as it is).
 */
export async function answerInvitation(req: RsvpRequest, status: RsvpStatus): Promise<RsvpOutcome> {
  const { client, store, parsedEvent, existingEvent, myParticipant, actingEmails, calendarId, sharedMailAccount, answerOptions } = req;
  const replyTo = parsedEvent.replyTo
    || (parsedEvent.organizerCalendarAddress ? { imip: parsedEvent.organizerCalendarAddress } : null);
  const rsvp = (eventId: string, participantId: string, scope?: 'occurrence') => (answerOptions || scope
    ? store.rsvpEvent(client, eventId, participantId, status, replyTo, scope, answerOptions)
    : store.rsvpEvent(client, eventId, participantId, status, replyTo));

  // A copy in a shared or group account may not be loaded yet: look it up
  // there before adding the invitation again.
  const storedEvent = existingEvent || sharedMailAccount ? await req.resolveExisting() : null;
  // One day of a series is answered for that day, never for the series.
  const eventForRsvp = storedEvent && parsedEvent.recurrenceId ? await dayToAnswer(client, storedEvent, parsedEvent) : storedEvent;
  if (storedEvent && !eventForRsvp) return 'failed';
  const existingParticipant = eventForRsvp ? findParticipantByEmails(eventForRsvp, actingEmails) : null;
  const canFallbackToParsedParticipant = Boolean(
    existingEvent && myParticipant
    && (!eventForRsvp?.participants || Object.keys(eventForRsvp.participants).length === 0),
  );

  if (eventForRsvp && existingParticipant) {
    // false: a plugin stopped it and said why; keep the old answer.
    return (await rsvp(eventForRsvp.id, existingParticipant.id, parsedEvent.recurrenceId ? 'occurrence' : undefined)) ? 'answered' : 'stopped';
  }
  if (eventForRsvp && canFallbackToParsedParticipant && myParticipant) {
    const repaired = buildParticipantsForRsvp(parsedEvent, myParticipant.id, status);
    if (!repaired) return 'failed';
    const updated = await store.updateEvent(client, eventForRsvp.id, {
      participants: repaired,
      // Stalwart routes the iTIP REPLY via the stored ORGANIZER
      // (organizerCalendarAddress; the RFC 8984 replyTo is retired).
      // Only repair a missing organizer - attendees may not modify it.
      ...(replyTo?.imip && !eventForRsvp.organizerCalendarAddress ? { organizerCalendarAddress: replyTo.imip } : {}),
    }, true);
    return updated ? 'answered' : 'stopped';
  }
  if (eventForRsvp || !calendarId) return 'failed';

  // Joining asks the server to send what the new copy calls for. With one of
  // the user's own addresses as organiser that is an invitation to everyone
  // the message lists, sent from the user's account: only add it then.
  const organisedByUser = req.joinAs
    ? isOrganizer(parsedEvent as CalendarEvent, [...actingEmails, req.joinAs.email])
    : false;
  if (!myParticipant && req.joinAs && !sharedMailAccount && replyTo && !organisedByUser) {
    const joined = joinedInvitation(parsedEvent, req.joinAs, status);
    const count = await store.importEvents(client, [joined], calendarId, { throwIfNoneImported: true, sendSchedulingMessages: true });
    if (count === null) return 'stopped';
    return count > 0 ? 'answered' : 'failed';
  }

  // A refusal (Stalwart 1.0's participant limit, say) is thrown as it is.
  const imported = await store.importEvents(client, [parsedEvent], calendarId, { throwIfNoneImported: true });
  if (imported === null) return 'stopped';
  if (imported <= 0) return 'failed';
  const newEvent = store.events().find(
    (e) => inInvitationAccount(e, req.login, sharedMailAccount) && e.uid === parsedEvent.uid,
  ) ?? (parsedEvent.uid && req.findImported ? await req.findImported(parsedEvent.uid) : null);
  const participant = myParticipant || (newEvent ? findParticipantByEmails(newEvent, actingEmails) : null);
  if (!newEvent || !participant) return 'added';
  return (await rsvp(newEvent.id, participant.id)) ? 'answered' : 'stopped';
}

/**
 * The user's participant in `event`, unless the user only organises it (then
 * no answer is due). Next to a named organizer, a chair is one of the guests.
 */
export function attendeeOf(
  match: ParticipantMatch | null,
  event: Pick<Partial<CalendarEvent>, 'organizerCalendarAddress'> | null | undefined,
): { participant: ParticipantMatch | null; isOrganizer: boolean } {
  const roles = match?.participant.roles;
  const isOrganizer = roles
    ? Boolean((roles.owner || (roles.chair && !event?.organizerCalendarAddress)) && !roles.attendee)
    : false;
  return { participant: match && !isOrganizer ? match : null, isOrganizer };
}

/** The invitation in a message of the user's own account, read without the banner. */
export interface OwnInvitation {
  parsedEvent: Partial<CalendarEvent>;
  method: InvitationMethod;
}

/**
 * Parse the invitation a message of the signed-in account carries: its
 * first event and its METHOD (from the message, else the raw ICS, since
 * JMAP drops the Content-Type parameters). Null when it carries none.
 */
export async function readOwnInvitation(client: IJMAPClient, email: Email): Promise<OwnInvitation | null> {
  const attachment = findCalendarAttachment(email);
  if (!attachment) return null;
  const accountId = client.getAccountId();
  const [events, rawText] = await Promise.all([
    client.parseCalendarEvents(accountId, attachment.blobId),
    client.fetchBlob(attachment.blobId, 'invite.ics', 'text/calendar', accountId).then((b) => b.text()).catch(() => null),
  ]);
  const parsedEvent = events[0];
  if (!parsedEvent) return null;
  const method = getInvitationMethod(parsedEvent, { email, attachment, rawIcs: rawText });
  return { parsedEvent, method };
}
