import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { getEventEndDate, getEventStartDate, normalizeAllDayDuration } from '@/lib/calendar-utils';
import { sanitizeOutgoingCalendarEventData } from '@/lib/calendar-event-normalization';
import { jmapErrorType, jmapSetError } from '@/lib/jmap/core/errors';
import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { tellingReason } from '@/lib/jmap/not-told';
import { INVITATION_UPDATES_CAPABILITY } from '@/lib/jmap/core/protocol';
import { errorMessage } from '@/lib/error-message';
import { calendarState, setCalendarState } from '@/stores/calendar/store-handle';
import { resolveCalendar } from '@/stores/calendar/routing';
import { isForeignPublication } from '@/lib/calendar-participants';
import type { ImportEventsOptions } from '@/stores/calendar/types';

function importParticipants(src: Partial<CalendarEvent>) {
  let cleanParticipants: Record<string, CalendarParticipant> | null = null;
  if (src.participants) {
    cleanParticipants = {};
    for (const [key, p] of Object.entries(src.participants)) {
      const participant: Record<string, unknown> = {
        '@type': 'Participant',
        name: p.name,
        email: p.email,
        // calendarAddress carries the scheduling address in jscalendarbis
        // (Stalwart); sendTo is retired there, so it only serves as a
        // fallback source for events parsed from legacy RFC 8984 data.
        calendarAddress: p.calendarAddress || p.sendTo?.imip,
        description: p.description,
        kind: p.kind,
        roles: p.roles,
        participationStatus: p.participationStatus,
        participationComment: p.participationComment,
        expectReply: p.expectReply,
        scheduleAgent: p.scheduleAgent,
        scheduleForceSend: p.scheduleForceSend,
        scheduleId: p.scheduleId,
        delegatedTo: p.delegatedTo,
        delegatedFrom: p.delegatedFrom,
        memberOf: p.memberOf,
        locationId: p.locationId,
        language: p.language,
        links: p.links,
      };
      Object.keys(participant).forEach(k => {
        if (participant[k] === undefined || participant[k] === null) delete participant[k];
      });
      cleanParticipants[key] = participant as unknown as CalendarParticipant;
    }
  }
  return cleanParticipants;
}

/**
 * Overrides of a series imported as the user's own copy, without the
 * organizer and participants that copy no longer has: a patch into the
 * missing participants would be refused.
 */
function withoutScheduling(overrides: CalendarEvent['recurrenceOverrides'] | undefined) {
  if (!overrides) return overrides;
  const scheduling = (key: string) =>
    key === 'organizerCalendarAddress' || key === 'replyTo' || key.startsWith('replyTo/')
    || key === 'participants' || key.startsWith('participants/');
  return Object.fromEntries(Object.entries(overrides).map(([id, patch]) => [
    id,
    patch ? Object.fromEntries(Object.entries(patch).filter(([key]) => !scheduling(key))) : patch,
  ])) as CalendarEvent['recurrenceOverrides'];
}

/**
 * `keepVersion`: an invitation keeps the organizer's SEQUENCE and time stamp,
 * which tell a later version from this one, and an invitation to one day of a
 * series the day it stands for, by which the series finds it later. For a
 * server that is asked to compare them (INVITATION_UPDATES_CAPABILITY).
 */
function prepareImport(event: Partial<CalendarEvent>, realCalendarId: string, userEmails: string[] | undefined, keepVersion: boolean): Partial<CalendarEvent> {
  const src = sanitizeOutgoingCalendarEventData(event as Partial<CalendarEvent>);
  // A published event the user was not invited to (a ticket) becomes the
  // user's own copy: with the foreign organizer kept, the server stores it
  // as someone else's event the user may not invite anyone to.
  const ownCopy = isForeignPublication(src, userEmails ?? []);
  const data: Partial<CalendarEvent> = {
    calendarIds: { [realCalendarId]: true },
    uid: src.uid,
    title: src.title,
    description: src.description,
    descriptionContentType: src.descriptionContentType,
    start: src.start,
    // CalendarEvent/parse drops a DTEND equal to DTSTART; without an
    // explicit zero duration Stalwart stores the event ending at
    // 23:59:59 of its start day. (#837)
    duration: src.showWithoutTime ? normalizeAllDayDuration(src.duration) : (src.duration || 'PT0S'),
    timeZone: src.showWithoutTime ? null : src.timeZone,
    // A flight's arrival zone (DTEND in another zone than DTSTART).
    ...(src.endTimeZone && !src.showWithoutTime ? { endTimeZone: src.endTimeZone } : {}),
    showWithoutTime: src.showWithoutTime,
    status: src.status,
    freeBusyStatus: src.freeBusyStatus,
    privacy: src.privacy,
    color: src.color,
    keywords: src.keywords,
    categories: src.categories,
    locale: src.locale,
    // Stalwart derives the iCalendar ORGANIZER solely from
    // organizerCalendarAddress (replyTo is retired in jscalendarbis);
    // dropping it here would strip the ORGANIZER from imported invites
    // and break RSVP replies afterwards.
    organizerCalendarAddress: ownCopy ? undefined : src.organizerCalendarAddress || src.replyTo?.imip,
    locations: src.locations,
    virtualLocations: src.virtualLocations,
    links: src.links,
    recurrenceRules: src.recurrenceRules,
    recurrenceOverrides: ownCopy ? withoutScheduling(src.recurrenceOverrides) : src.recurrenceOverrides,
    excludedRecurrenceRules: src.excludedRecurrenceRules,
    alerts: src.alerts,
    participants: ownCopy ? undefined : importParticipants(src),
  };
  // Legacy Proxy names the organizer among the participants only.
  const hasOrganizer = !!data.organizerCalendarAddress || Object.values(data.participants ?? {}).some((p) => p.roles?.owner);
  if (keepVersion && hasOrganizer) {
    data.sequence = src.sequence;
    data.updated = src.updated;
    if (src.recurrenceId && !src.recurrenceRules?.length) {
      data.recurrenceId = src.recurrenceId;
      data.recurrenceIdTimeZone = src.recurrenceIdTimeZone;
    }
  }
  Object.keys(data).forEach(k => {
    const v = (data as Record<string, unknown>)[k];
    if (v === undefined || v === null) delete (data as Record<string, unknown>)[k];
  });
  return data;
}

/** What an event without a UID is recognised by when its file is imported again: the server gave it one of its own. */
function sameEventKey(event: Partial<CalendarEvent>): string | null {
  if (!event.start) return null;
  const at = [getEventStartDate(event as CalendarEvent), getEventEndDate(event as CalendarEvent)].map((date) => date.getTime());
  return at.some(Number.isNaN) ? null : JSON.stringify([...at, !!event.showWithoutTime, (event.title ?? '').trim()]);
}

async function linkExistingEvents(
  client: IJMAPClient, eventsToProcess: Partial<CalendarEvent>[], realCalendarId: string, targetAccountId?: string,
) {
  // Deduplicate UIDs: Stalwart enforces UID uniqueness across all calendars.
  // - Events already in the target calendar → skip (true duplicates)
  // - Events in other calendars → link to target calendar via calendarIds update
  // - Events without a UID → skip when the target calendar has one of the
  //   same time and title
  // - New events → create as normal
  let linked = 0;
  const refusals: unknown[] = [];
  try {
    const allServerEvents = await client.getCalendarEvents(undefined, targetAccountId);
    const uidToEvent = new Map<string, { id: string; calendarIds: Record<string, boolean> }>();
    for (const e of allServerEvents) {
      if (e.uid) {
        uidToEvent.set(e.uid, {
          id: (e as CalendarEvent).originalId || e.id,
          calendarIds: (e as CalendarEvent).originalCalendarIds || e.calendarIds || {},
        });
      }
    }

    const isInTarget = (e: CalendarEvent) => !!(e.originalCalendarIds || e.calendarIds)?.[realCalendarId];
    const inTarget = eventsToProcess.every((e) => e.uid) ? null : new Set(allServerEvents.filter(isInTarget).map(sameEventKey));
    const newEvents: Partial<CalendarEvent>[] = [];
    const eventsToLink: { eventId: string; calendarIds: Record<string, boolean> }[] = [];

    for (const e of eventsToProcess) {
      if (!e.uid && inTarget?.has(sameEventKey(e) ?? '')) continue;
      if (!e.uid || !uidToEvent.has(e.uid)) {
        // UID doesn't exist on server - create it
        newEvents.push(e);
      } else {
        const existing = uidToEvent.get(e.uid)!;
        if (existing.calendarIds[realCalendarId]) {
          // Already in target calendar - skip
          continue;
        }
        // Exists in another calendar - link to target calendar
        eventsToLink.push({
          eventId: existing.id,
          calendarIds: { ...existing.calendarIds, [realCalendarId]: true },
        });
      }
    }

    // Batch-link existing events to the target calendar
    for (const { eventId, calendarIds } of eventsToLink) {
      try {
        await client.updateCalendarEvent(eventId, { calendarIds } as Partial<CalendarEvent>, undefined, targetAccountId);
        linked++;
      } catch (err) {
        debug.warn('calendar', `Import: failed to link event ${eventId} to target calendar:`, err);
        refusals.push(err);
      }
    }

    if (linked > 0) {
      debug.log('calendar', `Import: linked ${linked} existing events to target calendar`);
    }
    const skipped = eventsToProcess.length - newEvents.length - eventsToLink.length;
    if (skipped > 0) {
      debug.log('calendar', `Import: skipped ${skipped} events already in target calendar`);
    }
    eventsToProcess = newEvents;
  } catch (error) {
    debug.warn('calendar', 'Could not fetch existing events for deduplication, proceeding without:', error);
  }
  return { linked, refusals, remaining: eventsToProcess };
}

/**
 * Imports events into a calendar without the plugin import hooks. The
 * store's importEvents wraps it with them; a subscription refresh calls it
 * directly, since syncing a feed is not the user importing a file.
 */
export async function importEventsUnhooked(
  client: IJMAPClient,
  events: Partial<CalendarEvent>[],
  calendarId: string,
  options?: ImportEventsOptions,
): Promise<number> {
  const { client: owner, realId, targetAccountId } = resolveCalendar(client, calendarState().calendars, calendarId);
  // Drop within-file UID duplicates first (first occurrence wins).
  // CalendarEvent/parse already merges master + RECURRENCE-ID overrides
  // into one object, so anything still sharing a UID here is a corrupt
  // feed - creating both either fails ("UID already exists") or stores
  // two events under one UID, depending on the Stalwart version.
  const seenUids = new Set<string>();
  const eventsToProcess = events.filter((e) => {
    if (!e.uid) return true;
    if (seenUids.has(e.uid)) return false;
    seenUids.add(e.uid);
    return true;
  });
  const { linked, refusals, remaining } = await linkExistingEvents(owner, eventsToProcess, realId, targetAccountId);
  const keepVersion = owner.hasCapability(INVITATION_UPDATES_CAPABILITY);
  const prepared = remaining.map((event) => prepareImport(event, realId, options?.userEmails, keepVersion));

  // Batch create in chunks of 50 to avoid oversized requests
  const BATCH_SIZE = 50;
  let imported = 0;
  let refused = refusals.length;
  let refusal: unknown = refusals[0] ?? null;
  let interrupted = refusals.some((error) => !jmapErrorType(error));
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    const batch = prepared.slice(i, i + BATCH_SIZE);
    try {
      const { created, failed, notCreated } = await owner.batchCreateCalendarEvents(batch, targetAccountId, options?.sendSchedulingMessages ?? false);
      imported += created.length;
      if (failed.length > 0) {
        const first = Object.values(notCreated)[0];
        const reason = first?.description || first?.type || 'Failed to import event';
        debug.warn('calendar', `Import batch ${i / BATCH_SIZE + 1}: ${failed.length} events failed (${reason})`);
        refused += failed.length;
        const telling = tellingReason(first?.reason, first?.description);
        refusal ??= telling ? new SchedulingDeniedError(reason, false, telling) : jmapSetError(reason, first);
      }
    } catch (error) {
      debug.error(`Import batch ${i / BATCH_SIZE + 1} failed:`, error);
      refused += batch.length;
      refusal ??= error;
      if (!jmapErrorType(error)) interrupted = true;
    }
  }
  if (options?.throwIfNoneImported && imported + linked === 0 && refusal) throw refusal;

  // Re-fetch all events properly so the store state is consistent
  // (with recurrence expansion, multi-account mapping, etc.)
  if (prepared.length > 0) await reloadImportedEvents(owner);

  // After the reload, which clears the error.
  if (refused > 0) {
    const reason = errorMessage(refusal);
    setCalendarState({ error: `${refused} event(s) could not be imported: ${reason}` });
    options?.onRefused?.(refused, reason, interrupted);
  }
  return imported + linked;
}

export async function reloadImportedEvents(client: IJMAPClient) {
  const { dateRange } = calendarState();
  if (dateRange) {
    await calendarState().fetchEvents(client, dateRange.start, dateRange.end);
  }
}
