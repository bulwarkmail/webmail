/**
 * What a participant is in an event, in the two forms Stalwart knows.
 *
 * Up to 1.3 `roles` says it all: `{ owner: true }`, `{ attendee: true, optional: true }`.
 * From 1.4 on (jscalendarbis-25) `isOwner` and one `role` do, and `roles` keeps
 * what is neither, such as `attendee`. The app reads and changes `roles` only.
 * Both forms go out: each server stores the one it doesn't know as it is and
 * writes the iCalendar from its own (measured on 1.0.3, 1.3.2 and 1.4.0).
 */

import { calendarEmail, normalizedParticipantEmail, participantMatchesEmail } from './calendar-address';
import { pointerToken, pointerTokenValue } from './jmap/patch-pointer';
import type { CalendarEvent, CalendarParticipant } from './jmap/types';

type Participants = NonNullable<CalendarEvent['participants']>;
type Overrides = NonNullable<CalendarEvent['recurrenceOverrides']>;
/** The two forms, on a participant as a server or the app holds it. */
type RoleFields = { roles?: Record<string, boolean> | null; role?: string | null; isOwner?: boolean | null };

/**
 * Where an event comes from: `server` for what a server holds, `file` for one
 * read from a message or a file, whose word on owners is the sender's.
 */
export type EventSource = 'server' | 'file';

/** The values of `role`, the one that wins first: the editor sets `optional` next to a role it doesn't show. */
const PLACES = ['optional', 'chair', 'informational', 'required'] as const;

/**
 * The role fields as the server gave them, by the `roles` the app reads. A copy
 * of a participant keeps that object until its roles are changed.
 */
const asGiven = new WeakMap<object, RoleFields>();

/** A participant's `role`, from either form. Null when it only has others, or none. */
export function participantPlace(p: RoleFields): string | null {
  return p.role ?? PLACES.find((place) => p.roles?.[place]) ?? null;
}

/** Whether a participant is marked as an owner, in either form. Not whether to believe it: see readParticipantRoles. */
export function isMarkedOwner(p: RoleFields): boolean {
  return p.isOwner ?? !!p.roles?.owner;
}

/** Whether the server has the mark of an owner on `p`, also where it goes by `roles` and an `isOwner` only lies there. */
export function hasOwnerMark(p: RoleFields): boolean {
  const given = p.roles && asGiven.get(p.roles);
  return isMarkedOwner(p) || !!given && isMarkedOwner(given);
}

function addressOf(calendarAddress: unknown): string | null {
  return typeof calendarAddress === 'string' && calendarAddress ? calendarEmail(calendarAddress).trim().toLowerCase() : null;
}

/** Who a participant in a file is: their calendar address, whatever its EMAIL parameter (`email`) says. */
function fileAddress(p: CalendarParticipant): string | null {
  return addressOf(p.calendarAddress) ?? normalizedParticipantEmail(p);
}

/** `p` without the other addresses `drop` picks: an owner found by those would be somebody else. */
function withoutAddresses(p: CalendarParticipant, drop: (address: string) => boolean): CalendarParticipant {
  const own = fileAddress(p);
  const dropped = (address: unknown) => { const a = addressOf(address); return !!a && a !== own && drop(a); };
  if (!dropped(p.email) && !Object.values(p.sendTo ?? {}).some(dropped)) return p;
  const { email, sendTo, ...rest } = p;
  const kept = Object.entries(sendTo ?? {}).filter(([, address]) => !dropped(address));
  return { ...rest, ...(email && !dropped(email) ? { email } : {}), ...(kept.length > 0 ? { sendTo: Object.fromEntries(kept) } : {}) } as CalendarParticipant;
}

function withoutNewForm(p: CalendarParticipant): CalendarParticipant {
  if (p.role === undefined && p.isOwner === undefined) return p;
  const { role: _role, isOwner: _isOwner, ...rest } = p;
  return rest as CalendarParticipant;
}

/** `p` without the mark of an owner, in either form. */
function withoutMark<T extends RoleFields>(p: T): T {
  if (p.isOwner == null && !p.roles?.owner) return p;
  const { isOwner: _isOwner, roles, ...rest } = p;
  const { owner: _owner, ...others } = roles ?? {};
  return { ...rest, ...(Object.keys(others).length > 0 ? { roles: others } : {}) } as unknown as T;
}

/**
 * Whether an event is from a server that goes by `roles` (up to 1.3). Its
 * organizer tells: what the server works out from the iCalendar comes first, and
 * what it only stores for us after it. On such a server `role` and `isOwner` are
 * as old as our last write, and another program may have changed the rest since.
 */
function goesByRoles(participants: Participants, organizer: string | null): boolean {
  const boss = organizer && Object.values(participants).find((p) => participantMatchesEmail(p, [organizer]));
  if (!boss || !boss.roles?.owner) return false;
  const names = Object.keys(boss);
  return !names.includes('isOwner') || names.indexOf('roles') < names.indexOf('isOwner');
}

function readRoles(p: CalendarParticipant, isOwner: boolean): CalendarParticipant {
  const marked = isMarkedOwner(p);
  if (p.role == null && marked === isOwner && !!p.roles?.owner === isOwner) return p;
  const { role, roles: before, ...rest } = p;
  // In the order 1.3 has: plugins get the names in it.
  const roles: Record<string, boolean> = { ...(role ? { [role]: true } : {}), ...before };
  delete roles.owner;
  if (role) for (const place of PLACES) if (place !== role) delete roles[place];
  if (isOwner) roles.owner = true;
  const result = { ...rest, ...(Object.keys(roles).length > 0 ? { roles } : {}) } as CalendarParticipant;
  // The mark stays for the server, which goes by it (ownsEventOnServer).
  if (marked) result.isOwner = true;
  return result;
}

/** Everybody an event names, on its single dates as well. */
function everybodyIn(series: Participants, overrides: Overrides | null | undefined): CalendarParticipant[] {
  const onDates = Object.values(overrides ?? {}).flatMap((entry) => Object.entries(entry ?? {}).flatMap(([key, value]): unknown[] =>
    (key === 'participants' ? Object.values(value ?? {}) : /^participants\/[^/]+$/.test(key) ? [value] : [])));
  return [...Object.values(series), ...onDates.filter((p): p is CalendarParticipant => !!p && typeof p === 'object')];
}

function readParticipants(given: Participants, organizer: string | null, source: EventSource | undefined, overrides?: Overrides | null): Participants {
  const byRoles = goesByRoles(given, organizer);
  const file = source === 'file';
  const everybody = file ? everybodyIn(given, overrides) : [];
  const isBoss = (p: CalendarParticipant) => !!organizer && (file ? fileAddress(p) === organizer : participantMatchesEmail(p, [organizer]));
  let changed = false;
  const participants: Participants = {};
  for (const [id, raw] of Object.entries(given)) {
    const p = byRoles ? withoutNewForm(raw) : raw;
    const isOwner = isMarkedOwner(p)
      && (organizer ? isBoss(p) : !file || !!p.roles?.owner);
    let read = readRoles(p, isOwner);
    // An organizer's `email` that no guest has stays on purpose: it may be their
    // real address behind a technical one, as iCloud writes it.
    if (file) read = isOwner ? withoutAddresses(read, (address) => everybody.some((other) => other !== raw && fileAddress(other) === address)) : withoutMark(read);
    if (source === 'server' && read.roles && !asGiven.has(read.roles)) {
      asGiven.set(read.roles, Object.fromEntries(Object.entries(raw).filter(([name]) => name === 'roles' || name === 'role' || name === 'isOwner')));
    }
    if (read !== raw) changed = true;
    participants[id] = read;
  }
  return changed ? participants : given;
}

/** What says who somebody is, as a member of a participant or a pointer into one. */
const OWNER_IDENTITY = /^(?:name|calendarAddress|email|sendTo)(?:\/|$)/;

/**
 * A file's changes to single dates, with the mark of an owner on nobody but the
 * series' own owners, and without another organizer: a date has those of its
 * series, with their address and name.
 */
function withoutStrangeOwners(overrides: Overrides, series: Participants, organizer: string | null): Overrides {
  const ownerIds = new Set(Object.keys(series).filter((id) => series[id].roles?.owner));
  const owners = organizer ? [organizer] : [...ownerIds].map((id) => fileAddress(series[id])).filter((email) => email !== null);
  const emailOf = (value: unknown) => value && typeof value === 'object' ? fileAddress(value as CalendarParticipant) : null;
  const ownerIdOf = (id: string, value: unknown) => {
    const email = emailOf(value);
    return email ? [...ownerIds].find((owner) => fileAddress(series[owner]) === email) : ownerIds.has(id) ? id : undefined;
  };
  // An owner is called and reached as in the series.
  const person = (id: string, value: unknown): unknown => {
    if (!value || typeof value !== 'object') return value;
    const p = value as CalendarParticipant;
    const ownerId = ownerIdOf(id, p);
    if (ownerId === undefined) return owners.includes(fileAddress(p) ?? '') ? withoutAddresses(p, () => true) : withoutMark(p);
    const rest = Object.fromEntries(Object.entries(p).filter(([name]) => !OWNER_IDENTITY.test(name)));
    return { ...rest, ...Object.fromEntries(Object.entries(series[ownerId]).filter(([name]) => OWNER_IDENTITY.test(name))) };
  };
  // Under an owner's id, somebody else would get the owner's roles from the series.
  const idOf = (id: string, p: unknown, date: Record<string, unknown>) => {
    if (!ownerIds.has(id) || !emailOf(p) || ownerIdOf(id, p) !== undefined) return id;
    const taken = new Set([...Object.keys(series), ...Object.keys((date.participants ?? {}) as object),
      ...Object.keys(date).flatMap((key) => (key.startsWith('participants/') ? [pointerTokenValue(key.split('/')[1])] : []))]);
    let free = `${id}-other`;
    while (taken.has(free)) free += '-other';
    return free;
  };
  const entryOf = (entry: Record<string, unknown>) => Object.fromEntries(Object.entries(entry).flatMap(([key, value]): [string, unknown][] => {
    if (key === 'participants' && value && typeof value === 'object') {
      return [[key, Object.fromEntries(Object.entries(value).map(([id, p]) => [idOf(id, p, entry), person(id, p)]))]];
    }
    if (key === 'organizerCalendarAddress') return addressOf(value) === organizer ? [[key, value]] : [];
    // What named the organizer before (RFC 8984).
    if (key === 'replyTo' || key.startsWith('replyTo/')) return [];
    const [, token, member] = /^participants\/([^/]+)(?:\/(.+))?$/.exec(key) ?? [];
    if (token === undefined) return [[key, value]];
    const id = pointerTokenValue(token);
    if (member === undefined) return [[`participants/${pointerToken(idOf(id, value, entry))}`, person(id, value)]];
    if (ownerIds.has(id)) return OWNER_IDENTITY.test(member) ? [] : [[key, value]];
    if (member === 'isOwner' || member === 'roles/owner') return [];
    if (member !== 'roles') return [[key, value]];
    const { roles } = withoutMark({ roles: value as RoleFields['roles'] });
    if (roles) return [[key, roles]];
    return series[id]?.roles ? [[key, null]] : [];
  }));
  return Object.fromEntries(Object.entries(overrides).map(([id, entry]) => [id, entry ? entryOf(entry as Record<string, unknown>) : entry])) as Overrides;
}

/**
 * An event's participants with `roles` in the form the app reads.
 *
 * An owner is whoever the event names as its organizer. A mark on anybody else
 * doesn't count: 1.4 takes `ATTENDEE;OWNER=TRUE` over from an invitation, and
 * the guest it names would be shown as the organizer and couldn't answer. Only
 * an event that names no organizer goes by the mark. From a file `isOwner` alone
 * doesn't count there either; `roles.owner` does, as Legacy Proxy names the
 * organizer by it alone. A mark that doesn't count is taken out of what a file
 * says, on single dates as well.
 */
export function readParticipantRoles<T extends Partial<CalendarEvent>>(event: T, source?: EventSource): T {
  const organizer = addressOf(event.organizerCalendarAddress);
  const updates: Partial<CalendarEvent> = {};
  if (event.participants) {
    const participants = readParticipants(event.participants, organizer, source, event.recurrenceOverrides);
    if (participants !== event.participants) updates.participants = participants;
  }
  if (source === 'file' && event.recurrenceOverrides) {
    updates.recurrenceOverrides = withoutStrangeOwners(event.recurrenceOverrides, updates.participants ?? event.participants ?? {}, organizer);
  }
  return Object.keys(updates).length > 0 ? { ...event, ...updates } : event;
}

function writeRoles<T>(value: T, toServerThatGaveIt: boolean): T {
  const p = value as Partial<CalendarParticipant> | null;
  // `role` is only there on what goes back as the server gave it, in an override.
  if (!p?.roles || p.role != null) return value;
  const given = toServerThatGaveIt ? asGiven.get(p.roles) : undefined;
  if (given) {
    const { roles: _roles, isOwner: _isOwner, ...rest } = p;
    return { ...rest, ...given } as T;
  }
  const { owner, ...roles } = p.roles;
  const place = participantPlace(p);
  const isOwner = p.isOwner || owner;
  // One of them, as `role` has only one.
  for (const other of PLACES) if (other !== place) delete roles[other];
  return {
    ...p,
    roles: { ...(isOwner ? { owner: true } : {}), ...roles },
    ...(isOwner ? { isOwner: true } : {}),
    // Not `required` for an attendee nobody said it of: it goes without saying,
    // and 1.4 mails everybody about an ATTENDEE line that got a ROLE.
    ...(place ? { role: place } : {}),
  } as T;
}

/**
 * Gives the participants in an event or a patch both forms, in its overrides
 * too, and replaces them in `patch`. Works on what goes to the server.
 *
 * With `update` it is a change to an event the server gave: whoever has the
 * roles it gave goes back in the form it gave. Stalwart lets somebody who may
 * only answer send everybody along, but not with anything changed on others.
 */
export function writeParticipantRoles(patch: Record<string, unknown>, update = false): void {
  for (const [key, value] of Object.entries(patch)) {
    if (!value || typeof value !== 'object') continue;
    if (key === 'participants') {
      patch[key] = Object.fromEntries(Object.entries(value).map(([id, p]) => [id, writeRoles(p, update)]));
    } else if (/^participants\/[^/]+$/.test(key)) {
      patch[key] = writeRoles(value, update);
    } else if (key === 'recurrenceOverrides') {
      patch[key] = Object.fromEntries(Object.entries(value).map(([id, entry]) => [id, writtenOverride(entry, update)]));
    } else if (/^recurrenceOverrides\/[^/]+$/.test(key)) {
      patch[key] = writtenOverride(value, update);
    }
  }
}

function writtenOverride(entry: unknown, update: boolean): unknown {
  if (!entry || typeof entry !== 'object') return entry;
  const written = { ...entry as Record<string, unknown> };
  writeParticipantRoles(written, update);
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
