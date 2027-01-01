/**
 * Cross-account move for JMAP CalendarEvent and Task objects.
 *
 * JMAP has no cross-account CalendarEvent/copy or move. Moving an event or
 * task to a calendar of another JMAP account (a shared calendar on the same
 * server, or another signed-in login on the same or another server) creates
 * it in the destination account and removes the original only after reading
 * the new copy back and verifying that nothing of weight was lost.
 *
 * Every network call uses `networkOnly: true`: cross-account moves are never
 * queued in the offline store. When a response is lost in flight, the server
 * is asked by `uid` what actually landed instead of guessing or repeating a
 * write that could create a second copy.
 */

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent, CalendarLink, CalendarRecurrenceRule } from '@/lib/jmap/types';
import { cleanRecurrenceRules, completeBareTaskDates, isTaskObject } from '@/lib/jmap/calendar-wire';
import { applyPatchObject } from '@/lib/jmap/patch-object';
import { isStandInId } from '@/lib/jmap/stand-in-ids';
import { OfflineUnavailableError, isNetworkFailure } from '@/lib/jmap/core/interceptor';
import { jmapErrorType } from '@/lib/jmap/core/errors';
import { normalizeCalendarEventLike, normalizeStalwartPropertyNames } from '@/lib/calendar-event-normalization';
import { getEventEditability, canCreateEventsIn } from '@/lib/calendar-editability';
import { eventOrganizer, getParticipantList, hasGuestsWithoutOrganizer, userOrganizes } from '@/lib/calendar-participants';
import { parseDurationSeconds } from '@/lib/calendar-duration';
import { sameRecurrenceRules } from '@/lib/recurrence-rule';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { stableJson } from '@/lib/stable-json';
import { generateUUID } from '@/lib/uuid';

export type CalendarMoveErrorCode =
  | 'guests'
  | 'invitation'
  | 'occurrence'
  | 'readonly'
  | 'subscription'
  | 'birthday'
  | 'offline'
  | 'already_exists'
  | 'attachment_failed'
  | 'verification_failed'
  | 'delete_refused'
  | 'both_exist'
  | 'create_uncertain'
  | 'delete_uncertain'
  | 'not_found';

export interface CalendarMoveErrorDetails {
  attachmentName?: string;
  missing?: string[];
  cause?: unknown;
}

export class CalendarMoveError extends Error {
  readonly code: CalendarMoveErrorCode;
  readonly attachmentName?: string;
  readonly missing?: string[];

  constructor(code: CalendarMoveErrorCode, details: CalendarMoveErrorDetails = {}) {
    super(defaultErrorMessage(code, details));
    this.name = 'CalendarMoveError';
    this.code = code;
    this.attachmentName = details.attachmentName;
    this.missing = details.missing;
    if (details.cause !== undefined) this.cause = details.cause;
  }
}

function defaultErrorMessage(code: CalendarMoveErrorCode, details: CalendarMoveErrorDetails): string {
  switch (code) {
    case 'guests': return 'Events with guests cannot be moved to another account';
    case 'invitation': return 'Invitations cannot be moved to another account';
    case 'occurrence': return 'Only the whole series can be moved to another account';
    case 'readonly': return 'Cannot move event because the calendar is read-only';
    case 'subscription': return 'Events in a subscribed calendar cannot be moved';
    case 'birthday': return 'Birthday events cannot be moved';
    case 'offline': return 'Moving an event to another account requires a connection';
    case 'already_exists': return 'The other account already has an event with this UID';
    case 'attachment_failed': return details.attachmentName
      ? `Could not copy attachment "${details.attachmentName}" to the other account`
      : 'Could not copy an attachment to the other account';
    case 'verification_failed': return `Moved event did not match the original (${(details.missing ?? []).join(', ') || 'data missing'})`;
    case 'delete_refused': return 'Could not remove the original event; the move was cancelled';
    case 'both_exist': return 'The event was copied to the other calendar, but the original could not be removed; it now exists in both calendars';
    case 'create_uncertain': return 'Lost connection while saving in the other calendar; the original was kept';
    case 'delete_uncertain': return 'The event was saved in the other calendar, but the connection dropped while removing the original';
    case 'not_found': return 'The event no longer exists on the server';
  }
}

/** Marker on errors thrown when the server explicitly refused a JMAP write (method error or notCreated/notDestroyed). */
const SERVER_REFUSED = Symbol('calendarMoveServerRefused');

export function markServerRefusal<E extends Error>(error: E): E {
  (error as unknown as Record<symbol, boolean>)[SERVER_REFUSED] = true;
  return error;
}

export function isServerRefusal(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if ((error as Record<symbol, boolean>)[SERVER_REFUSED] === true) return true;
  // A JMAP SetError / MethodError always came from a server response that refused the call.
  return Boolean(jmapErrorType(error));
}

function isOfflineOrUnreachable(error: unknown): boolean {
  if (error instanceof OfflineUnavailableError || isNetworkFailure(error)) return true;
  if (error instanceof Error && (error.name === 'OfflineUnavailableError' || error.name === 'GatewayError' || error.name === 'RequestTimeoutError')) return true;
  return false;
}

/** Server-managed, account-scoped, or client-only properties that must not be sent on create in another account. */
const STRIP_ON_CREATE = new Set([
  'id',
  'created',
  'updated',
  'sequence',
  'isDraft',
  'isOrigin',
  'baseEventId',
  'blobId',
  'utcStart',
  'utcEnd',
  'prodId',
  'progressUpdated',
  'method',
  // Client-only store properties
  'originalId',
  'originalCalendarIds',
  'accountId',
  'accountName',
  'isShared',
  'localAccountId',
  'seriesId',
]);

/** Server-managed fields inside a recurrence override entry that must not be copied verbatim. */
const STRIP_ON_OVERRIDE = new Set([
  'id',
  'created',
  'updated',
  'sequence',
  'isDraft',
  'isOrigin',
  'baseEventId',
  'blobId',
  'utcStart',
  'utcEnd',
  'prodId',
  'progressUpdated',
]);

/** Whether an event (including its recurrence overrides) has any guests (participants other than its organizer). */
export function hasEventGuests(event: Partial<CalendarEvent> | Record<string, unknown> | null | undefined): boolean {
  if (!event || typeof event !== 'object') return false;
  const ev = normalizeCalendarEventLike(event as Partial<CalendarEvent>, 'server') as CalendarEvent;
  if (hasGuestsWithoutOrganizer(ev)) return true;
  if (ev.participants && getParticipantList(ev).some((p) => !p.isOrganizer)) return true;
  const overrides = ev.recurrenceOverrides;
  if (overrides && typeof overrides === 'object') {
    for (const entry of Object.values(overrides)) {
      if (!entry || typeof entry !== 'object' || (entry as { excluded?: boolean }).excluded) continue;
      const overrideParticipants = (entry as Partial<CalendarEvent>).participants;
      if (!overrideParticipants || typeof overrideParticipants !== 'object') continue;
      const pseudo = {
        organizerCalendarAddress: ev.organizerCalendarAddress,
        replyTo: ev.replyTo,
        participants: overrideParticipants,
      } as CalendarEvent;
      if (hasGuestsWithoutOrganizer(pseudo) || getParticipantList(pseudo).some((p) => !p.isOrganizer)) {
        return true;
      }
    }
  }
  return false;
}

/** Whether the event is an invitation received from someone else (user is not its organizer). */
export function isReceivedInvitation(
  event: Partial<CalendarEvent> | Record<string, unknown> | null | undefined,
  userEmails: string[] = [],
): boolean {
  if (!event || typeof event !== 'object') return false;
  const ev = normalizeCalendarEventLike(event as Partial<CalendarEvent>, 'server') as CalendarEvent;
  const hasOrganizer = !!eventOrganizer(ev);
  const hasParticipants = !!ev.participants && Object.keys(ev.participants).length > 0;
  if (hasGuestsWithoutOrganizer(ev)) return true;
  if (ev.isOrigin === false && (hasOrganizer || hasParticipants)) return true;
  if (hasOrganizer && userEmails.length > 0 && !userOrganizes(ev, userEmails)) return true;
  return false;
}

export interface EventMoveEligibilityContext {
  calendars: Calendar[];
  isSubscriptionCalendar: (calendarId: string) => boolean;
  userEmails: string[];
  destCalendarId: string;
  /** Optional incoming editor updates (checked for guests). */
  updates?: Partial<CalendarEvent>;
  /** Scope when editing a recurring event; anything other than 'all' is refused for cross-account moves. */
  scope?: 'this' | 'this_and_future' | 'all';
}

/**
 * Checks every precondition for moving an event to another account's calendar.
 * Throws `CalendarMoveError` with the specific refusal reason if disallowed.
 */
export function assertEventMovableAcrossAccounts(
  event: CalendarEvent,
  ctx: EventMoveEligibilityContext,
): void {
  const sourceCalIds = Object.keys(event.calendarIds ?? {}).filter((id) => event.calendarIds?.[id]);
  const destCal = ctx.calendars.find((c) => c.id === ctx.destCalendarId);

  if (sourceCalIds.includes(BIRTHDAY_CALENDAR_ID) || ctx.destCalendarId === BIRTHDAY_CALENDAR_ID) {
    throw new CalendarMoveError('birthday');
  }
  if (sourceCalIds.some((id) => ctx.isSubscriptionCalendar(id)) || ctx.isSubscriptionCalendar(ctx.destCalendarId)) {
    throw new CalendarMoveError('subscription');
  }

  const calendarsById = new Map(ctx.calendars.map((c) => [c.id, c]));
  const sourceEditability = getEventEditability(event, {
    calendarsById,
    userCalendarAddresses: ctx.userEmails,
    isSubscriptionCalendar: ctx.isSubscriptionCalendar,
  });
  if (sourceEditability !== 'editable') {
    // An invitee in a calendar where they only have mayRSVP sees rsvp-only.
    if (sourceEditability === 'rsvp-only' || isReceivedInvitation(event, ctx.userEmails)) {
      throw new CalendarMoveError('invitation');
    }
    throw new CalendarMoveError('readonly');
  }
  if (sourceCalIds.some((id) => calendarsById.get(id)?.isCompany)) {
    throw new CalendarMoveError('readonly');
  }
  if (!destCal || destCal.isCompany || destCal.refusesEvents || !canCreateEventsIn(destCal, ctx.isSubscriptionCalendar)) {
    throw new CalendarMoveError('readonly');
  }

  const isRecurring = (event.recurrenceRules?.length ?? 0) > 0 || event.recurrenceId != null;
  if (isRecurring && ctx.scope && ctx.scope !== 'all') {
    throw new CalendarMoveError('occurrence');
  }
  if (!isRecurring && event.recurrenceId != null) {
    throw new CalendarMoveError('occurrence');
  }

  if (isReceivedInvitation(event, ctx.userEmails)) {
    throw new CalendarMoveError('invitation');
  }
  if (hasEventGuests(event)) {
    throw new CalendarMoveError('guests');
  }
  if (ctx.updates?.participants && hasEventGuests({ ...event, participants: ctx.updates.participants })) {
    throw new CalendarMoveError('guests');
  }
}

interface BlobRef {
  blobId: string;
  name: string;
  contentType: string;
}

function collectBlobRefsFromLinks(links: unknown, out: Map<string, BlobRef>): void {
  if (!links || typeof links !== 'object') return;
  for (const link of Object.values(links as Record<string, CalendarLink | null | undefined>)) {
    if (!link || typeof link !== 'object' || typeof link.blobId !== 'string' || !link.blobId) continue;
    if (!out.has(link.blobId)) {
      out.set(link.blobId, {
        blobId: link.blobId,
        name: link.title?.trim() || link.blobId,
        contentType: link.contentType || 'application/octet-stream',
      });
    }
  }
}

/** Collects every unique blob attachment referenced anywhere in the event/task payload. */
export function collectPayloadBlobs(payload: Record<string, unknown>): BlobRef[] {
  const out = new Map<string, BlobRef>();
  collectBlobRefsFromLinks(payload.links, out);
  if (payload.locations && typeof payload.locations === 'object') {
    for (const loc of Object.values(payload.locations as Record<string, Record<string, unknown> | null>)) {
      if (loc && typeof loc === 'object') collectBlobRefsFromLinks(loc.links, out);
    }
  }
  if (payload.virtualLocations && typeof payload.virtualLocations === 'object') {
    for (const vloc of Object.values(payload.virtualLocations as Record<string, Record<string, unknown> | null>)) {
      if (vloc && typeof vloc === 'object') collectBlobRefsFromLinks(vloc.links, out);
    }
  }
  if (payload.recurrenceOverrides && typeof payload.recurrenceOverrides === 'object') {
    for (const ov of Object.values(payload.recurrenceOverrides as Record<string, Record<string, unknown> | null>)) {
      if (!ov || typeof ov !== 'object') continue;
      collectBlobRefsFromLinks(ov.links, out);
      if (ov.locations && typeof ov.locations === 'object') {
        for (const loc of Object.values(ov.locations as Record<string, Record<string, unknown> | null>)) {
          if (loc && typeof loc === 'object') collectBlobRefsFromLinks(loc.links, out);
        }
      }
    }
  }
  return Array.from(out.values());
}

function rewriteLinksBlobs(links: unknown, map: Map<string, string>): void {
  if (!links || typeof links !== 'object') return;
  for (const link of Object.values(links as Record<string, Record<string, unknown> | null>)) {
    if (!link || typeof link !== 'object' || typeof link.blobId !== 'string') continue;
    const mapped = map.get(link.blobId);
    if (mapped) link.blobId = mapped;
  }
}

function rewritePayloadBlobs(payload: Record<string, unknown>, map: Map<string, string>): Record<string, unknown> {
  if (map.size === 0) return payload;
  const copy = structuredClone(payload);
  rewriteLinksBlobs(copy.links, map);
  if (copy.locations && typeof copy.locations === 'object') {
    for (const loc of Object.values(copy.locations as Record<string, Record<string, unknown> | null>)) {
      if (loc && typeof loc === 'object') rewriteLinksBlobs(loc.links, map);
    }
  }
  if (copy.virtualLocations && typeof copy.virtualLocations === 'object') {
    for (const vloc of Object.values(copy.virtualLocations as Record<string, Record<string, unknown> | null>)) {
      if (vloc && typeof vloc === 'object') rewriteLinksBlobs(vloc.links, map);
    }
  }
  if (copy.recurrenceOverrides && typeof copy.recurrenceOverrides === 'object') {
    for (const ov of Object.values(copy.recurrenceOverrides as Record<string, Record<string, unknown> | null>)) {
      if (!ov || typeof ov !== 'object') continue;
      rewriteLinksBlobs(ov.links, map);
      if (ov.locations && typeof ov.locations === 'object') {
        for (const loc of Object.values(ov.locations as Record<string, Record<string, unknown> | null>)) {
          if (loc && typeof loc === 'object') rewriteLinksBlobs(loc.links, map);
        }
      }
    }
  }
  return copy;
}

async function transferBlobs(
  blobs: BlobRef[],
  source: MoveCalendarObjectSource,
  dest: MoveCalendarObjectDestination,
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (blobs.length === 0) return result;

  // Same client (same login, different JMAP account on one server): prefer Blob/copy.
  if (source.client === dest.client && source.accountId !== dest.accountId && typeof source.client.copyBlobs === 'function') {
    try {
      const copied = await source.client.copyBlobs(
        source.accountId,
        blobs.map((b) => b.blobId),
        dest.accountId,
        { networkOnly: true },
      );
      for (const blob of blobs) {
        const destId = copied[blob.blobId];
        if (!destId) {
          throw new CalendarMoveError('attachment_failed', { attachmentName: blob.name });
        }
        result.set(blob.blobId, destId);
      }
      return result;
    } catch (error) {
      if (error instanceof CalendarMoveError) throw error;
      if (isOfflineOrUnreachable(error)) {
        throw new CalendarMoveError('offline', { cause: error });
      }
      // Fall back to download + upload only when the server does not support Blob/copy at all.
      const errType = jmapErrorType(error);
      if (errType !== 'unknownMethod' && errType !== 'unsupported') {
        // Identify which blob failed if we had multiple, otherwise name the first.
        const failed = blobs.length === 1 ? blobs[0] : await findFailingCopyBlob(blobs, source, dest) ?? blobs[0];
        throw new CalendarMoveError('attachment_failed', { attachmentName: failed.name, cause: error });
      }
    }
  }

  // Different logins (same or different servers) or server without Blob/copy: download and re-upload.
  for (const blob of blobs) {
    try {
      const data = await source.client.fetchBlob(blob.blobId, blob.name, blob.contentType, source.accountId);
      const bytes = await data.arrayBuffer();
      const file = new File([bytes], blob.name, { type: blob.contentType || data.type || 'application/octet-stream' });
      const uploaded = await dest.client.uploadBlob(file, { accountId: dest.accountId, noHold: true });
      if (!uploaded?.blobId) {
        throw new CalendarMoveError('attachment_failed', { attachmentName: blob.name });
      }
      result.set(blob.blobId, uploaded.blobId);
    } catch (error) {
      if (error instanceof CalendarMoveError) throw error;
      if (isOfflineOrUnreachable(error)) {
        throw new CalendarMoveError('offline', { cause: error });
      }
      throw new CalendarMoveError('attachment_failed', { attachmentName: blob.name, cause: error });
    }
  }
  return result;
}

async function findFailingCopyBlob(
  blobs: BlobRef[],
  source: MoveCalendarObjectSource,
  dest: MoveCalendarObjectDestination,
): Promise<BlobRef | null> {
  for (const blob of blobs) {
    try {
      await source.client.copyBlobs(source.accountId, [blob.blobId], dest.accountId, { networkOnly: true });
    } catch {
      return blob;
    }
  }
  return null;
}

/**
 * Strips server-set fields, applies an optional patch cleanly (normalizing
 * recurrenceRule/recurrenceRules so patches replace rules rather than leave
 * duplicates), sets the destination calendarId, and keeps all unknown fields
 * and `iCalendar`.
 */
export function buildMovedPayload(
  fresh: Record<string, unknown>,
  destCalendarId: string,
  options: { kind: 'event' | 'task'; patch?: Record<string, unknown> },
): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fresh)) {
    if (STRIP_ON_CREATE.has(key)) continue;
    base[key] = structuredClone(value);
  }

  // Normalize singular recurrenceRule -> recurrenceRules before applying app-shaped patches.
  const normalizedBase = normalizeStalwartPropertyNames(base as Partial<CalendarEvent>) as Record<string, unknown>;
  const patched = options.patch
    ? applyPatchObject(normalizedBase, options.patch)
    : normalizedBase;

  // Strip server-managed fields that may have arrived in `patch` or inside overrides.
  for (const key of STRIP_ON_CREATE) delete patched[key];

  if (patched.recurrenceOverrides && typeof patched.recurrenceOverrides === 'object') {
    const cleanedOverrides: Record<string, unknown> = {};
    for (const [ovKey, ovVal] of Object.entries(patched.recurrenceOverrides as Record<string, unknown>)) {
      if (!ovVal || typeof ovVal !== 'object') continue;
      const entry: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(ovVal as Record<string, unknown>)) {
        if (STRIP_ON_OVERRIDE.has(k)) continue;
        entry[k] = v;
      }
      cleanedOverrides[ovKey] = entry;
    }
    patched.recurrenceOverrides = cleanedOverrides;
  }

  // Preserve the original uid so it stays the same event/task across accounts.
  if (typeof patched.uid !== 'string' || !patched.uid) {
    patched.uid = generateUUID();
  }

  patched.calendarIds = { [destCalendarId]: true };

  if (options.kind === 'task') {
    patched['@type'] = 'Task';
    // Moving an existing task must not invent a default time zone; preserve floating times (#1974).
    const withDates = completeBareTaskDates(patched as Record<string, unknown>);
    withDates.timeZone = withDates.timeZone ?? null;
    cleanRecurrenceRules(withDates);
    return withDates;
  }

  patched['@type'] = patched['@type'] || 'Event';
  // For guestless events, drop any stale lone-owner organizer/participant metadata from the old account.
  if (!hasEventGuests(patched)) {
    delete patched.participants;
    delete patched.organizerCalendarAddress;
    delete patched.replyTo;
  }
  cleanRecurrenceRules(patched);
  return patched;
}

// ─── Comparison (Step 3) ────────────────────────────────────────────────────

function normStr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normDateTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
  // Normalize bare dates to midnight and drop trailing `.000` fractional seconds.
  const trimmed = value.trim();
  const base = /^\d{4}-\d{2}-\d{2}$/.test(trimmed) ? `${trimmed}T00:00:00` : trimmed;
  return base.replace(/\.000(?=(?:$|Z|[+-]\d))/, '');
}

function normDuration(value: unknown, showWithoutTime: boolean): number | null {
  if (value == null || value === '') return showWithoutTime ? null : 0;
  if (typeof value !== 'string') return null;
  return parseDurationSeconds(value);
}

function activeKeys(map: unknown): string[] {
  if (!map || typeof map !== 'object') return [];
  return Object.entries(map as Record<string, unknown>)
    .filter(([, v]) => v === true)
    .map(([k]) => k)
    .sort();
}

function normalizeLocations(locations: unknown): string[] {
  if (!locations || typeof locations !== 'object') return [];
  return Object.values(locations as Record<string, Record<string, unknown> | null>)
    .filter((loc): loc is Record<string, unknown> => !!loc && typeof loc === 'object')
    .map((loc) => stableJson({
      name: normStr(loc.name),
      description: normStr(loc.description),
      coordinates: normStr(loc.coordinates),
    }))
    .sort();
}

function normalizeVirtualLocations(vlocs: unknown): string[] {
  if (!vlocs || typeof vlocs !== 'object') return [];
  return Object.values(vlocs as Record<string, Record<string, unknown> | null>)
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((v) => stableJson({ uri: normStr(v.uri), name: normStr(v.name) }))
    .sort();
}

function normalizeAlertTrigger(trigger: unknown): string {
  if (!trigger || typeof trigger !== 'object') return '';
  const t = trigger as Record<string, unknown>;
  if (typeof t.offset === 'string') {
    const neg = t.offset.startsWith('-');
    const secs = parseDurationSeconds(neg ? t.offset.slice(1) : t.offset);
    const rel = typeof t.relativeTo === 'string' ? t.relativeTo : 'start';
    return `offset:${neg ? '-' : ''}${secs ?? t.offset}:${rel}`;
  }
  if (typeof t.when === 'string') {
    return `abs:${normDateTime(t.when) ?? t.when}`;
  }
  return stableJson(t);
}

function normalizeAlerts(alerts: unknown): string[] {
  if (!alerts || typeof alerts !== 'object') return [];
  return Object.values(alerts as Record<string, Record<string, unknown> | null>)
    .filter((a): a is Record<string, unknown> => !!a && typeof a === 'object')
    .map((a) => `${normStr(a.action) || 'display'}|${normalizeAlertTrigger(a.trigger)}`)
    .sort();
}

function extractLinkSignatures(links: unknown): { blobs: string[]; hrefs: Set<string> } {
  const blobs: string[] = [];
  const hrefs = new Set<string>();
  if (!links || typeof links !== 'object') return { blobs, hrefs };
  for (const link of Object.values(links as Record<string, CalendarLink | null | undefined>)) {
    if (!link || typeof link !== 'object') continue;
    if (typeof link.blobId === 'string' && link.blobId) {
      // Stalwart turns ephemeral upload/Blob-copy ids (`e...`) into stored inline
      // attachment ids (`i...`) when saving an event, so match blob attachments by
      // presence of a blobId plus their metadata (title, contentType, size).
      blobs.push(stableJson({
        title: normStr(link.title),
        contentType: normStr(link.contentType).toLowerCase(),
        size: typeof link.size === 'number' ? link.size : null,
      }));
    } else if (typeof link.href === 'string' && link.href) {
      hrefs.add(link.href);
    }
  }
  blobs.sort();
  return { blobs, hrefs };
}

function linksMatch(expectedLinks: unknown, actualLinks: unknown): boolean {
  const exp = extractLinkSignatures(expectedLinks);
  const act = extractLinkSignatures(actualLinks);
  if (exp.blobs.length !== act.blobs.length) return false;
  for (let i = 0; i < exp.blobs.length; i++) {
    if (exp.blobs[i] !== act.blobs[i]) return false;
  }
  for (const href of exp.hrefs) {
    if (!act.hrefs.has(href)) return false;
  }
  return true;
}

function extractXProperties(ical: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!ical || typeof ical !== 'object') return out;
  const props = (ical as { properties?: unknown }).properties;
  if (!Array.isArray(props)) return out;
  for (const entry of props) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
    const name = entry[0].toLowerCase();
    if (!name.startsWith('x-')) continue;
    const val = stableJson(entry[3] ?? null);
    const list = out.get(name) ?? [];
    list.push(val);
    out.set(name, list);
  }
  for (const list of out.values()) list.sort();
  return out;
}

function normalizeOverrideKey(key: string): string {
  return normDateTime(key) ?? key;
}

function extractRules(obj: Record<string, unknown>, pluralKey: string, singularKey: string): CalendarRecurrenceRule[] | null {
  const normalized = normalizeStalwartPropertyNames(obj as Partial<CalendarEvent>) as Record<string, unknown>;
  const val = normalized[pluralKey] ?? normalized[singularKey];
  if (!val) return null;
  if (Array.isArray(val)) return val.length > 0 ? (val as CalendarRecurrenceRule[]) : null;
  return [val as CalendarRecurrenceRule];
}

/**
 * Compares what the destination server actually stored (`actual`) against what
 * we intended to move (`expected`), returning the names of any heavyweight
 * properties that are missing or meaningfully altered. Empty array means safe
 * to remove the original.
 */
export function compareMovedCalendarObject(
  expected: Record<string, unknown>,
  actual: Record<string, unknown>,
  kind: 'event' | 'task',
): string[] {
  const missing: string[] = [];

  if (expected.uid && actual.uid !== expected.uid) missing.push('uid');

  const expectedCalIds = activeKeys(expected.calendarIds);
  const actualCalIds = new Set(activeKeys(actual.calendarIds));
  if (expectedCalIds.some((id) => !actualCalIds.has(id))) missing.push('calendarIds');

  if (normStr(expected.title) !== normStr(actual.title)) missing.push('title');
  if (normStr(expected.description) !== normStr(actual.description)) missing.push('description');

  const expAllDay = Boolean(expected.showWithoutTime);
  const actAllDay = Boolean(actual.showWithoutTime);
  if (expAllDay !== actAllDay) missing.push('showWithoutTime');

  if (normDateTime(expected.start) !== normDateTime(actual.start)) missing.push('start');

  if (expected.duration != null) {
    const expDur = normDuration(expected.duration, expAllDay);
    const actDur = normDuration(actual.duration, actAllDay);
    if (expDur !== null && actDur !== expDur) missing.push('duration');
  }

  if (!expAllDay) {
    const expTz = (expected.timeZone as string | null | undefined) ?? null;
    const actTz = (actual.timeZone as string | null | undefined) ?? null;
    if (expTz !== actTz) missing.push('timeZone');

    const expEndTz = (expected.endTimeZone as string | null | undefined) ?? null;
    const actEndTz = (actual.endTimeZone as string | null | undefined) ?? null;
    if (expEndTz !== actEndTz) missing.push('endTimeZone');
  }

  const expStatus = normStr(expected.status) || 'confirmed';
  const actStatus = normStr(actual.status) || 'confirmed';
  if (kind === 'event' && expStatus !== actStatus) missing.push('status');

  const expFreeBusy = normStr(expected.freeBusyStatus) || 'busy';
  const actFreeBusy = normStr(actual.freeBusyStatus) || 'busy';
  if (kind === 'event' && expFreeBusy !== actFreeBusy) missing.push('freeBusyStatus');

  const expPrivacy = normStr(expected.privacy) || 'public';
  const actPrivacy = normStr(actual.privacy) || 'public';
  if (expPrivacy !== actPrivacy) missing.push('privacy');

  const expColor = normStr(expected.color).toLowerCase();
  const actColor = normStr(actual.color).toLowerCase();
  if (expColor && expColor !== actColor) missing.push('color');

  if (stableJson(activeKeys(expected.keywords)) !== stableJson(activeKeys(actual.keywords))) {
    missing.push('keywords');
  }

  if (stableJson(normalizeLocations(expected.locations)) !== stableJson(normalizeLocations(actual.locations))) {
    missing.push('locations');
  }

  if (stableJson(normalizeVirtualLocations(expected.virtualLocations)) !== stableJson(normalizeVirtualLocations(actual.virtualLocations))) {
    missing.push('virtualLocations');
  }

  // Alerts: when not using calendar defaults, every custom alert must survive.
  if (!expected.useDefaultAlerts) {
    const expAlerts = normalizeAlerts(expected.alerts);
    const actAlerts = normalizeAlerts(actual.alerts);
    if (expAlerts.length > 0 && stableJson(expAlerts) !== stableJson(actAlerts)) {
      missing.push('alerts');
    }
  }

  // Links / attachments: every expected blob attachment and URI link must be present.
  if (!linksMatch(expected.links, actual.links)) {
    missing.push('links');
  }

  // Recurrence rules and excluded rules.
  const expRules = extractRules(expected, 'recurrenceRules', 'recurrenceRule');
  const actRules = extractRules(actual, 'recurrenceRules', 'recurrenceRule');
  if (!sameRecurrenceRules(expRules, actRules)) {
    missing.push('recurrenceRule');
  }
  const expExRules = extractRules(expected, 'excludedRecurrenceRules', 'excludedRecurrenceRule');
  const actExRules = extractRules(actual, 'excludedRecurrenceRules', 'excludedRecurrenceRule');
  if (!sameRecurrenceRules(expExRules, actExRules)) {
    missing.push('excludedRecurrenceRule');
  }

  // Recurrence overrides: every excluded or modified occurrence must survive.
  const expOverrides = (expected.recurrenceOverrides && typeof expected.recurrenceOverrides === 'object')
    ? expected.recurrenceOverrides as Record<string, Record<string, unknown>>
    : {};
  const actOverridesRaw = (actual.recurrenceOverrides && typeof actual.recurrenceOverrides === 'object')
    ? actual.recurrenceOverrides as Record<string, Record<string, unknown>>
    : {};
  const actOverrides = new Map<string, Record<string, unknown>>();
  for (const [k, v] of Object.entries(actOverridesRaw)) {
    if (v && typeof v === 'object') actOverrides.set(normalizeOverrideKey(k), v);
  }
  for (const [k, expOv] of Object.entries(expOverrides)) {
    if (!expOv || typeof expOv !== 'object') continue;
    const actOv = actOverrides.get(normalizeOverrideKey(k));
    if (!actOv) {
      missing.push('recurrenceOverrides');
      break;
    }
    if (Boolean(expOv.excluded) !== Boolean(actOv.excluded)) {
      missing.push('recurrenceOverrides');
      break;
    }
    if (!expOv.excluded) {
      if (expOv.title !== undefined && normStr(expOv.title) !== normStr(actOv.title)) {
        missing.push('recurrenceOverrides');
        break;
      }
      if (expOv.start !== undefined && normDateTime(expOv.start) !== normDateTime(actOv.start)) {
        missing.push('recurrenceOverrides');
        break;
      }
      if (expOv.description !== undefined && normStr(expOv.description) !== normStr(actOv.description)) {
        missing.push('recurrenceOverrides');
        break;
      }
      if (expOv.links && !linksMatch(expOv.links, actOv.links)) {
        missing.push('recurrenceOverrides');
        break;
      }
      const expOvX = extractXProperties(expOv.iCalendar);
      if (expOvX.size > 0) {
        const actOvX = extractXProperties(actOv.iCalendar);
        let lostX = false;
        for (const [name, vals] of expOvX.entries()) {
          const got = actOvX.get(name);
          if (!got || stableJson(vals) !== stableJson(got)) lostX = true;
        }
        if (lostX) {
          missing.push('recurrenceOverrides');
          break;
        }
      }
    }
  }

  // Unmapped iCalendar X- properties (e.g. X-APPLE-SORT-ORDER or CalDAV custom X- properties).
  const expX = extractXProperties(expected.iCalendar);
  if (expX.size > 0) {
    const actX = extractXProperties(actual.iCalendar);
    for (const [name, vals] of expX.entries()) {
      const got = actX.get(name);
      if (!got || stableJson(vals) !== stableJson(got)) {
        missing.push('iCalendar');
        break;
      }
    }
  }

  // Task-specific properties.
  if (kind === 'task' || isTaskObject(expected)) {
    if (normDateTime(expected.due) !== normDateTime(actual.due)) missing.push('due');
    if (expected.progress != null && normStr(expected.progress).toLowerCase() !== normStr(actual.progress).toLowerCase()) {
      missing.push('progress');
    }
    if (expected.priority != null && Number(expected.priority) !== Number(actual.priority ?? 0)) {
      missing.push('priority');
    }
    if (expected.percentComplete != null && Number(expected.percentComplete) !== Number(actual.percentComplete)) {
      missing.push('percentComplete');
    }
  }

  return missing;
}

// ─── 5-Step Move Execution ──────────────────────────────────────────────────

export interface MoveCalendarObjectSource {
  client: IJMAPClient;
  accountId: string;
  /** Raw JMAP id in the source account (base event id for recurring series). */
  id: string;
}

export interface MoveCalendarObjectDestination {
  client: IJMAPClient;
  accountId: string;
  /** Raw JMAP calendar id in the destination account. */
  calendarId: string;
}

export interface MoveCalendarObjectOptions {
  kind: 'event' | 'task';
  /** Edits to apply on top of the fresh source copy before creating in destination. */
  patch?: Record<string, unknown>;
  /** User's calendar addresses in the source account (for fresh-copy invitation/guest checks). */
  userEmails?: string[];
  /** Optional plugin transform (e.g. calendarHooks.onCreatingEvent). */
  transformCreate?: (clean: Partial<CalendarEvent>) => Promise<{
    serverEvent: Partial<CalendarEvent>;
    localEvent: Partial<CalendarEvent>;
  }>;
}

export interface MoveCalendarObjectResult {
  createdId: string;
  createdObject: Record<string, unknown>;
  localEvent?: Partial<CalendarEvent>;
}

/**
 * Best-effort rollback of a newly created copy in the destination account.
 * Returns `true` only when the destination copy is confirmed gone.
 */
async function rollbackDestination(
  dest: MoveCalendarObjectDestination,
  createdId: string,
  uid: string,
): Promise<boolean> {
  try {
    await dest.client.destroyCalendarObjectRaw(createdId, dest.accountId);
    return true;
  } catch (error) {
    if (jmapErrorType(error) === 'notFound') return true;
    if (isServerRefusal(error)) return false;
    // Lost response: ask destination by uid whether the rollback actually succeeded.
    try {
      const ids = await dest.client.findCalendarObjectIdsByUid(uid, dest.accountId);
      return !ids.includes(createdId);
    } catch {
      return false;
    }
  }
}

/**
 * Moves a calendar event or task from `source` to `dest` with zero data loss
 * and zero silent duplication across network drops and server refusals.
 */
export async function moveCalendarObjectAcrossAccounts(
  source: MoveCalendarObjectSource,
  dest: MoveCalendarObjectDestination,
  options: MoveCalendarObjectOptions,
): Promise<MoveCalendarObjectResult> {
  // Never queue cross-account moves offline.
  if (
    (typeof navigator !== 'undefined' && navigator.onLine === false)
    || source.client.isOfflineOnly?.()
    || dest.client.isOfflineOnly?.()
    || isStandInId(source.id)
  ) {
    throw new CalendarMoveError('offline');
  }

  // Step 1: Read the complete object fresh from the source server (including iCalendar & recurrenceOverrides).
  let fresh: Record<string, unknown> | null;
  try {
    fresh = await source.client.getCalendarObjectFull(source.id, source.accountId);
  } catch (error) {
    if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
    throw error;
  }
  if (!fresh) {
    throw new CalendarMoveError('not_found');
  }

  // Re-check eligibility against the fresh server copy for events.
  if (options.kind === 'event') {
    if (fresh.recurrenceId != null) {
      throw new CalendarMoveError('occurrence');
    }
    if (isReceivedInvitation(fresh, options.userEmails ?? [])) {
      throw new CalendarMoveError('invitation');
    }
    if (hasEventGuests(fresh)) {
      throw new CalendarMoveError('guests');
    }
    if (options.patch?.participants && hasEventGuests({ ...fresh, participants: options.patch.participants })) {
      throw new CalendarMoveError('guests');
    }
  }

  const basePayload = buildMovedPayload(fresh, dest.calendarId, {
    kind: options.kind,
    patch: options.patch,
  });
  const uid = basePayload.uid as string;

  // Pre-check destination by uid: never create a second copy if the uid already exists there.
  let existingInDest: string[];
  try {
    existingInDest = await dest.client.findCalendarObjectIdsByUid(uid, dest.accountId);
  } catch (error) {
    if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
    throw error;
  }
  if (existingInDest.length > 0) {
    throw new CalendarMoveError('already_exists');
  }

  // Step 2a: Transfer any attachment blobs BEFORE writing anything to destination.
  const blobs = collectPayloadBlobs(basePayload);
  const blobMap = await transferBlobs(blobs, source, dest);
  let outgoingPayload = rewritePayloadBlobs(basePayload, blobMap);
  let localEvent: Partial<CalendarEvent> | undefined;

  if (options.transformCreate) {
    const transformed = await options.transformCreate(outgoingPayload as Partial<CalendarEvent>);
    outgoingPayload = transformed.serverEvent as Record<string, unknown>;
    localEvent = transformed.localEvent;
  }

  // Step 2b: Create in destination with sendSchedulingMessages: false.
  let createdId: string;
  try {
    const created = await dest.client.createCalendarObjectRaw(
      outgoingPayload,
      dest.accountId,
      options.kind === 'task' ? 'new-task' : 'new-event',
    );
    createdId = created.id;
  } catch (error) {
    if (isServerRefusal(error)) {
      if (jmapErrorType(error) === 'alreadyExists') {
        throw new CalendarMoveError('already_exists', { cause: error });
      }
      throw error;
    }
    // Lost response: ask destination server by uid instead of guessing or retrying create.
    let foundIds: string[];
    try {
      foundIds = await dest.client.findCalendarObjectIdsByUid(uid, dest.accountId);
    } catch {
      throw new CalendarMoveError('create_uncertain', { cause: error });
    }
    if (foundIds.length === 0) {
      if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
      throw error;
    }
    createdId = foundIds[0];
  }

  // Step 3: Read back the newly created object in full and compare before touching the original.
  let readBack: Record<string, unknown> | null;
  try {
    readBack = await dest.client.getCalendarObjectFull(createdId, dest.accountId);
  } catch (error) {
    const rolledBack = await rollbackDestination(dest, createdId, uid);
    if (!rolledBack) {
      throw new CalendarMoveError('both_exist', { cause: error });
    }
    if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
    throw new CalendarMoveError('verification_failed', { missing: ['readback'], cause: error });
  }
  if (!readBack) {
    const rolledBack = await rollbackDestination(dest, createdId, uid);
    if (!rolledBack) {
      throw new CalendarMoveError('both_exist');
    }
    throw new CalendarMoveError('verification_failed', { missing: ['readback'] });
  }

  const missing = compareMovedCalendarObject(outgoingPayload, readBack, options.kind);
  if (missing.length > 0) {
    const rolledBack = await rollbackDestination(dest, createdId, uid);
    if (!rolledBack) {
      throw new CalendarMoveError('both_exist', { missing });
    }
    throw new CalendarMoveError('verification_failed', { missing });
  }

  // Step 4: Remove the original from the source account with sendSchedulingMessages: false.
  try {
    await source.client.destroyCalendarObjectRaw(source.id, source.accountId);
  } catch (error) {
    if (isServerRefusal(error)) {
      // If the source already reports notFound, the original is already gone.
      if (jmapErrorType(error) === 'notFound') {
        return { createdId, createdObject: readBack, localEvent };
      }
      const rolledBack = await rollbackDestination(dest, createdId, uid);
      throw new CalendarMoveError(rolledBack ? 'delete_refused' : 'both_exist', { cause: error });
    }
    // Lost response on destroy: ask the source server by uid before deciding whether to roll back.
    let remainingInSource: string[];
    try {
      remainingInSource = await source.client.findCalendarObjectIdsByUid(uid, source.accountId);
    } catch {
      // Source server unreachable: DO NOT delete the destination copy or we risk losing the event.
      throw new CalendarMoveError('delete_uncertain', { cause: error });
    }
    if (!remainingInSource.includes(source.id)) {
      // The destroy actually succeeded on the source server.
      return { createdId, createdObject: readBack, localEvent };
    }
    // The original is still in the source account: safely roll back the destination copy.
    const rolledBack = await rollbackDestination(dest, createdId, uid);
    if (!rolledBack) {
      throw new CalendarMoveError('both_exist', { cause: error });
    }
    if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
    throw new CalendarMoveError('delete_refused', { cause: error });
  }

  return { createdId, createdObject: readBack, localEvent };
}
