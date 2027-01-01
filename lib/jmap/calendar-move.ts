/**
 * Cross-account move for JMAP CalendarEvent and Task objects.
 *
 * JMAP has no cross-account CalendarEvent/copy or move. Moving an event or
 * task to a calendar of another JMAP account (a shared calendar on the same
 * server, or another signed-in login on the same or another server) creates
 * it in the destination account and removes the original only after reading
 * the new copy back, verifying every substantive property, and checking that
 * the original was not modified in the meantime (`ifInState` + fresh re-read).
 *
 * Every network call uses `networkOnly: true`: cross-account moves are never
 * queued in the offline store. When a response is lost in flight:
 * - On create: query by `uid` AND destination calendar, retry after a pause,
 *   and treat an object as ours only when it matches what we sent; never
 *   delete anything that was not proven ours.
 * - On destroy: once a destroy request has gone out without a clear answer,
 *   never roll back the destination copy; repeat the destroy with pauses until
 *   the server confirms "gone" or "not found", or report `delete_uncertain`.
 */

import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent, CalendarLink, CalendarRecurrenceRule } from '@/lib/jmap/types';
import { cleanRecurrenceRules, completeBareTaskDates, isTaskObject } from '@/lib/jmap/calendar-wire';
import { applyPatchObject } from '@/lib/jmap/patch-object';
import { isStandInId } from '@/lib/jmap/stand-in-ids';
import { OfflineUnavailableError, isNetworkFailure } from '@/lib/jmap/core/interceptor';
import {
  AccountUnavailableError,
  CredentialsRefusedError,
  RateLimitError,
  RequestNotSentError,
  RequestTimeoutError,
  jmapErrorProperties,
  jmapErrorType,
  type JmapError,
} from '@/lib/jmap/core/errors';
import { normalizeCalendarEventLike, normalizeStalwartPropertyNames } from '@/lib/calendar-event-normalization';
import { getEventEditability, canCreateEventsIn } from '@/lib/calendar-editability';
import { eventOrganizer, getParticipantList, hasGuestsWithoutOrganizer, userOrganizes } from '@/lib/calendar-participants';
import { getCalendarDefaultAlerts } from '@/lib/calendar-alerts';
import { parseDurationSeconds } from '@/lib/calendar-duration';
import { sameRecurrenceRules } from '@/lib/recurrence-rule';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { stableJson } from '@/lib/stable-json';
import { generateUUID } from '@/lib/uuid';
import { serverKey, useOfflineStore } from '@/lib/offline/state';
import { resolveAccountClient } from '@/lib/cross-account-ids';
import { baseEventStoreId, isServerRecurrenceInstance, storeIdBeside } from '@/lib/recurrence-instances';
import { splitStoreId } from '@/stores/calendar/routing';
import { notifyOfflineCalendarChanged } from '@/lib/jmap/offline-hooks';
import {
  CalendarMoveError,
  isServerRefusal,
  markServerRefusal,
  type CalendarMoveErrorCode,
  type CalendarMoveErrorDetails,
} from './calendar-move-error';

export {
  CalendarMoveError,
  isServerRefusal,
  markServerRefusal,
  type CalendarMoveErrorCode,
  type CalendarMoveErrorDetails,
};

/**
 * Throws `CalendarMoveError('offline')` when the browser is offline, the app
 * started offline, or any client involved in the move is offline-only or points
 * at a server currently recorded in `downServers`.
 */
export function assertMoveClientsOnline(
  clients: ReadonlyArray<IJMAPClient | null | undefined>,
  kind: 'event' | 'task' = 'event',
): void {
  const offline = useOfflineStore.getState();
  if (
    (typeof navigator !== 'undefined' && navigator.onLine === false)
    || offline.browserOffline
    || offline.startedOffline
  ) {
    throw new CalendarMoveError('offline', { kind });
  }
  for (const c of clients) {
    if (!c) continue;
    if (c.isOfflineOnly?.()) {
      throw new CalendarMoveError('offline', { kind });
    }
    const url = c.getServerUrl?.();
    if (url && offline.downServers.includes(serverKey(url))) {
      throw new CalendarMoveError('offline', { kind });
    }
  }
}

/**
 * Whether an error proves that the server definitely did NOT execute this write:
 * - JMAP method error or SetError returned by the JMAP server (`isServerRefusal`)
 * - Client-side pre-flight refusal (`RequestNotSentError`, `OfflineUnavailableError`)
 * - Auth, account, or rate-limit refusal (`CredentialsRefusedError`, `AccountUnavailableError`, `RateLimitError`)
 * - HTTP 4xx response (400, 401, 403, 404, 413, 429, etc.)
 *
 * Every 5xx (500, 502, 503, 504, ...), broken line, timeout, and non-JMAP
 * answer (HTML page, half answer, empty 200) is treated as "no answer".
 */
export function isDefiniteNonWrite(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  if (isServerRefusal(error)) return true;
  if (
    error instanceof CredentialsRefusedError
    || error instanceof AccountUnavailableError
    || error instanceof RateLimitError
    || error instanceof RequestNotSentError
    || error instanceof OfflineUnavailableError
  ) {
    return true;
  }
  const name = (error as { name?: string }).name;
  if (
    name === 'CredentialsRefusedError'
    || name === 'AccountUnavailableError'
    || name === 'RateLimitError'
    || name === 'RequestNotSentError'
    || name === 'OfflineUnavailableError'
  ) {
    return true;
  }
  const status = (error as { httpStatus?: unknown }).httpStatus;
  if (typeof status === 'number' && status >= 400 && status < 500) {
    return true;
  }
  return false;
}

function isOfflineOrUnreachable(error: unknown): boolean {
  if (error instanceof OfflineUnavailableError || error instanceof RequestTimeoutError || isNetworkFailure(error)) return true;
  if (error instanceof Error && (error.name === 'OfflineUnavailableError' || error.name === 'GatewayError' || error.name === 'RequestTimeoutError')) {
    return true;
  }
  return false;
}

function isPrivacyRefusal(error: unknown, original: Record<string, unknown>): boolean {
  if (!isServerRefusal(error)) return false;
  const errType = jmapErrorType(error);
  const props = jmapErrorProperties(error);
  const desc = ((error as JmapError).jmapDescription || (error instanceof Error ? error.message : '')).toLowerCase();
  if (errType === 'invalidProperties' && props.includes('privacy')) return true;
  if ((original.privacy === 'private' || original.privacy === 'secret') && (errType === 'invalidProperties' || errType === 'forbidden')) {
    if (desc.includes('privacy') || desc.includes('calendar owner')) return true;
  }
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

// ─── Time zone checks & canonicalization ────────────────────────────────────

const UTC_ALIASES = new Set([
  'utc', 'etc/utc', 'etc/uct', 'etc/universal', 'etc/zulu',
  'gmt', 'etc/gmt', 'etc/gmt+0', 'etc/gmt-0', 'etc/gmt0',
  'uct', 'universal', 'zulu', 'gmt+0', 'gmt-0', 'gmt0',
]);

/** Whether `tz` is a standard named IANA time zone (not a custom VTIMEZONE rule). */
export function isNamedIanaTimeZone(tz: string): boolean {
  const trimmed = tz.trim();
  if (!trimmed) return false;
  if (/^custom\//i.test(trimmed)) return false;
  if (UTC_ALIASES.has(trimmed.toLowerCase())) return true;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/** Canonicalizes harmless IANA time zone aliases (e.g. `UTC` and `Etc/UTC`). */
export function canonicalTimeZone(tz: string | null | undefined): string | null {
  if (typeof tz !== 'string') return null;
  const trimmed = tz.trim();
  if (!trimmed) return null;
  if (UTC_ALIASES.has(trimmed.toLowerCase())) return 'UTC';
  try {
    const resolved = new Intl.DateTimeFormat('en-US', { timeZone: trimmed }).resolvedOptions().timeZone;
    if (resolved && UTC_ALIASES.has(resolved.toLowerCase())) return 'UTC';
    return resolved || trimmed;
  } catch {
    return trimmed;
  }
}

function iCalendarHasCustomTzid(ical: unknown): boolean {
  if (!ical || typeof ical !== 'object') return false;
  const record = ical as Record<string, unknown>;
  // Stalwart exposes unmapped / custom DTSTART TZID in `convertedProperties.*.parameters.tzid`.
  if (record.convertedProperties && typeof record.convertedProperties === 'object') {
    for (const prop of Object.values(record.convertedProperties as Record<string, unknown>)) {
      if (!prop || typeof prop !== 'object') continue;
      const params = (prop as { parameters?: Record<string, unknown> }).parameters;
      if (params && typeof params === 'object') {
        for (const [pk, pv] of Object.entries(params)) {
          if (pk.toLowerCase() === 'tzid' && typeof pv === 'string' && !isNamedIanaTimeZone(pv)) {
            return true;
          }
        }
      }
    }
  }
  if (Array.isArray(record.properties)) {
    for (const entry of record.properties) {
      if (!Array.isArray(entry)) continue;
      const params = entry[1];
      if (params && typeof params === 'object') {
        for (const [pk, pv] of Object.entries(params as Record<string, unknown>)) {
          if (pk.toLowerCase() === 'tzid' && typeof pv === 'string' && !isNamedIanaTimeZone(pv)) {
            return true;
          }
        }
      }
    }
  }
  if (Array.isArray(record.components)) {
    for (const comp of record.components) {
      if (!Array.isArray(comp) || typeof comp[0] !== 'string') continue;
      if (comp[0].toLowerCase() === 'vtimezone') return true;
    }
  }
  return false;
}

function objectHasCustomTimeZone(obj: Record<string, unknown>): boolean {
  if (obj.timeZones && typeof obj.timeZones === 'object' && Object.keys(obj.timeZones as object).length > 0) {
    return true;
  }
  if (typeof obj.timeZone === 'string' && obj.timeZone.trim() && !isNamedIanaTimeZone(obj.timeZone)) {
    return true;
  }
  if (typeof obj.endTimeZone === 'string' && obj.endTimeZone.trim() && !isNamedIanaTimeZone(obj.endTimeZone)) {
    return true;
  }
  if (iCalendarHasCustomTzid(obj.iCalendar)) return true;
  return false;
}

/**
 * Whether an event (or any of its recurrence overrides) relies on custom
 * `VTIMEZONE` rules rather than a named IANA time zone.
 */
export function hasCustomTimeZone(event: Record<string, unknown> | Partial<CalendarEvent> | null | undefined): boolean {
  if (!event || typeof event !== 'object') return false;
  const record = event as Record<string, unknown>;
  if (objectHasCustomTimeZone(record)) return true;
  const overrides = record.recurrenceOverrides;
  if (overrides && typeof overrides === 'object') {
    for (const ov of Object.values(overrides as Record<string, unknown>)) {
      if (!ov || typeof ov !== 'object' || (ov as { excluded?: boolean }).excluded) continue;
      if (objectHasCustomTimeZone(ov as Record<string, unknown>)) return true;
    }
  }
  return false;
}

// ─── Guests & invitations (including JSON Pointer override patches) ─────────

/**
 * Extracts normalized participants from a recurrence override entry, handling
 * both full `participants` objects and JSON Pointer keys (`participants/<id>`
 * or `participants/<id>/<prop>`).
 */
function extractOverrideParticipants(entry: Record<string, unknown>): Record<string, unknown> | null {
  const combined: Record<string, Record<string, unknown>> = {};
  if (entry.participants && typeof entry.participants === 'object') {
    for (const [pid, pval] of Object.entries(entry.participants as Record<string, unknown>)) {
      if (pval && typeof pval === 'object') combined[pid] = structuredClone(pval as Record<string, unknown>);
    }
  }
  for (const [key, val] of Object.entries(entry)) {
    if (!key.startsWith('participants/')) continue;
    const parts = key.split('/');
    const pid = parts[1];
    if (!pid) continue;
    if (parts.length === 2) {
      if (val && typeof val === 'object') {
        combined[pid] = structuredClone(val as Record<string, unknown>);
      } else if (val === null) {
        delete combined[pid];
      }
    } else if (parts.length >= 3) {
      const existing = combined[pid] ?? {};
      existing[parts[2]] = val;
      combined[pid] = existing;
    }
  }
  return Object.keys(combined).length > 0 ? combined : null;
}

/** Whether an event (including its recurrence overrides and `participants/<id>` patches) has any guests. */
export function hasEventGuests(event: Partial<CalendarEvent> | Record<string, unknown> | null | undefined): boolean {
  if (!event || typeof event !== 'object') return false;
  const ev = normalizeCalendarEventLike(event as Partial<CalendarEvent>, 'server') as CalendarEvent;
  if (hasGuestsWithoutOrganizer(ev)) return true;
  if (ev.participants && getParticipantList(ev).some((p) => !p.isOrganizer)) return true;
  const overrides = ev.recurrenceOverrides;
  if (overrides && typeof overrides === 'object') {
    for (const entry of Object.values(overrides)) {
      if (!entry || typeof entry !== 'object' || (entry as { excluded?: boolean }).excluded) continue;
      const overrideParticipants = extractOverrideParticipants(entry as Record<string, unknown>);
      if (!overrideParticipants) continue;
      const pseudo = normalizeCalendarEventLike({
        organizerCalendarAddress: ev.organizerCalendarAddress,
        replyTo: ev.replyTo,
        participants: overrideParticipants as CalendarEvent['participants'],
      } as Partial<CalendarEvent>, 'server') as CalendarEvent;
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
  if (hasCustomTimeZone(event)) {
    throw new CalendarMoveError('custom_timezone');
  }
  const effectivePrivacy = ctx.updates?.privacy !== undefined ? ctx.updates.privacy : event.privacy;
  if (
    (effectivePrivacy === 'private' || effectivePrivacy === 'secret')
    && destCal.myRights?.mayUpdatePrivate === false
  ) {
    throw new CalendarMoveError('private_in_shared');
  }
}

export interface PreflightCrossAccountEventMoveParams {
  client?: IJMAPClient | null;
  event: CalendarEvent;
  destCalendarId: string;
  calendars: Calendar[];
  isSubscriptionCalendar: (calendarId: string) => boolean;
  userEmails: string[];
  updates?: Partial<CalendarEvent>;
  scope?: 'this' | 'this_and_future' | 'all';
  /** Loaded store events (used to resolve client-expanded occurrence masters when `findMasterEvent` is omitted). */
  loadedEvents?: CalendarEvent[];
  /** Master resolver for recurring occurrences. */
  findMasterEvent?: (occurrence: CalendarEvent) => Promise<CalendarEvent | null>;
}

/**
 * Checks every condition that can refuse a cross-account event move BEFORE
 * uploading attachments or saving any edit in the source account: connectivity
 * of both accounts, local rights/scope/guests/timezone/privacy, fresh server
 * copy of the whole event (master for recurring series) including overrides
 * and custom time zones, post-edit privacy against the destination calendar,
 * and destination UID collision.
 */
export async function preflightCrossAccountEventMove(
  params: PreflightCrossAccountEventMoveParams,
): Promise<{ targetEvent: CalendarEvent }> {
  const {
    client,
    event,
    destCalendarId,
    calendars,
    isSubscriptionCalendar,
    userEmails,
    updates,
    scope,
    loadedEvents,
    findMasterEvent,
  } = params;

  const destCal = calendars.find((c) => c.id === destCalendarId);
  const sourceClient = client ? resolveAccountClient(client, event.localAccountId) : null;
  const destClient = client ? resolveAccountClient(client, destCal?.localAccountId) : null;

  assertMoveClientsOnline([sourceClient, destClient], 'event');
  assertEventMovableAcrossAccounts(event, {
    calendars,
    isSubscriptionCalendar,
    userEmails,
    destCalendarId,
    updates,
    scope,
  });
  if (!destCal) throw new CalendarMoveError('readonly');

  const isRecurring = (event.recurrenceRules?.length ?? 0) > 0 || event.recurrenceId != null;
  let targetEvent = event;
  if (isRecurring) {
    try {
      if (findMasterEvent) {
        const master = await findMasterEvent(event);
        if (!master) throw new CalendarMoveError('occurrence');
        targetEvent = master;
      } else if (event.recurrenceId != null) {
        let master: CalendarEvent | null = null;
        if (isServerRecurrenceInstance(event) && event.baseEventId) {
          let fetched: CalendarEvent | null = null;
          if (typeof sourceClient?.getCalendarObjectFull === 'function') {
            const full = await sourceClient.getCalendarObjectFull(event.baseEventId, event.accountId);
            fetched = full ? (full.object as unknown as CalendarEvent) : null;
          } else if (sourceClient?.getCalendarEvent) {
            fetched = await sourceClient.getCalendarEvent(event.baseEventId, event.accountId);
          }
          if (fetched) {
            master = {
              ...fetched,
              id: baseEventStoreId(event) ?? fetched.id,
              originalId: fetched.id,
              originalCalendarIds: fetched.calendarIds,
              calendarIds: event.calendarIds,
              accountId: event.accountId,
              accountName: event.accountName,
              localAccountId: event.localAccountId,
              isShared: event.isShared,
            };
          }
        } else {
          const fromLoaded = loadedEvents?.find((e) =>
            e.uid === event.uid && !e.recurrenceId && (e.recurrenceRules?.length ?? 0) > 0
            && e.localAccountId === event.localAccountId && e.accountId === event.accountId,
          );
          if (fromLoaded) {
            master = fromLoaded;
          } else if (event.uid) {
            let found: CalendarEvent | undefined;
            if (typeof sourceClient?.findCalendarObjectIdsByUid === 'function' && typeof sourceClient?.getCalendarObjectFull === 'function') {
              const ids = await sourceClient.findCalendarObjectIdsByUid(event.uid, event.accountId);
              for (const candidateId of ids) {
                const got = await sourceClient.getCalendarObjectFull(candidateId, event.accountId);
                const obj = got?.object as unknown as CalendarEvent | undefined;
                if (obj && !obj.recurrenceId && (obj.recurrenceRules?.length ?? 0) > 0) {
                  found = obj;
                  break;
                }
              }
            } else if (sourceClient?.queryCalendarEvents) {
              const results = await sourceClient.queryCalendarEvents(
                { uid: event.uid },
                undefined,
                undefined,
                event.localAccountId ? event.accountId : undefined,
              );
              found = results.find((e) => !e.recurrenceId && (e.recurrenceRules?.length ?? 0) > 0);
            }
            if (found) {
              const id = event.localAccountId ? storeIdBeside(event, found.id) : found.id;
              if (id) {
                master = event.localAccountId
                  ? {
                      ...found,
                      id,
                      originalId: found.id,
                      originalCalendarIds: found.calendarIds,
                      calendarIds: event.calendarIds,
                      accountId: event.accountId,
                      accountName: event.accountName,
                      localAccountId: event.localAccountId,
                      isShared: event.isShared,
                    }
                  : found;
              }
            }
          }
        }
        if (!master) throw new CalendarMoveError('occurrence');
        targetEvent = master;
      }
    } catch (error) {
      if (error instanceof CalendarMoveError) throw error;
      if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
      throw error;
    }
  }

  const sourceStoreBaseId = baseEventStoreId(targetEvent) ?? targetEvent.id;
  const sourceParts = splitStoreId(sourceStoreBaseId);
  const sourceRawId = isServerRecurrenceInstance(targetEvent) && targetEvent.baseEventId
    ? targetEvent.baseEventId
    : (targetEvent.originalId && !targetEvent.recurrenceId ? targetEvent.originalId : sourceParts.rawId);
  const sourceAccountId = targetEvent.accountId || sourceParts.accountId || sourceClient?.getCalendarsAccountId?.() || '';

  const destParts = splitStoreId(destCal.id);
  const destAccountId = destCal.accountId || destParts.accountId || destClient?.getCalendarsAccountId?.() || '';

  if (isStandInId(sourceRawId)) {
    throw new CalendarMoveError('offline');
  }

  let freshUid = targetEvent.uid;
  if (sourceClient && typeof sourceClient.getCalendarObjectFull === 'function' && sourceAccountId) {
    let step1: { object: Record<string, unknown>; state: string } | null;
    try {
      step1 = await sourceClient.getCalendarObjectFull(sourceRawId, sourceAccountId);
    } catch (error) {
      if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
      throw error;
    }
    if (!step1) throw new CalendarMoveError('not_found');
    const fresh = step1.object;
    if (fresh.recurrenceId != null) throw new CalendarMoveError('occurrence');
    if (isReceivedInvitation(fresh, userEmails)) throw new CalendarMoveError('invitation');
    if (hasEventGuests(fresh)) throw new CalendarMoveError('guests');
    if (updates?.participants && hasEventGuests({ ...fresh, participants: updates.participants })) {
      throw new CalendarMoveError('guests');
    }
    if (hasCustomTimeZone(fresh)) throw new CalendarMoveError('custom_timezone');
    const effectivePrivacy = updates?.privacy !== undefined ? updates.privacy : (fresh.privacy as string | undefined);
    if (
      (effectivePrivacy === 'private' || effectivePrivacy === 'secret')
      && destCal.myRights?.mayUpdatePrivate === false
    ) {
      throw new CalendarMoveError('private_in_shared');
    }
    if (typeof fresh.uid === 'string' && fresh.uid) {
      freshUid = fresh.uid;
    }
  }

  if (destClient && typeof destClient.findCalendarObjectIdsByUid === 'function' && destAccountId && freshUid) {
    let existingInDest: string[];
    try {
      existingInDest = await destClient.findCalendarObjectIdsByUid(freshUid, destAccountId);
    } catch (error) {
      if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { cause: error });
      throw error;
    }
    if (existingInDest.length > 0) {
      throw new CalendarMoveError('already_exists');
    }
  }

  return { targetEvent };
}

// ─── Blob attachment collection & rewrite (including JSON Pointer overrides) ─

interface BlobRef {
  blobId: string;
  name: string;
  contentType: string;
}

function recordBlobLink(link: unknown, out: Map<string, BlobRef>): void {
  if (!link || typeof link !== 'object') return;
  const l = link as CalendarLink;
  if (typeof l.blobId !== 'string' || !l.blobId) return;
  if (!out.has(l.blobId)) {
    out.set(l.blobId, {
      blobId: l.blobId,
      name: l.title?.trim() || l.blobId,
      contentType: l.contentType || 'application/octet-stream',
    });
  }
}

function collectBlobRefsFromLinks(links: unknown, out: Map<string, BlobRef>): void {
  if (!links || typeof links !== 'object') return;
  for (const link of Object.values(links as Record<string, CalendarLink | null | undefined>)) {
    recordBlobLink(link, out);
  }
}

function collectBlobRefsFromLocationMap(locs: unknown, out: Map<string, BlobRef>): void {
  if (!locs || typeof locs !== 'object') return;
  for (const loc of Object.values(locs as Record<string, Record<string, unknown> | null>)) {
    if (loc && typeof loc === 'object') collectBlobRefsFromLinks(loc.links, out);
  }
}

function collectBlobRefsFromOverride(ov: Record<string, unknown>, out: Map<string, BlobRef>): void {
  collectBlobRefsFromLinks(ov.links, out);
  collectBlobRefsFromLocationMap(ov.locations, out);
  collectBlobRefsFromLocationMap(ov.virtualLocations, out);
  // Stalwart stores per-occurrence attachments as JSON Pointer keys (`links/<id>`, `locations/<id>/links/<lid>`, etc.).
  for (const [key, val] of Object.entries(ov)) {
    if (key.startsWith('links/')) {
      const parts = key.split('/');
      if (parts.length === 2) {
        recordBlobLink(val, out);
      } else if (parts.length === 3 && parts[2] === 'blobId' && typeof val === 'string' && val) {
        if (!out.has(val)) {
          const title = ov[`links/${parts[1]}/title`];
          const ct = ov[`links/${parts[1]}/contentType`];
          out.set(val, {
            blobId: val,
            name: typeof title === 'string' && title.trim() ? title.trim() : val,
            contentType: typeof ct === 'string' && ct ? ct : 'application/octet-stream',
          });
        }
      }
    } else if (key.startsWith('locations/') || key.startsWith('virtualLocations/')) {
      const parts = key.split('/');
      if (parts[2] === 'links') {
        if (parts.length === 3) collectBlobRefsFromLinks(val, out);
        else if (parts.length === 4) recordBlobLink(val, out);
        else if (parts.length === 5 && parts[4] === 'blobId' && typeof val === 'string' && val && !out.has(val)) {
          out.set(val, { blobId: val, name: val, contentType: 'application/octet-stream' });
        }
      } else if (parts.length === 2 && val && typeof val === 'object') {
        collectBlobRefsFromLinks((val as Record<string, unknown>).links, out);
      }
    }
  }
}

/** Collects every unique blob attachment referenced anywhere in the event/task payload (including override patches). */
export function collectPayloadBlobs(payload: Record<string, unknown>): BlobRef[] {
  const out = new Map<string, BlobRef>();
  collectBlobRefsFromLinks(payload.links, out);
  collectBlobRefsFromLocationMap(payload.locations, out);
  collectBlobRefsFromLocationMap(payload.virtualLocations, out);
  if (payload.recurrenceOverrides && typeof payload.recurrenceOverrides === 'object') {
    for (const ov of Object.values(payload.recurrenceOverrides as Record<string, Record<string, unknown> | null>)) {
      if (ov && typeof ov === 'object') collectBlobRefsFromOverride(ov, out);
    }
  }
  return Array.from(out.values());
}

function rewriteSingleLinkBlob(link: unknown, map: Map<string, string>): void {
  if (!link || typeof link !== 'object') return;
  const record = link as Record<string, unknown>;
  if (typeof record.blobId !== 'string') return;
  const mapped = map.get(record.blobId);
  if (mapped) record.blobId = mapped;
}

function rewriteLinksBlobs(links: unknown, map: Map<string, string>): void {
  if (!links || typeof links !== 'object') return;
  for (const link of Object.values(links as Record<string, Record<string, unknown> | null>)) {
    rewriteSingleLinkBlob(link, map);
  }
}

function rewriteLocationMapBlobs(locs: unknown, map: Map<string, string>): void {
  if (!locs || typeof locs !== 'object') return;
  for (const loc of Object.values(locs as Record<string, Record<string, unknown> | null>)) {
    if (loc && typeof loc === 'object') rewriteLinksBlobs(loc.links, map);
  }
}

function rewriteOverrideBlobs(ov: Record<string, unknown>, map: Map<string, string>): void {
  rewriteLinksBlobs(ov.links, map);
  rewriteLocationMapBlobs(ov.locations, map);
  rewriteLocationMapBlobs(ov.virtualLocations, map);
  for (const [key, val] of Object.entries(ov)) {
    if (key.startsWith('links/')) {
      const parts = key.split('/');
      if (parts.length === 2) {
        rewriteSingleLinkBlob(val, map);
      } else if (parts.length === 3 && parts[2] === 'blobId' && typeof val === 'string') {
        const mapped = map.get(val);
        if (mapped) ov[key] = mapped;
      }
    } else if (key.startsWith('locations/') || key.startsWith('virtualLocations/')) {
      const parts = key.split('/');
      if (parts[2] === 'links') {
        if (parts.length === 3) rewriteLinksBlobs(val, map);
        else if (parts.length === 4) rewriteSingleLinkBlob(val, map);
        else if (parts.length === 5 && parts[4] === 'blobId' && typeof val === 'string') {
          const mapped = map.get(val);
          if (mapped) ov[key] = mapped;
        }
      } else if (parts.length === 2 && val && typeof val === 'object') {
        rewriteLinksBlobs((val as Record<string, unknown>).links, map);
      }
    }
  }
}

function rewritePayloadBlobs(payload: Record<string, unknown>, map: Map<string, string>): Record<string, unknown> {
  if (map.size === 0) return payload;
  const copy = structuredClone(payload);
  rewriteLinksBlobs(copy.links, map);
  rewriteLocationMapBlobs(copy.locations, map);
  rewriteLocationMapBlobs(copy.virtualLocations, map);
  if (copy.recurrenceOverrides && typeof copy.recurrenceOverrides === 'object') {
    for (const ov of Object.values(copy.recurrenceOverrides as Record<string, Record<string, unknown> | null>)) {
      if (ov && typeof ov === 'object') rewriteOverrideBlobs(ov, map);
    }
  }
  return copy;
}

async function transferBlobs(
  blobs: BlobRef[],
  source: MoveCalendarObjectSource,
  dest: MoveCalendarObjectDestination,
  kind: 'event' | 'task',
): Promise<Map<string, string>> {
  const result = new Map<string, string>();
  if (blobs.length === 0) return result;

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
          throw new CalendarMoveError('attachment_failed', { kind, attachmentName: blob.name });
        }
        result.set(blob.blobId, destId);
      }
      return result;
    } catch (error) {
      if (error instanceof CalendarMoveError) throw error;
      if (isOfflineOrUnreachable(error)) {
        throw new CalendarMoveError('offline', { kind, cause: error });
      }
      const errType = jmapErrorType(error);
      if (errType !== 'unknownMethod' && errType !== 'unsupported') {
        const failed = blobs.length === 1 ? blobs[0] : await findFailingCopyBlob(blobs, source, dest) ?? blobs[0];
        throw new CalendarMoveError('attachment_failed', { kind, attachmentName: failed.name, cause: error });
      }
    }
  }

  for (const blob of blobs) {
    try {
      const data = await source.client.fetchBlob(blob.blobId, blob.name, blob.contentType, source.accountId);
      const bytes = await data.arrayBuffer();
      const file = new File([bytes], blob.name, { type: blob.contentType || data.type || 'application/octet-stream' });
      const uploaded = await dest.client.uploadBlob(file, { accountId: dest.accountId, noHold: true });
      if (!uploaded?.blobId) {
        throw new CalendarMoveError('attachment_failed', { kind, attachmentName: blob.name });
      }
      result.set(blob.blobId, uploaded.blobId);
    } catch (error) {
      if (error instanceof CalendarMoveError) throw error;
      if (isOfflineOrUnreachable(error)) {
        throw new CalendarMoveError('offline', { kind, cause: error });
      }
      throw new CalendarMoveError('attachment_failed', { kind, attachmentName: blob.name, cause: error });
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

// ─── Payload builder ────────────────────────────────────────────────────────

export type CalendarAlertDefaults = Partial<Pick<Calendar, 'defaultAlertsWithTime' | 'defaultAlertsWithoutTime'>>;

/**
 * Strips server-set fields, applies an optional task patch, materializes
 * calendar default reminders when moving into a calendar without defaults,
 * sets the destination calendarId, and keeps all unknown fields and `iCalendar`.
 */
export function buildMovedPayload(
  fresh: Record<string, unknown>,
  destCalendarId: string,
  options: {
    kind: 'event' | 'task';
    patch?: Record<string, unknown>;
    sourceCalendar?: CalendarAlertDefaults | null;
    destCalendar?: CalendarAlertDefaults | null;
  },
): Record<string, unknown> {
  const base: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fresh)) {
    if (STRIP_ON_CREATE.has(key)) continue;
    base[key] = structuredClone(value);
  }

  const normalizedBase = normalizeStalwartPropertyNames(base as Partial<CalendarEvent>) as Record<string, unknown>;
  const patched = options.patch
    ? applyPatchObject(normalizedBase, options.patch)
    : normalizedBase;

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

  if (typeof patched.uid !== 'string' || !patched.uid) {
    patched.uid = generateUUID();
  }

  patched.calendarIds = { [destCalendarId]: true };

  // An event using its calendar's default reminders keeps `useDefaultAlerts: true`
  // with no explicit reminders when the new calendar has defaults; when the new
  // calendar has none, it carries the old calendar's defaults as its own reminders.
  if (patched.useDefaultAlerts === true) {
    const allDay = Boolean(patched.showWithoutTime);
    const destDefaults = options.destCalendar
      ? getCalendarDefaultAlerts(options.destCalendar as Calendar, allDay)
      : undefined;
    const sourceDefaults = getCalendarDefaultAlerts(options.sourceCalendar as Calendar | null | undefined, allDay);
    if (options.destCalendar && !destDefaults && sourceDefaults) {
      patched.useDefaultAlerts = false;
      patched.alerts = structuredClone(sourceDefaults);
    } else {
      delete patched.alerts;
    }
  }

  if (options.kind === 'task') {
    patched['@type'] = 'Task';
    const withDates = completeBareTaskDates(patched as Record<string, unknown>);
    withDates.timeZone = withDates.timeZone ?? null;
    cleanRecurrenceRules(withDates);
    return withDates;
  }

  patched['@type'] = patched['@type'] || 'Event';
  if (!hasEventGuests(patched)) {
    delete patched.participants;
    delete patched.organizerCalendarAddress;
    delete patched.replyTo;
    // Also strip lone-owner participant keys inside overrides so no dangling JSON Pointer remains.
    if (patched.recurrenceOverrides && typeof patched.recurrenceOverrides === 'object') {
      for (const ov of Object.values(patched.recurrenceOverrides as Record<string, Record<string, unknown>>)) {
        if (!ov || typeof ov !== 'object') continue;
        delete ov.participants;
        for (const k of Object.keys(ov)) {
          if (k.startsWith('participants/')) delete ov[k];
        }
      }
    }
  }
  cleanRecurrenceRules(patched);
  return patched;
}

// ─── Comparison (Step 3) ────────────────────────────────────────────────────

const TASK_PROGRESS_NORMALIZATION: Record<string, string> = {
  'needs-action': 'needs-action',
  needs_action: 'needs-action',
  'in-process': 'in-process',
  in_process: 'in-process',
  completed: 'completed',
  failed: 'failed',
  cancelled: 'cancelled',
  canceled: 'cancelled',
};

function normalizeTaskProgress(value: unknown): string {
  const raw = normStr(value).trim().toLowerCase();
  if (!raw) return '';
  return TASK_PROGRESS_NORMALIZATION[raw] ?? raw.replaceAll('_', '-');
}

function normStr(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function normDateTime(value: unknown): string | null {
  if (typeof value !== 'string' || !value) return null;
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
      links: extractLinkSignatures(loc.links),
    }))
    .sort();
}

function normalizeVirtualLocations(vlocs: unknown): string[] {
  if (!vlocs || typeof vlocs !== 'object') return [];
  return Object.values(vlocs as Record<string, Record<string, unknown> | null>)
    .filter((v): v is Record<string, unknown> => !!v && typeof v === 'object')
    .map((v) => stableJson({
      uri: normStr(v.uri),
      name: normStr(v.name),
      description: normStr(v.description),
      links: extractLinkSignatures(v.links),
    }))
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

function extractLinkSignatures(links: unknown): { blobs: string[]; uris: string[] } {
  const blobs: string[] = [];
  const uris: string[] = [];
  if (!links || typeof links !== 'object') return { blobs, uris };
  for (const link of Object.values(links as Record<string, CalendarLink | null | undefined>)) {
    if (!link || typeof link !== 'object') continue;
    if (typeof link.blobId === 'string' && link.blobId) {
      blobs.push(stableJson({
        title: normStr(link.title),
        contentType: normStr(link.contentType).toLowerCase(),
        size: typeof link.size === 'number' ? link.size : null,
      }));
    } else if (typeof link.href === 'string' && link.href) {
      uris.push(stableJson({
        href: link.href,
        title: normStr(link.title),
        rel: normStr(link.rel).toLowerCase(),
        contentType: normStr(link.contentType).toLowerCase(),
        display: normStr(link.display).toLowerCase(),
      }));
    }
  }
  blobs.sort();
  uris.sort();
  return { blobs, uris };
}

function extractOverrideLinksObject(ov: Record<string, unknown>): Record<string, CalendarLink> {
  const out: Record<string, CalendarLink> = {};
  if (ov.links && typeof ov.links === 'object') {
    for (const [lid, lval] of Object.entries(ov.links as Record<string, unknown>)) {
      if (lval && typeof lval === 'object') out[lid] = structuredClone(lval as CalendarLink);
    }
  }
  for (const [key, val] of Object.entries(ov)) {
    if (!key.startsWith('links/')) continue;
    const parts = key.split('/');
    const lid = parts[1];
    if (!lid) continue;
    if (parts.length === 2) {
      if (val && typeof val === 'object') out[lid] = structuredClone(val as CalendarLink);
      else if (val === null) delete out[lid];
    } else if (parts.length === 3) {
      const existing = (out[lid] ?? {}) as unknown as Record<string, unknown>;
      existing[parts[2]] = val;
      out[lid] = existing as unknown as CalendarLink;
    }
  }
  return out;
}

function linksMatch(expectedLinks: unknown, actualLinks: unknown): boolean {
  const exp = extractLinkSignatures(expectedLinks);
  const act = extractLinkSignatures(actualLinks);
  if (exp.blobs.length !== act.blobs.length) return false;
  for (let i = 0; i < exp.blobs.length; i++) {
    if (exp.blobs[i] !== act.blobs[i]) return false;
  }
  if (exp.uris.length !== act.uris.length) return false;
  for (let i = 0; i < exp.uris.length; i++) {
    if (exp.uris[i] !== act.uris[i]) return false;
  }
  return true;
}

/** Server-managed iCalendar properties that legitimately change on create. */
const VOLATILE_ICAL_PROPS = new Set(['dtstamp', 'created', 'last-modified', 'sequence', 'prodid', 'uid']);

function normalizeICalendarProperties(ical: unknown): Map<string, string[]> {
  const out = new Map<string, string[]>();
  if (!ical || typeof ical !== 'object') return out;
  const props = (ical as { properties?: unknown }).properties;
  if (!Array.isArray(props)) return out;
  for (const entry of props) {
    if (!Array.isArray(entry) || typeof entry[0] !== 'string') continue;
    const name = entry[0].toLowerCase();
    if (VOLATILE_ICAL_PROPS.has(name)) continue;
    const params = entry[1] && typeof entry[1] === 'object' ? entry[1] : {};
    const type = typeof entry[2] === 'string' ? entry[2].toLowerCase() : '';
    const value = entry[3] ?? null;
    const sig = stableJson({ params, type, value });
    const list = out.get(name) ?? [];
    list.push(sig);
    out.set(name, list);
  }
  for (const list of out.values()) list.sort();
  return out;
}

function normalizeICalendarComponents(ical: unknown): string[] {
  if (!ical || typeof ical !== 'object') return [];
  const comps = (ical as { components?: unknown }).components;
  if (!Array.isArray(comps)) return [];
  return comps.map((c) => stableJson(c)).sort();
}

function iCalendarMatches(expectedIcal: unknown, actualIcal: unknown): boolean {
  const expProps = normalizeICalendarProperties(expectedIcal);
  if (expProps.size > 0) {
    const actProps = normalizeICalendarProperties(actualIcal);
    for (const [name, vals] of expProps.entries()) {
      const got = actProps.get(name);
      if (!got || stableJson(vals) !== stableJson(got)) return false;
    }
  }
  const expComps = normalizeICalendarComponents(expectedIcal);
  if (expComps.length > 0) {
    const actComps = normalizeICalendarComponents(actualIcal);
    if (stableJson(expComps) !== stableJson(actComps)) return false;
  }
  return true;
}

function normalizeRelatedTo(relatedTo: unknown): string {
  if (!relatedTo || typeof relatedTo !== 'object') return '';
  const entries = Object.entries(relatedTo as Record<string, unknown>)
    .filter(([, v]) => v && typeof v === 'object')
    .map(([uid, v]) => [uid, activeKeys((v as { relation?: unknown }).relation)] as const)
    .sort(([a], [b]) => a.localeCompare(b));
  return entries.length > 0 ? stableJson(entries) : '';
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

function compareOverrideEntry(expOv: Record<string, unknown>, actOv: Record<string, unknown>): boolean {
  if (Boolean(expOv.excluded) !== Boolean(actOv.excluded)) return false;
  if (expOv.excluded) return true;

  if (expOv.title !== undefined && normStr(expOv.title) !== normStr(actOv.title)) return false;
  if (expOv.start !== undefined && normDateTime(expOv.start) !== normDateTime(actOv.start)) return false;
  if (expOv.showWithoutTime !== undefined && Boolean(expOv.showWithoutTime) !== Boolean(actOv.showWithoutTime)) return false;
  if (expOv.duration !== undefined) {
    const allDay = Boolean(expOv.showWithoutTime);
    const expDur = normDuration(expOv.duration, allDay);
    const actDur = normDuration(actOv.duration, Boolean(actOv.showWithoutTime));
    if (expDur !== null && actDur !== expDur) return false;
  }
  if (expOv.timeZone !== undefined && canonicalTimeZone(expOv.timeZone as string | null) !== canonicalTimeZone(actOv.timeZone as string | null)) {
    return false;
  }
  if (expOv.endTimeZone !== undefined && canonicalTimeZone(expOv.endTimeZone as string | null) !== canonicalTimeZone(actOv.endTimeZone as string | null)) {
    return false;
  }
  if (expOv.description !== undefined && normStr(expOv.description) !== normStr(actOv.description)) return false;
  if (expOv.descriptionContentType !== undefined) {
    const expCt = normStr(expOv.descriptionContentType).toLowerCase() || 'text/plain';
    const actCt = normStr(actOv.descriptionContentType).toLowerCase() || 'text/plain';
    if (expCt !== actCt) return false;
  }
  if (expOv.status !== undefined && (normStr(expOv.status) || 'confirmed') !== (normStr(actOv.status) || 'confirmed')) return false;
  if (expOv.freeBusyStatus !== undefined && (normStr(expOv.freeBusyStatus) || 'busy') !== (normStr(actOv.freeBusyStatus) || 'busy')) return false;
  if (expOv.privacy !== undefined && (normStr(expOv.privacy) || 'public') !== (normStr(actOv.privacy) || 'public')) return false;
  if (expOv.color !== undefined && normStr(expOv.color).toLowerCase() !== normStr(actOv.color).toLowerCase()) return false;
  if (expOv.priority !== undefined && Number(expOv.priority ?? 0) !== Number(actOv.priority ?? 0)) return false;
  if (expOv.keywords !== undefined && stableJson(activeKeys(expOv.keywords)) !== stableJson(activeKeys(actOv.keywords))) return false;
  if (expOv.categories !== undefined && stableJson(activeKeys(expOv.categories)) !== stableJson(activeKeys(actOv.categories))) return false;
  if (expOv.locations !== undefined && stableJson(normalizeLocations(expOv.locations)) !== stableJson(normalizeLocations(actOv.locations))) return false;
  if (expOv.virtualLocations !== undefined && stableJson(normalizeVirtualLocations(expOv.virtualLocations)) !== stableJson(normalizeVirtualLocations(actOv.virtualLocations))) {
    return false;
  }
  if (expOv.useDefaultAlerts !== undefined && Boolean(expOv.useDefaultAlerts) !== Boolean(actOv.useDefaultAlerts)) return false;
  if (expOv.alerts !== undefined && !expOv.useDefaultAlerts && stableJson(normalizeAlerts(expOv.alerts)) !== stableJson(normalizeAlerts(actOv.alerts))) return false;
  if (expOv.due !== undefined && normDateTime(expOv.due) !== normDateTime(actOv.due)) return false;
  if (expOv.progress !== undefined && normalizeTaskProgress(expOv.progress) !== normalizeTaskProgress(actOv.progress)) return false;
  if (expOv.percentComplete !== undefined && Number(expOv.percentComplete) !== Number(actOv.percentComplete)) return false;

  const expLinks = extractOverrideLinksObject(expOv);
  if (Object.keys(expLinks).length > 0) {
    const actLinks = extractOverrideLinksObject(actOv);
    if (!linksMatch(expLinks, actLinks)) return false;
  }
  if (!iCalendarMatches(expOv.iCalendar, actOv.iCalendar)) return false;
  return true;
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
  if (expected.descriptionContentType != null || actual.descriptionContentType != null) {
    const expCt = normStr(expected.descriptionContentType).toLowerCase() || 'text/plain';
    const actCt = normStr(actual.descriptionContentType).toLowerCase() || 'text/plain';
    if (expCt !== actCt) missing.push('descriptionContentType');
  }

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
    const expTz = canonicalTimeZone(expected.timeZone as string | null | undefined);
    const actTz = canonicalTimeZone(actual.timeZone as string | null | undefined);
    if (expTz !== actTz) missing.push('timeZone');

    const expEndTz = canonicalTimeZone(expected.endTimeZone as string | null | undefined);
    const actEndTz = canonicalTimeZone(actual.endTimeZone as string | null | undefined);
    if (expEndTz !== actEndTz) missing.push('endTimeZone');
  }

  if (expected.timeZones && typeof expected.timeZones === 'object' && Object.keys(expected.timeZones as object).length > 0) {
    if (stableJson(expected.timeZones) !== stableJson(actual.timeZones ?? null)) {
      missing.push('timeZones');
    }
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

  if (Number(expected.priority ?? 0) !== Number(actual.priority ?? 0)) {
    missing.push('priority');
  }

  if (stableJson(activeKeys(expected.keywords)) !== stableJson(activeKeys(actual.keywords))) {
    missing.push('keywords');
  }

  if (expected.categories !== undefined && stableJson(activeKeys(expected.categories)) !== stableJson(activeKeys(actual.categories))) {
    missing.push('categories');
  }

  if (normalizeRelatedTo(expected.relatedTo) !== normalizeRelatedTo(actual.relatedTo)) {
    missing.push('relatedTo');
  }

  if (stableJson(normalizeLocations(expected.locations)) !== stableJson(normalizeLocations(actual.locations))) {
    missing.push('locations');
  }

  if (stableJson(normalizeVirtualLocations(expected.virtualLocations)) !== stableJson(normalizeVirtualLocations(actual.virtualLocations))) {
    missing.push('virtualLocations');
  }

  // Alerts: when using the destination calendar's default reminders, only the
  // flag is checked (the destination supplies its own defaults); otherwise
  // explicit reminders (including materialized old defaults) must match.
  if (expected.useDefaultAlerts) {
    if (!actual.useDefaultAlerts) missing.push('useDefaultAlerts');
  } else {
    const expAlerts = normalizeAlerts(expected.alerts);
    const actAlerts = normalizeAlerts(actual.alerts);
    if (stableJson(expAlerts) !== stableJson(actAlerts)) {
      missing.push('alerts');
    }
  }

  // Links / attachments: every expected blob attachment and URI link (with metadata) must match.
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

  // Recurrence overrides: every excluded or modified occurrence and all of its fields must survive.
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
    if (!actOv || !compareOverrideEntry(expOv, actOv)) {
      missing.push('recurrenceOverrides');
      break;
    }
  }

  // Unmapped iCalendar properties (X- and non-X- like RESOURCES/CONTACT/COMMENT, with parameters) and components.
  if (!iCalendarMatches(expected.iCalendar, actual.iCalendar)) {
    missing.push('iCalendar');
  }

  // Task-specific properties.
  if (kind === 'task' || isTaskObject(expected)) {
    if (normDateTime(expected.due) !== normDateTime(actual.due)) missing.push('due');
    if (expected.progress != null && normalizeTaskProgress(expected.progress) !== normalizeTaskProgress(actual.progress)) {
      missing.push('progress');
    }
    if (expected.percentComplete != null && Number(expected.percentComplete) !== Number(actual.percentComplete)) {
      missing.push('percentComplete');
    }
  }

  return missing;
}

/**
 * Produces a deterministic snapshot of a source object's substantive content
 * so we can detect whether another client edited it between Step 1 and Step 4.
 */
function sourceContentFingerprint(obj: Record<string, unknown>): string {
  const cleaned: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === 'updated' || k === 'created' || k === 'sequence' || k === 'utcStart' || k === 'utcEnd') continue;
    cleaned[k] = v;
  }
  return stableJson(cleaned);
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
  /** Optional patch (used by tasks; events save edits first and move unchanged). */
  patch?: Record<string, unknown>;
  /** User's calendar addresses in the source account (for fresh-copy invitation/guest checks). */
  userEmails?: string[];
  /** Source calendar default alerts (used to preserve reminders when destination has no defaults). */
  sourceCalendar?: CalendarAlertDefaults | null;
  /** Destination calendar default alerts. */
  destCalendar?: CalendarAlertDefaults | null;
  /** Optional display name of the source calendar (for clear uncertain-state messages). */
  sourceCalendarName?: string;
  /** Optional display name of the destination calendar (for clear uncertain-state messages). */
  destCalendarName?: string;
  /** Lazy lookup of source & destination calendar defaults, called when `fresh.useDefaultAlerts === true` and either calendar's defaults were not provided. */
  resolveCalendarDefaults?: (sourceCalendarId: string | null) => Promise<{
    sourceCalendar?: CalendarAlertDefaults | null;
    destCalendar?: CalendarAlertDefaults | null;
  }>;
  /** Pause schedule (ms) when retrying create UID lookup after a lost answer. */
  createRecoveryDelaysMs?: readonly number[];
  /** Pause schedule (ms) when repeating destroy after a lost answer. */
  destroyRetryDelaysMs?: readonly number[];
  /** Max `stateMismatch` re-reads when other objects in the source account change during destroy. */
  maxStateMismatchRetries?: number;
}

export interface MoveCalendarObjectResult {
  createdId: string;
  createdObject: Record<string, unknown>;
  /** True when a lost create or destroy answer was recovered via UID/retry. */
  recoveredByUid: boolean;
}

const DEFAULT_CREATE_RECOVERY_DELAYS_MS = [1500, 3000] as const;
const DEFAULT_DESTROY_RETRY_DELAYS_MS = [1000, 2000, 4000] as const;
const DEFAULT_MAX_STATE_MISMATCH_RETRIES = 4;
const STATE_MISMATCH_PAUSE_MS = 50;

function sleep(ms: number): Promise<void> {
  return ms > 0 ? new Promise((resolve) => setTimeout(resolve, ms)) : Promise.resolve();
}

type RollbackOutcome = 'removed' | 'still_there' | 'uncertain';

/**
 * Best-effort rollback of a copy proven to be created by us in the destination
 * account. Treats 5xx, broken lines, timeouts, and non-JMAP answers as "no answer":
 * checks by `uid` and destination calendar and retries idempotently instead of
 * assuming the rollback was refused.
 */
async function rollbackDestination(
  dest: MoveCalendarObjectDestination,
  createdId: string,
  uid: string,
  retryDelaysMs: readonly number[] = DEFAULT_DESTROY_RETRY_DELAYS_MS,
): Promise<RollbackOutcome> {
  let unansweredSent = false;
  for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
    if (attempt > 0) await sleep(retryDelaysMs[attempt - 1]);
    try {
      await dest.client.destroyCalendarObjectRaw(createdId, dest.accountId);
      return 'removed';
    } catch (error) {
      if (jmapErrorType(error) === 'notFound') return 'removed';
      if (isDefiniteNonWrite(error)) return unansweredSent ? 'uncertain' : 'still_there';
      unansweredSent = true;
      try {
        const ids = await dest.client.findCalendarObjectIdsByUid(uid, dest.accountId, { inCalendar: dest.calendarId });
        if (!ids.includes(createdId)) return 'removed';
      } catch {
        // Still unanswered: try again after pause if attempts remain.
      }
    }
  }
  return 'uncertain';
}

/**
 * Searches destination by `uid` AND `dest.calendarId` after a lost create
 * response, returning a candidate ONLY if it matches what we sent. Any other
 * object sharing the `uid` is left completely untouched.
 */
async function findCreatedCopyByUid(
  dest: MoveCalendarObjectDestination,
  uid: string,
  expected: Record<string, unknown>,
  kind: 'event' | 'task',
  delaysMs: readonly number[],
): Promise<{ id: string; object: Record<string, unknown>; duplicateCount: number } | null> {
  const tryOnce = async (): Promise<{ id: string; object: Record<string, unknown>; duplicateCount: number } | null> => {
    const ids = await dest.client.findCalendarObjectIdsByUid(uid, dest.accountId, { inCalendar: dest.calendarId });
    const matches: Array<{ id: string; object: Record<string, unknown> }> = [];
    for (const candidateId of ids) {
      const got = await dest.client.getCalendarObjectFull(candidateId, dest.accountId);
      if (!got) continue;
      if (compareMovedCalendarObject(expected, got.object, kind).length === 0) {
        matches.push({ id: candidateId, object: got.object });
      }
    }
    if (matches.length > 0) {
      return { id: matches[0].id, object: matches[0].object, duplicateCount: matches.length };
    }
    return null;
  };

  for (let attempt = 0; attempt <= delaysMs.length; attempt++) {
    if (attempt > 0) await sleep(delaysMs[attempt - 1]);
    try {
      const match = await tryOnce();
      if (match) return match;
    } catch {
      // Keep retrying through remaining pauses before declaring create_uncertain.
    }
  }
  return null;
}

/**
 * Moves a calendar event or task from `source` to `dest` with zero data loss
 * and zero silent duplication across concurrent edits, concurrent moves,
 * network drops, timeouts, and server refusals.
 */
export async function moveCalendarObjectAcrossAccounts(
  source: MoveCalendarObjectSource,
  dest: MoveCalendarObjectDestination,
  options: MoveCalendarObjectOptions,
): Promise<MoveCalendarObjectResult> {
  const kind = options.kind;
  const createDelays = options.createRecoveryDelaysMs ?? DEFAULT_CREATE_RECOVERY_DELAYS_MS;
  const destroyDelays = options.destroyRetryDelaysMs ?? DEFAULT_DESTROY_RETRY_DELAYS_MS;
  const maxStateMismatch = options.maxStateMismatchRetries ?? DEFAULT_MAX_STATE_MISMATCH_RETRIES;
  let sourceCalendarName = options.sourceCalendarName
    ?? (options.sourceCalendar && typeof (options.sourceCalendar as { name?: unknown }).name === 'string'
      ? (options.sourceCalendar as { name: string }).name
      : undefined);
  let destCalendarName = options.destCalendarName
    ?? (options.destCalendar && typeof (options.destCalendar as { name?: unknown }).name === 'string'
      ? (options.destCalendar as { name: string }).name
      : undefined);

  const makeMoveUncertain = (cause?: unknown) =>
    new CalendarMoveError('move_uncertain', { kind, sourceCalendarName, destCalendarName, cause });

  // Each side puts a copy back from memory at most once so concurrent moves
  // can never start a back-and-forth oscillation.
  let putBackAttempted = false;

  const putBackCopyInDestOnce = async (
    uid: string,
    outgoingPayload: Record<string, unknown>,
  ): Promise<{ id: string; object: Record<string, unknown> }> => {
    if (putBackAttempted) {
      throw makeMoveUncertain();
    }
    putBackAttempted = true;

    // If an equal copy is already back in destination (e.g. restored by a
    // concurrent move), adopt it without creating another copy.
    try {
      const existing = await findCreatedCopyByUid(dest, uid, outgoingPayload, kind, []);
      if (existing) {
        if (existing.duplicateCount > 1) throw makeMoveUncertain();
        return { id: existing.id, object: existing.object };
      }
    } catch (err) {
      if (err instanceof CalendarMoveError) throw err;
    }

    let restoredId: string;
    let restoredObject: Record<string, unknown> | null = null;
    try {
      const created = await dest.client.createCalendarObjectRaw(
        outgoingPayload,
        dest.accountId,
        kind === 'task' ? 'new-task' : 'new-event',
      );
      restoredId = created.id;
    } catch (error) {
      if (isDefiniteNonWrite(error)) {
        if (jmapErrorType(error) === 'alreadyExists') {
          const recovered = await findCreatedCopyByUid(dest, uid, outgoingPayload, kind, createDelays);
          if (recovered && recovered.duplicateCount === 1) {
            return { id: recovered.id, object: recovered.object };
          }
        }
        throw makeMoveUncertain(error);
      }
      const recovered = await findCreatedCopyByUid(dest, uid, outgoingPayload, kind, createDelays);
      if (!recovered || recovered.duplicateCount > 1) {
        throw makeMoveUncertain(error);
      }
      restoredId = recovered.id;
      restoredObject = recovered.object;
    }

    if (!restoredObject) {
      let got: { object: Record<string, unknown>; state: string } | null;
      try {
        got = await dest.client.getCalendarObjectFull(restoredId, dest.accountId);
      } catch (error) {
        throw makeMoveUncertain(error);
      }
      if (!got || compareMovedCalendarObject(outgoingPayload, got.object, kind).length > 0) {
        // Never roll back a put-back copy; leave it and report uncertain.
        throw makeMoveUncertain();
      }
      restoredObject = got.object;
    }

    return { id: restoredId, object: restoredObject };
  };

  /**
   * After the original is removed (or found gone), check that the copy is
   * still in the destination calendar by id and equal to what we sent. If it
   * disappeared meanwhile (e.g. rolled back by a concurrent move), put it back
   * once from memory before finishing.
   */
  const verifyCopyStillInDestOrPutBack = async (
    currentId: string,
    uid: string,
    outgoingPayload: Record<string, unknown>,
  ): Promise<{ id: string; object: Record<string, unknown> }> => {
    let got: { object: Record<string, unknown>; state: string } | null;
    try {
      got = await dest.client.getCalendarObjectFull(currentId, dest.accountId);
    } catch (error) {
      throw makeMoveUncertain(error);
    }
    if (got && compareMovedCalendarObject(outgoingPayload, got.object, kind).length === 0) {
      return { id: currentId, object: got.object };
    }
    return await putBackCopyInDestOnce(uid, outgoingPayload);
  };

  /**
   * Takes back a copy created by us, then immediately checks whether the
   * original is still in the source calendar. If the original disappeared
   * meanwhile, puts the copy back once in the destination calendar and reports
   * `removed_elsewhere`. If the check gets no answer, reports `move_uncertain`.
   */
  const rollbackAndVerifySource = async (
    currentId: string,
    uid: string,
    outgoingPayload: Record<string, unknown>,
    onSourceStillThere: () => 'restart' | CalendarMoveError,
  ): Promise<'restart'> => {
    const outcome = await rollbackDestination(dest, currentId, uid, destroyDelays);
    if (outcome === 'still_there') {
      let srcCheck: { object: Record<string, unknown>; state: string } | null;
      try {
        srcCheck = await source.client.getCalendarObjectFull(source.id, source.accountId);
      } catch (lookError) {
        throw makeMoveUncertain(lookError);
      }
      if (!srcCheck) {
        notifyOfflineCalendarChanged(source.client, source.accountId);
        notifyOfflineCalendarChanged(dest.client, dest.accountId);
        throw new CalendarMoveError('removed_elsewhere', { kind });
      }
      throw new CalendarMoveError('both_exist', { kind });
    }

    let srcAfter: { object: Record<string, unknown>; state: string } | null;
    try {
      srcAfter = await source.client.getCalendarObjectFull(source.id, source.accountId);
    } catch (lookError) {
      throw makeMoveUncertain(lookError);
    }

    if (!srcAfter) {
      await putBackCopyInDestOnce(uid, outgoingPayload);
      notifyOfflineCalendarChanged(source.client, source.accountId);
      notifyOfflineCalendarChanged(dest.client, dest.accountId);
      throw new CalendarMoveError('removed_elsewhere', { kind });
    }

    if (outcome === 'uncertain') {
      throw makeMoveUncertain();
    }

    const next = onSourceStillThere();
    if (next === 'restart') return 'restart';
    throw next;
  };

  // Never queue cross-account moves offline.
  assertMoveClientsOnline([source.client, dest.client], kind);
  if (isStandInId(source.id)) {
    throw new CalendarMoveError('offline', { kind });
  }

  attemptLoop: for (let restartAttempt = 0; restartAttempt <= 1; restartAttempt++) {
    // Step 1: Read the complete object fresh from the source server with its state.
    let step1: { object: Record<string, unknown>; state: string } | null;
    try {
      step1 = await source.client.getCalendarObjectFull(source.id, source.accountId);
    } catch (error) {
      if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { kind, cause: error });
      throw error;
    }
    if (!step1) {
      throw new CalendarMoveError('not_found', { kind });
    }
    const fresh = step1.object;
    const step1Fingerprint = sourceContentFingerprint(fresh);

    // Re-check eligibility against the fresh server copy.
    if (hasCustomTimeZone(fresh)) {
      throw new CalendarMoveError('custom_timezone', { kind });
    }
    if (kind === 'event') {
      if (fresh.recurrenceId != null) {
        throw new CalendarMoveError('occurrence', { kind });
      }
      if (isReceivedInvitation(fresh, options.userEmails ?? [])) {
        throw new CalendarMoveError('invitation', { kind });
      }
      if (hasEventGuests(fresh)) {
        throw new CalendarMoveError('guests', { kind });
      }
      if (options.patch?.participants && hasEventGuests({ ...fresh, participants: options.patch.participants })) {
        throw new CalendarMoveError('guests', { kind });
      }
    }

    let sourceCalendar = options.sourceCalendar;
    let destCalendar = options.destCalendar;
    if (fresh.useDefaultAlerts === true && (!sourceCalendar || !destCalendar) && options.resolveCalendarDefaults) {
      const freshCalIds = fresh.calendarIds && typeof fresh.calendarIds === 'object'
        ? Object.entries(fresh.calendarIds as Record<string, unknown>).find(([, v]) => v === true)?.[0] ?? null
        : null;
      const resolved = await options.resolveCalendarDefaults(freshCalIds).catch(() => null);
      if (resolved) {
        sourceCalendar = sourceCalendar ?? resolved.sourceCalendar ?? null;
        destCalendar = destCalendar ?? resolved.destCalendar ?? null;
        if (!sourceCalendarName && resolved.sourceCalendar && typeof (resolved.sourceCalendar as { name?: unknown }).name === 'string') {
          sourceCalendarName = (resolved.sourceCalendar as { name: string }).name;
        }
        if (!destCalendarName && resolved.destCalendar && typeof (resolved.destCalendar as { name?: unknown }).name === 'string') {
          destCalendarName = (resolved.destCalendar as { name: string }).name;
        }
      }
    }

    const basePayload = buildMovedPayload(fresh, dest.calendarId, {
      kind,
      patch: options.patch,
      sourceCalendar,
      destCalendar,
    });
    const uid = basePayload.uid as string;

    // Pre-check destination account by uid: never create a second copy if the uid already exists there.
    let existingInDest: string[];
    try {
      existingInDest = await dest.client.findCalendarObjectIdsByUid(uid, dest.accountId);
    } catch (error) {
      if (isOfflineOrUnreachable(error)) throw new CalendarMoveError('offline', { kind, cause: error });
      throw error;
    }
    if (existingInDest.length > 0) {
      throw new CalendarMoveError('already_exists', { kind });
    }

    // Step 2a: Transfer every attachment blob (including override `links/<id>`) BEFORE writing to destination.
    const blobs = collectPayloadBlobs(basePayload);
    const blobMap = await transferBlobs(blobs, source, dest, kind);
    const outgoingPayload = rewritePayloadBlobs(basePayload, blobMap);

    // Step 2b: Create in destination with sendSchedulingMessages: false.
    let createdId: string;
    let readBack: Record<string, unknown> | null = null;
    let recoveredByUid = false;
    let multipleCopiesSeen = false;

    try {
      const created = await dest.client.createCalendarObjectRaw(
        outgoingPayload,
        dest.accountId,
        kind === 'task' ? 'new-task' : 'new-event',
      );
      createdId = created.id;
    } catch (error) {
      if (isDefiniteNonWrite(error)) {
        if (jmapErrorType(error) === 'alreadyExists') {
          throw new CalendarMoveError('already_exists', { kind, cause: error });
        }
        if (isPrivacyRefusal(error, fresh)) {
          throw new CalendarMoveError('private_in_shared', { kind, cause: error });
        }
        if (error instanceof OfflineUnavailableError || (error instanceof Error && error.name === 'OfflineUnavailableError')) {
          throw new CalendarMoveError('offline', { kind, cause: error });
        }
        throw error;
      }
      // Unanswered create (timeout, broken line, 5xx, or non-JMAP response):
      // ask by uid and destination calendar with pauses, accepting only an
      // object equal to what we sent. A copy found by uid could belong to
      // another browser's concurrent move, so it is never rolled back.
      const recovered = await findCreatedCopyByUid(dest, uid, outgoingPayload, kind, createDelays);
      if (!recovered) {
        throw new CalendarMoveError('create_uncertain', { kind, cause: error });
      }
      createdId = recovered.id;
      readBack = recovered.object;
      recoveredByUid = true;
      if (recovered.duplicateCount > 1) multipleCopiesSeen = true;
    }

    // Only a copy whose id our own create answered is provably ours to roll back.
    const ownedByThisCreate = !recoveredByUid;

    // Step 3: Read back our newly created copy in full and compare before touching the original.
    // (When recovered by UID above, `readBack` was already read and verified equal.)
    if (!readBack) {
      let got: { object: Record<string, unknown>; state: string } | null;
      try {
        got = await dest.client.getCalendarObjectFull(createdId, dest.accountId);
      } catch (error) {
        await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
          isOfflineOrUnreachable(error)
            ? new CalendarMoveError('offline', { kind, cause: error })
            : new CalendarMoveError('verification_failed', { kind, missing: ['readback'], cause: error }),
        );
        continue attemptLoop;
      }
      if (!got) {
        await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
          new CalendarMoveError('verification_failed', { kind, missing: ['readback'] }),
        );
        continue attemptLoop;
      }
      readBack = got.object;
      const missing = compareMovedCalendarObject(outgoingPayload, readBack, kind);
      if (missing.length > 0) {
        await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
          new CalendarMoveError('verification_failed', { kind, missing }),
        );
        continue attemptLoop;
      }
    }

    // Step 4: Re-read original in full with its state right before
    // destroying, guard destroy with `ifInState`, restart once if changed
    // elsewhere (only when the destination copy is ours), and verify the
    // surviving side right after every removal.
    let latestState = step1.state;
    let destroySentWithoutClearAnswer = false;
    let stateMismatchCount = 0;
    let noAnswerAttempt = 0;

    const rereadAndCheckSource = async (): Promise<'same' | 'gone' | 'changed'> => {
      const latest = await source.client.getCalendarObjectFull(source.id, source.accountId);
      if (!latest) return 'gone';
      latestState = latest.state;
      return sourceContentFingerprint(latest.object) === step1Fingerprint ? 'same' : 'changed';
    };

    const finishMove = (wasRecovered: boolean): MoveCalendarObjectResult => {
      notifyOfflineCalendarChanged(source.client, source.accountId);
      notifyOfflineCalendarChanged(dest.client, dest.accountId);
      return { createdId, createdObject: readBack!, recoveredByUid: wasRecovered };
    };

    const finishAfterOwnDestroy = async (wasRecovered: boolean): Promise<MoveCalendarObjectResult> => {
      const confirmed = await verifyCopyStillInDestOrPutBack(createdId, uid, outgoingPayload);
      createdId = confirmed.id;
      readBack = confirmed.object;
      if (wasRecovered && !multipleCopiesSeen) {
        try {
          const dupCheck = await findCreatedCopyByUid(dest, uid, outgoingPayload, kind, []);
          if (dupCheck && dupCheck.duplicateCount > 1) multipleCopiesSeen = true;
        } catch {
          // Best-effort duplicate check on recovery path; confirmed copy is already verified.
        }
      }
      if (multipleCopiesSeen) {
        notifyOfflineCalendarChanged(source.client, source.accountId);
        notifyOfflineCalendarChanged(dest.client, dest.accountId);
        throw makeMoveUncertain();
      }
      return finishMove(wasRecovered);
    };

    const handleSourceRemovedElsewhere = async (): Promise<never> => {
      const confirmed = await verifyCopyStillInDestOrPutBack(createdId, uid, outgoingPayload);
      createdId = confirmed.id;
      readBack = confirmed.object;
      notifyOfflineCalendarChanged(source.client, source.accountId);
      notifyOfflineCalendarChanged(dest.client, dest.accountId);
      throw new CalendarMoveError('removed_elsewhere', { kind });
    };

    const throwDeleteUncertain = async (cause?: unknown): Promise<never> => {
      if (destroySentWithoutClearAnswer) {
        // An unanswered destroy went out to source and may have removed the
        // original: verify the copy is still in destination (putting it back
        // once from memory if gone) before reporting that it is there.
        const confirmed = await verifyCopyStillInDestOrPutBack(createdId, uid, outgoingPayload);
        createdId = confirmed.id;
        readBack = confirmed.object;
      }
      throw new CalendarMoveError('delete_uncertain', { kind, cause });
    };

    // Mandatory fresh re-read right before the first destroy attempt.
    let preDestroyCheck: 'same' | 'gone' | 'changed';
    try {
      preDestroyCheck = await rereadAndCheckSource();
    } catch (error) {
      if (!ownedByThisCreate) {
        throw new CalendarMoveError('delete_uncertain', { kind, cause: error });
      }
      await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
        isOfflineOrUnreachable(error)
          ? new CalendarMoveError('offline', { kind, cause: error })
          : new CalendarMoveError('delete_refused', { kind, cause: error }),
      );
      continue attemptLoop;
    }

    if (preDestroyCheck === 'gone') {
      // Original disappeared before we sent any destroy: keep the copy in the
      // new calendar (putting it back once if gone) and tell the user.
      await handleSourceRemovedElsewhere();
    }

    if (preDestroyCheck === 'changed') {
      if (!ownedByThisCreate) {
        throw new CalendarMoveError('delete_uncertain', { kind });
      }
      await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
        restartAttempt === 0 ? 'restart' : new CalendarMoveError('changed_elsewhere', { kind }),
      );
      continue attemptLoop;
    }

    // Execute destroy with `ifInState` and bounded retries on `stateMismatch` and lost answers.
    while (true) {
      let destroyConfirmed = false;
      try {
        await source.client.destroyCalendarObjectRaw(
          source.id,
          source.accountId,
          latestState ? { ifInState: latestState } : undefined,
        );
        destroyConfirmed = true;
      } catch (error) {
        const errType = jmapErrorType(error);

        // "not found" is our own success only after a prior unanswered destroy;
        // on our first removal it means somebody else removed or moved the original.
        if (errType === 'notFound') {
          if (destroySentWithoutClearAnswer) {
            return await finishAfterOwnDestroy(true);
          }
          await handleSourceRemovedElsewhere();
        }

        // `stateMismatch`: another write in the account advanced state; check whether THIS object changed or is already gone.
        if (errType === 'stateMismatch') {
          stateMismatchCount += 1;
          let status: 'same' | 'gone' | 'changed';
          try {
            status = await rereadAndCheckSource();
          } catch (readErr) {
            if (!ownedByThisCreate || destroySentWithoutClearAnswer) {
              await throwDeleteUncertain(readErr);
            }
            await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
              new CalendarMoveError('delete_refused', { kind, cause: readErr }),
            );
            continue attemptLoop;
          }

          if (status === 'gone') {
            if (destroySentWithoutClearAnswer) {
              return await finishAfterOwnDestroy(true);
            }
            await handleSourceRemovedElsewhere();
          }

          if (status === 'changed') {
            if (!ownedByThisCreate || destroySentWithoutClearAnswer) {
              await throwDeleteUncertain();
            }
            await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
              restartAttempt === 0 ? 'restart' : new CalendarMoveError('changed_elsewhere', { kind }),
            );
            continue attemptLoop;
          }

          // Same event: only another object in the account changed state; retry destroy with updated `ifInState`.
          if (stateMismatchCount <= maxStateMismatch) {
            await sleep(STATE_MISMATCH_PAUSE_MS);
            continue;
          }
          if (!ownedByThisCreate || destroySentWithoutClearAnswer) {
            await throwDeleteUncertain(error);
          }
          await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
            new CalendarMoveError('delete_refused', { kind, cause: error }),
          );
          continue attemptLoop;
        }

        // Clear refusal (JMAP method/set error, HTTP 4xx, RequestNotSentError, OfflineUnavailableError):
        // roll back only if the copy is ours and no earlier destroy went out without a clear answer.
        if (isDefiniteNonWrite(error)) {
          if (!ownedByThisCreate || destroySentWithoutClearAnswer) {
            await throwDeleteUncertain(error);
          }
          await rollbackAndVerifySource(createdId, uid, outgoingPayload, () =>
            new CalendarMoveError('delete_refused', { kind, cause: error }),
          );
          continue attemptLoop;
        }

        // Destroy went out without a clear answer (timeout, broken line, 5xx, or non-JMAP response).
        // Never roll back the copy; repeat the destroy after pauses instead.
        destroySentWithoutClearAnswer = true;
        recoveredByUid = true;
        if (noAnswerAttempt < destroyDelays.length) {
          await sleep(destroyDelays[noAnswerAttempt]);
          noAnswerAttempt += 1;
          continue;
        }
        await throwDeleteUncertain(error);
      }
      if (destroyConfirmed) {
        return await finishAfterOwnDestroy(recoveredByUid);
      }
    }
  }

  throw new CalendarMoveError('changed_elsewhere', { kind });
}
