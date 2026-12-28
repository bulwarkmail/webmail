/**
 * What a participant is in an event, in the two forms Stalwart knows.
 *
 * Up to 1.3 `roles` says it all: `{ owner: true }`, `{ attendee: true, optional: true }`.
 * From 1.4 on (jscalendarbis-25) `isOwner` and one `role` do, and `roles` keeps
 * what is neither, such as `attendee`. The app reads and changes `roles` only.
 * Both forms go out: each server stores the one it doesn't know as it is and
 * writes the iCalendar from its own (measured on 1.3.2 and 1.4.0).
 */

import { calendarEmail, participantMatchesEmail } from './calendar-address';
import type { CalendarEvent, CalendarParticipant } from './jmap/types';

type Participants = CalendarEvent['participants'];
/** The two forms, on a participant as a server or the app holds it. */
type RoleFields = { roles?: Record<string, boolean> | null; role?: string | null; isOwner?: boolean | null };

/** The values of `role`, the one that wins first: the editor sets `optional` next to a role it doesn't show. */
const PLACES = ['optional', 'chair', 'informational', 'required'] as const;

/** A participant's `role`, from either form. Null when it only has others, or none. */
export function participantPlace(p: RoleFields): string | null {
  return p.role ?? PLACES.find((place) => p.roles?.[place]) ?? null;
}

/** Whether a participant is marked as an owner, in either form. Not whether to believe it: see readParticipantRoles. */
export function isMarkedOwner(p: RoleFields): boolean {
  return p.isOwner ?? !!p.roles?.owner;
}

function readRoles(p: CalendarParticipant, isOwner: boolean): CalendarParticipant {
  const marked = isMarkedOwner(p);
  if (p.role == null && marked === isOwner && !!p.roles?.owner === isOwner) return p;
  const { role, roles: before, ...rest } = p;
  const roles = { ...before };
  delete roles.owner;
  if (role) {
    for (const place of PLACES) delete roles[place];
    // `required` goes without saying for an attendee.
    if (role !== 'required' || !roles.attendee) roles[role] = true;
  }
  // Last, where 1.3 has it: plugins get the names in this order.
  if (isOwner) roles.owner = true;
  const result = { ...rest, ...(Object.keys(roles).length > 0 ? { roles } : {}) } as CalendarParticipant;
  // The mark stays for the server, which goes by it (ownsEventOnServer).
  if (marked) result.isOwner = true;
  return result;
}

/**
 * An event's participants with `roles` in the form the app reads.
 *
 * An owner is whoever the event names as its organizer. A mark on anybody else
 * doesn't count: 1.4 takes `ATTENDEE;OWNER=TRUE` over from an invitation, and
 * the guest it names would be shown as the organizer and couldn't answer. Only
 * an event that names no organizer goes by the mark. With `fromFile` (an event
 * read from a message or a file) `isOwner` alone doesn't count there either, and
 * goes; `roles.owner` does, as Legacy Proxy names the organizer by it alone.
 */
export function readParticipantRoles<T extends Partial<CalendarEvent>>(event: T, fromFile = false): T {
  if (!event.participants) return event;
  const organizer = event.organizerCalendarAddress ? calendarEmail(event.organizerCalendarAddress).trim().toLowerCase() : null;
  let changed = false;
  const participants: NonNullable<Participants> = {};
  for (const [id, p] of Object.entries(event.participants)) {
    const isOwner = isMarkedOwner(p) && (organizer ? participantMatchesEmail(p, [organizer]) : !fromFile || !!p.roles?.owner);
    let read = readRoles(p, isOwner);
    if (fromFile && !isOwner && read.isOwner != null) {
      const { isOwner: _mark, ...rest } = read;
      read = rest as CalendarParticipant;
    }
    if (read !== p) changed = true;
    participants[id] = read;
  }
  return changed ? { ...event, participants } : event;
}

function writeRoles<T>(value: T): T {
  const p = value as Partial<CalendarParticipant> | null;
  // `role` is only there on what goes back as the server gave it, in an override.
  if (!p?.roles || p.role != null) return value;
  const { owner, ...roles } = p.roles;
  const place = participantPlace(p);
  const isOwner = p.isOwner || owner;
  for (const other of PLACES) delete roles[other];
  // Not for an owner: as an attendee, Stalwart lists the organizer a second time.
  if (place === 'required' && !isOwner) roles.attendee = true;
  else if (place && !(place === 'required' && roles.attendee)) roles[place] = true;
  return {
    ...p,
    roles: { ...(isOwner ? { owner: true } : {}), ...roles },
    ...(isOwner ? { isOwner: true } : {}),
    // Said for every attendee, so one who was optional is not any more.
    ...(place || roles.attendee ? { role: place ?? 'required' } : {}),
  } as T;
}

/**
 * Gives the participants in an event or a patch both forms, in its overrides
 * too, and replaces them in `patch`. Works on what goes to the server.
 */
export function writeParticipantRoles(patch: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(patch)) {
    if (!value || typeof value !== 'object') continue;
    if (key === 'participants') {
      patch[key] = Object.fromEntries(Object.entries(value).map(([id, p]) => [id, writeRoles(p)]));
    } else if (/^participants\/[^/]+$/.test(key)) {
      patch[key] = writeRoles(value);
    } else if (key === 'recurrenceOverrides') {
      patch[key] = Object.fromEntries(Object.entries(value).map(([id, entry]) => [id, writtenOverride(entry)]));
    } else if (/^recurrenceOverrides\/[^/]+$/.test(key)) {
      patch[key] = writtenOverride(value);
    }
  }
}

function writtenOverride(entry: unknown): unknown {
  if (!entry || typeof entry !== 'object') return entry;
  const written = { ...entry as Record<string, unknown> };
  writeParticipantRoles(written);
  return written;
}

/**
 * Whether the server lets `emails` change the event as its owner, where a
 * calendar allows that for one's own events only (`mayWriteOwn`). From 1.4 on,
 * an organizer isn't one when another participant is marked.
 */
export function ownsEventOnServer(event: Pick<CalendarEvent, 'participants'>, emails: string[]): boolean {
  const marked = Object.values(event.participants ?? {}).filter(isMarkedOwner);
  const lower = emails.map((email) => email.toLowerCase());
  return marked.length === 0 || marked.some((p) => participantMatchesEmail(p, lower));
}
