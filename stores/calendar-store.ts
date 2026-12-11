import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { mergeOnWriteStorage } from '@/lib/merge-on-write-storage';
import type { CalendarEventUpdateOptions, IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent, CalendarParticipant, CalendarParticipantIdentity, CalendarRights, CreateCalendarOptions } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { getEventStartDate, normalizeAllDayDuration } from '@/lib/calendar-utils';
import { displayNow } from '@/lib/timezone';
import { parseDuration } from '@/lib/calendar-event-normalization';
import { sanitizeOutgoingCalendarEventData } from '@/lib/calendar-event-normalization';
import { feedChanged, feedFields } from '@/lib/calendar-feed-diff';
import { expandRecurringEvents } from '@/lib/recurrence-expansion';
import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { hasAnsweredAttendees, participantLimitOf } from '@/lib/calendar-participants';
import { withOwnAlertIds } from '@/lib/calendar-alerts';
import { jmapSetError } from '@/lib/jmap/jmap-error';
import {
  baseEventStoreId,
  buildFallbackExcludePatch,
  buildFallbackOverridePatch,
  buildOccurrencePatch,
  buildOccurrenceRsvpPatch,
  createsOverride,
  isBrowserExpandedOccurrence,
  isOverrideSeriesKeyRejection,
  overrideContextOf,
  withNewOverrideDetails,
  withoutOverrideSeriesKeys,
  isServerRecurrenceInstance,
  isSyntheticIdMutationUnsupported,
  type OverridePatchOptions,
} from '@/lib/recurrence-instances';
import type { EventUpdateOptions } from '@/lib/recurrence-scope-edit';
import { addDays, format, parseISO } from 'date-fns';
import { generateUUID } from '@/lib/utils';
import { apiFetch } from '@/lib/browser-navigation';
import { explainServerAuthError } from '@/lib/server-auth-status';
import { BIRTHDAY_CALENDAR_ID } from '@/lib/birthday-calendar';
import { sortCalendars, sortOrderUpdates } from '@/lib/calendar-sort';
import { getClientByLocalAccountId } from './client-registry';
import { mailServerKey } from '@/lib/offline/state';
import { calendarHooks } from '@/lib/plugin-hooks';
import { eventToView } from '@/lib/plugin-projection';
import {
  parseSyncedSubscriptions,
  parseSubscriptionTombstones,
  mergeSyncedSubscriptions,
  subscriptionOwnerFor,
} from '@/lib/calendar-subscription-sync';
import { isSettingsLoadSettled, noteCalendarViewChange, onSettingsLoadSettled, registerCalendarSubscriptionSyncBridge, registerCalendarViewSyncBridge, useSettingsStore } from './settings-store';
import { applyVisibilityChoices, choicesFromLocalSelection, visibilityKeyOf, withVisibilityChoice } from '@/lib/calendar-visibility';
import { generateAccountId } from '@/lib/account-utils';
import { noteRefreshed, oneTabChecks, refreshedInAnyTab } from '@/lib/ical-subscription-refresh';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { isCalendarEventArray, isFetchRange, isPartialCalendarEvent } from '@/lib/plugin-calendar-hooks';
import { sentByPatchValue } from '@/lib/calendar-delegate';
import { isTeamRange, readTeams, type TeamMember, type TeamRange } from '@/lib/team-availability';

/**
 * When the Pro shell aggregates calendars/events from every connected
 * account, the entity carries a `localAccountId` pointing back to the
 * owning JMAP client. Mutations need to use *that* client - the active
 * client (passed in by the page) could be on a different server entirely.
 * The active client is used when `localAccountId` is unset. When no client
 * is registered for it, this throws "Not connected": calendar and event ids
 * repeat across accounts, so through another login the same id is another
 * calendar or event.
 *
 * Lookup goes through `client-registry` (not a direct auth-store import)
 * to avoid a top-level cycle: auth-store already imports this module to
 * bootstrap feature stores after login.
 */
function resolveAccountClient<T extends IJMAPClient>(active: T, localAccountId?: string): T {
  if (!localAccountId) return active;
  const lookup = getClientByLocalAccountId(localAccountId) as T | undefined;
  if (!lookup) throw new Error('Not connected');
  return lookup;
}

/**
 * A new calendar without a sortOrder gets 0 and, once the user has reordered
 * the account's calendars (1, 2, 3...), would jump to the top. Give it the
 * next number instead, so it lands after the user's own calendars.
 */
function withNextSortOrder<T extends Partial<Calendar>>(client: IJMAPClient, calendars: Calendar[], calendar: T): T {
  if (calendar.sortOrder !== undefined) return calendar;
  const highest = Math.max(0, ...calendars
    .filter((c) => !c.isShared && (c.localAccountId ? getClientByLocalAccountId(c.localAccountId) : client) === client)
    .map((c) => c.sortOrder ?? 0));
  return highest > 0 ? { ...calendar, sortOrder: highest + 1 } : calendar;
}

/**
 * Strip the local-account namespace prefix from an id (if present). Used
 * before passing ids back to a JMAP client, since the prefix only exists
 * to keep multi-account ids unique inside the client-side store.
 */
function stripLocalAccountPrefix(id: string, localAccountId?: string): string {
  if (!localAccountId) return id;
  const prefix = `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}`;
  return id.startsWith(prefix) ? id.slice(prefix.length) : id;
}

/** The raw identity of a store id, independent of any `<localAccountId>::` prefix. */
function rawIdentityOf(id: string): string {
  const idx = id.indexOf(CROSS_ACCOUNT_ID_DELIMITER);
  return idx >= 0 ? id.slice(idx + CROSS_ACCOUNT_ID_DELIMITER.length) : id;
}

/**
 * Where a mutation addressed at store id `id` has to go.
 *
 * Occurrences handed out by server-side recurrence expansion carry a
 * synthetic id (lib/recurrence-instances.ts). Addressed with scope
 * 'occurrence' they are written through that id - the server turns the patch
 * into a recurrence override - unless they are the single instance of a
 * non-recurring event, where the base event is the same thing and works on
 * every server version. Occurrences the browser expanded itself resolve to
 * their base event and, with scope 'occurrence', are written as a recurrence
 * override on it. Scope 'series' (an RSVP, a calendar move) always targets
 * the base event. A base event that is not in the store itself but has an
 * expanded occurrence in view (`baseEventStoreId`) borrows that occurrence's
 * account routing.
 */
interface MutationTarget {
  storeEvent?: CalendarEvent;
  realId: string;
  targetAccountId?: string;
  localAccountId?: string;
  /** True when `realId` is the synthetic id of one occurrence of a series. */
  isOccurrence: boolean;
  /** True when `storeEvent` is one occurrence the browser expanded and `realId` its base event. */
  isBrowserOccurrence?: boolean;
}

export function resolveMutationTarget(
  events: CalendarEvent[],
  id: string,
  scope: 'occurrence' | 'series',
): MutationTarget {
  const storeEvent = events.find(e => e.id === id);
  if (storeEvent) {
    const rawId = storeEvent.originalId || stripLocalAccountPrefix(id, storeEvent.localAccountId);
    const context = {
      storeEvent,
      targetAccountId: storeEvent.accountId,
      localAccountId: storeEvent.localAccountId,
    };
    if (isServerRecurrenceInstance(storeEvent) && storeEvent.baseEventId) {
      if (scope === 'series' || !storeEvent.recurrenceId) {
        return { ...context, realId: storeEvent.baseEventId, isOccurrence: false };
      }
      return { ...context, realId: rawId, isOccurrence: true };
    }
    if (scope === 'occurrence' && isBrowserExpandedOccurrence(storeEvent)) {
      return { ...context, realId: rawId, isOccurrence: false, isBrowserOccurrence: true };
    }
    return { ...context, realId: rawId, isOccurrence: false };
  }
  const instance = events.find(e => baseEventStoreId(e) === id);
  if (instance?.baseEventId) {
    return {
      realId: instance.baseEventId,
      targetAccountId: instance.accountId,
      localAccountId: instance.localAccountId,
      isOccurrence: false,
    };
  }
  // Not in the store (any more): a login's namespaced id still says which
  // login it belongs to, and that login's server wants the raw id (pim-12).
  const sep = id.indexOf(CROSS_ACCOUNT_ID_DELIMITER);
  if (sep > 0) {
    const raw = id.slice(sep + CROSS_ACCOUNT_ID_DELIMITER.length);
    // `<accountId>:<id>`: an event of a calendar shared into that login.
    const shared = raw.indexOf(':');
    return {
      realId: shared > 0 ? raw.slice(shared + 1) : raw,
      ...(shared > 0 ? { targetAccountId: raw.slice(0, shared) } : {}),
      localAccountId: id.slice(0, sep),
      isOccurrence: false,
    };
  }
  return { realId: id, isOccurrence: false };
}

/**
 * A server-expanded instance reports `start` in the zone it was expanded in -
 * the request's zone whenever the event's own start is UTC or floating, as in
 * a Google Calendar export - not in its base event's zone. Stalwart reads a
 * written `start` in the base event's zone, so a start worked out from the
 * instance has to carry the instance's zone along, or the event shifts by the
 * offset between the two (#1119). All-day starts stay floating.
 */
function withInstanceTimeZone(
  storeEvent: CalendarEvent | undefined,
  updates: Partial<CalendarEvent>,
): Partial<CalendarEvent> {
  if (!storeEvent || !isServerRecurrenceInstance(storeEvent)) return updates;
  if (updates.start === undefined || updates.timeZone !== undefined) return updates;
  if (storeEvent.showWithoutTime || updates.showWithoutTime || !storeEvent.timeZone) return updates;
  return { ...updates, timeZone: storeEvent.timeZone };
}

/** True when the store shows server-expanded occurrences of base event `baseId` on the given account. */
function hasExpandedOccurrencesOf(events: CalendarEvent[], baseId: string, target: MutationTarget): boolean {
  return events.some(e =>
    isServerRecurrenceInstance(e)
    && e.baseEventId === baseId
    && e.accountId === target.targetAccountId
    && e.localAccountId === target.localAccountId,
  );
}

// Clients whose CalendarEvent/set rejected a synthetic id: skip the doomed
// attempt and go straight to the base-event override for them.
const syntheticIdRejected = new WeakSet<object>();

// Clients whose server refused series keys inside a recurrence override
// (Stalwart 1.0): their override writes leave them out from then on.
const overrideSeriesKeysRejected = new WeakSet<object>();

/**
 * Update a stored event. Recurrence overrides it writes carry the series keys
 * 0.16 has always been sent (privacy, the organizer; see
 * buildFallbackOverridePatch). Stalwart 1.0 refuses those inside an override
 * ("privacy cannot be set inside recurrenceOverrides."): the update then
 * goes out once more without them, and so does every later one for that
 * client.
 */
async function updateBaseEvent(
  client: IJMAPClient,
  id: string,
  updates: Partial<CalendarEvent>,
  sendSchedulingMessages: boolean | undefined,
  targetAccountId: string | undefined,
  options?: CalendarEventUpdateOptions,
): Promise<void> {
  const write = (patch: Partial<CalendarEvent>) => (options
    ? client.updateCalendarEvent(id, patch, sendSchedulingMessages, targetAccountId, options)
    : client.updateCalendarEvent(id, patch, sendSchedulingMessages, targetAccountId));
  const writesOverrides = Object.keys(updates).some((key) => key.split('/', 1)[0] === 'recurrenceOverrides');
  if (writesOverrides && overrideSeriesKeysRejected.has(client)) {
    await write(withoutOverrideSeriesKeys(updates));
    return;
  }
  try {
    await write(updates);
  } catch (error) {
    if (!writesOverrides || !isOverrideSeriesKeyRejection(error)) throw error;
    overrideSeriesKeysRejected.add(client);
    debug.log('calendar', 'Server refuses series keys inside recurrence overrides; writing them without');
    await write(withoutOverrideSeriesKeys(updates));
  }
}

/**
 * Patch one expanded occurrence through its synthetic id, with only what one
 * occurrence may carry (`buildOccurrencePatch`). A server that predates
 * synthetic-id writes rejects it; the change is then written as a recurrence
 * override on the base event instead (the way Bulwark did it before), and
 * that client is remembered as needing the fallback. `patchFor` builds the
 * change; the base-event override asks it for the series keys as well.
 */
async function updateOccurrence(
  client: IJMAPClient,
  instance: CalendarEvent,
  syntheticId: string,
  patchFor: (options: OverridePatchOptions) => Partial<CalendarEvent>,
  sendSchedulingMessages: boolean | undefined,
  targetAccountId: string | undefined,
): Promise<void> {
  if (!syntheticIdRejected.has(client)) {
    const patch = buildOccurrencePatch(patchFor({}));
    const options: CalendarEventUpdateOptions | undefined = patch.sequence != null ? { keepSequence: true } : undefined;
    try {
      await client.updateCalendarEvent(syntheticId, patch, sendSchedulingMessages, targetAccountId, options);
      return;
    } catch (error) {
      if (!isSyntheticIdMutationUnsupported(error)) throw error;
      syntheticIdRejected.add(client);
      debug.log('calendar', 'Server rejects synthetic ids; writing a recurrence override on the base event instead');
    }
  }
  const fallback = buildFallbackOverridePatch(instance, patchFor({ seriesKeys: true }));
  if (!fallback || !instance.baseEventId) {
    throw new Error('Cannot resolve the occurrence to override');
  }
  await updateBaseEvent(client, instance.baseEventId, fallback, sendSchedulingMessages, targetAccountId);
}

/**
 * Turn the calendar's default alerts off for a whole series, keeping the
 * alerts it shows as its own - before one occurrence's alerts change in a
 * way that turns them off (buildAlertsPatch). While a series uses them,
 * Stalwart 1.0 shows the calendar's defaults in place of any occurrence's
 * own alerts, and refuses useDefaultAlerts on a single occurrence ("This
 * property cannot be modified on a single occurrence."): the occurrence's
 * change was stored and never shown. 0.16 stores and shows it either way;
 * its series keeps the same alerts.
 */
async function stopSeriesDefaultAlerts(
  client: IJMAPClient,
  baseId: string,
  targetAccountId: string | undefined,
): Promise<void> {
  const base = await client.getCalendarEvent(baseId, targetAccountId);
  if (!base?.useDefaultAlerts) return;
  const shown = base.alerts ?? {};
  await client.updateCalendarEvent(baseId, {
    useDefaultAlerts: false,
    // Under ids of their own: 1.0 drops alerts saved under a default alert's id.
    alerts: Object.keys(shown).length > 0 ? withOwnAlertIds(Object.values(shown), Object.keys(shown)) : null,
  }, false, targetAccountId);
}

/** Destroy one expanded occurrence; falls back to excluding it on the base event like `updateOccurrence`. */
async function destroyOccurrence(
  client: IJMAPClient,
  instance: CalendarEvent,
  syntheticId: string,
  sendSchedulingMessages: boolean | undefined,
  targetAccountId: string | undefined,
): Promise<void> {
  if (!syntheticIdRejected.has(client)) {
    try {
      await client.deleteCalendarEvent(syntheticId, sendSchedulingMessages, targetAccountId);
      return;
    } catch (error) {
      if (!isSyntheticIdMutationUnsupported(error)) throw error;
      syntheticIdRejected.add(client);
      debug.log('calendar', 'Server rejects synthetic ids; excluding the occurrence on the base event instead');
    }
  }
  const fallback = buildFallbackExcludePatch(instance);
  if (!fallback || !instance.baseEventId) {
    throw new Error('Cannot resolve the occurrence to exclude');
  }
  await client.updateCalendarEvent(instance.baseEventId, fallback, sendSchedulingMessages, targetAccountId);
}

/** A participant after an answer, with its sentBy set, dropped or kept (see sentByPatchValue). */
function withAnswer(participant: CalendarParticipant, status: CalendarParticipant['participationStatus'], sentBy: string | null | undefined): CalendarParticipant {
  const next: CalendarParticipant = { ...participant, participationStatus: status };
  if (sentBy) next.sentBy = sentBy;
  else if (sentBy === null) delete next.sentBy;
  return next;
}

/**
 * Answer one occurrence of a series as `participantId`. The server stores it
 * as a recurrence override and sends the organizer an iTIP REPLY carrying
 * that occurrence's RECURRENCE-ID.
 */
async function rsvpOccurrence(
  client: IJMAPClient,
  target: MutationTarget,
  occurrence: CalendarEvent,
  participantId: string,
  status: CalendarParticipant['participationStatus'],
  sentBy?: string | null,
): Promise<void> {
  const patchFor = (options: OverridePatchOptions) => buildOccurrenceRsvpPatch(occurrence, participantId, status, options, sentBy);
  const patch = patchFor({ seriesKeys: true });
  if (!patch) throw new Error('Participant not found on this occurrence');
  if (target.isOccurrence) {
    await updateOccurrence(client, occurrence, target.realId, (options) => patchFor(options) ?? {}, true, target.targetAccountId);
    return;
  }
  await updateBrowserOccurrence(client, target, patch, true);
}

/**
 * Write a change to one occurrence the browser expanded as a recurrence
 * override on its base event (`target.realId`) - never as a change to the
 * base event itself, which would move or edit the whole series.
 */
async function updateBrowserOccurrence(
  client: IJMAPClient,
  target: MutationTarget,
  updates: Partial<CalendarEvent>,
  sendSchedulingMessages: boolean | undefined,
): Promise<void> {
  const occurrence = target.storeEvent!;
  const patch = buildFallbackOverridePatch(occurrence, withNewOverrideDetails(occurrence, updates, { seriesKeys: true }));
  if (!patch) throw new Error('Cannot resolve the occurrence to override');
  await updateBaseEvent(client, target.realId, patch, sendSchedulingMessages, target.targetAccountId);
}

/**
 * Whether a change to one occurrence goes out in two steps
 * (updateNewOverrideForEveryone): the user organizes the event and sends the
 * change to its attendees, the change gives the occurrence its own
 * override, and an attendee who has answered stays in it.
 */
function reachesOnlyUnanswered(
  occurrence: CalendarEvent,
  updates: Partial<CalendarEvent>,
  sendSchedulingMessages: boolean | undefined,
  options: EventUpdateOptions | undefined,
): boolean {
  if (!options?.asOrganizer || !sendSchedulingMessages || !createsOverride(occurrence)) return false;
  return hasAnsweredAttendees({
    ...occurrence,
    participants: updates.participants === undefined ? occurrence.participants : updates.participants,
  });
}

/**
 * `occurrence` as the server expands it now, found by its recurrence id
 * among the occurrences of its series around it. Stalwart 0.16.20 numbers
 * the occurrences of a series, and an override renumbers them; the ids are
 * stable from 0.16.21 on.
 */
async function occurrenceAgain(
  client: IJMAPClient,
  occurrence: CalendarEvent,
  targetAccountId: string | undefined,
): Promise<CalendarEvent> {
  const start = getEventStartDate(occurrence);
  const day = (offset: number) => format(addDays(start, offset), "yyyy-MM-dd'T'00:00:00");
  const around = await client.queryCalendarEvents(
    { uid: occurrence.uid, after: day(-2), before: day(3) }, undefined, undefined, targetAccountId,
  );
  const found = around.find((e) => e.recurrenceId === occurrence.recurrenceId && isServerRecurrenceInstance(e));
  if (!found) throw new Error('Cannot find the occurrence again after giving it its own override');
  return found;
}

/**
 * Change one occurrence that has no override yet so that the change reaches
 * every attendee who has not declined. Stalwart sends an occurrence that
 * gets its own override, like a new event, only to attendees who have not
 * answered (PARTSTAT absent or NEEDS-ACTION), and a change to an existing
 * override to everyone who has not declined (groupware scheduling,
 * send_invite_messages and send_update_messages; the same on 0.16). A first
 * change that kept the answers - a new title, another room - reached none of
 * the attendees who had answered. So the occurrence first gets its override
 * as it is, without scheduling messages, and the change then goes out as a
 * change of that override. Should the second write fail, the first leaves
 * an override identical to the occurrence.
 */
async function updateNewOverrideForEveryone(
  client: IJMAPClient,
  target: MutationTarget,
  updates: Partial<CalendarEvent>,
  sendSchedulingMessages: boolean | undefined,
): Promise<void> {
  const occurrence = target.storeEvent!;
  if (target.isOccurrence) {
    await updateOccurrence(
      client, occurrence, target.realId,
      (options) => withNewOverrideDetails(occurrence, {}, options),
      false, target.targetAccountId,
    );
    // Written through the synthetic id: change it there too.
    if (!syntheticIdRejected.has(client)) {
      const again = await occurrenceAgain(client, occurrence, target.targetAccountId);
      await updateOccurrence(
        client, again, again.id,
        (options) => withNewOverrideDetails(again, updates, options),
        sendSchedulingMessages, target.targetAccountId,
      );
      return;
    }
  } else {
    await updateBrowserOccurrence(client, target, {}, false);
  }
  // Written on the base event: change the override there, as it is now.
  const baseId = target.isOccurrence ? occurrence.baseEventId : target.realId;
  const base = baseId ? await client.getCalendarEvent(baseId, target.targetAccountId) : null;
  if (!baseId || !base) throw new Error('Cannot find the series of the occurrence');
  const context = overrideContextOf(occurrence, base);
  const patch = buildFallbackOverridePatch(context, withNewOverrideDetails(context, updates, { seriesKeys: true }));
  if (!patch) throw new Error('Cannot resolve the occurrence to override');
  await updateBaseEvent(client, baseId, patch, sendSchedulingMessages, target.targetAccountId);
}

/** Delete one occurrence the browser expanded by excluding it on its base event. */
async function destroyBrowserOccurrence(
  client: IJMAPClient,
  target: MutationTarget,
  sendSchedulingMessages: boolean | undefined,
): Promise<void> {
  const patch = buildFallbackExcludePatch(target.storeEvent!);
  if (!patch) throw new Error('Cannot resolve the occurrence to exclude');
  await client.updateCalendarEvent(target.realId, patch, sendSchedulingMessages, target.targetAccountId);
}

// Re-runs the most recent range fetch. Synthetic occurrence ids are
// positional and reshuffle whenever a series' overrides change, so after
// mutating an occurrence (or a base event with occurrences in view) the
// visible range is reloaded to pick up the new ids; the optimistic store
// update stays in place until then. Only the account written to is
// reloaded: a reload of every calendar shared with the user took seconds
// after each save (#1857). Concurrent callers for one account share a fetch.
let refetchVisibleRange: ((accountId: string | undefined) => Promise<void>) | null = null;
let refetchVisibleRangeInFlight: { accountId: string | undefined; promise: Promise<void> } | null = null;

// Range loads overlap when the view moves on while one is still out. Only the
// latest writes the store - its events, its range and whether it failed; an
// earlier one that finishes after it, well or not, is dropped.
let rangeLoadSeq = 0;

/** `accountId`: the JMAP account the change was written to (undefined: the own one). */
async function refetchAfterOccurrenceMutation(accountId: string | undefined): Promise<void> {
  if (!refetchVisibleRange) return;
  if (!refetchVisibleRangeInFlight || refetchVisibleRangeInFlight.accountId !== accountId) {
    const inFlight: { accountId: string | undefined; promise: Promise<void> } = {
      accountId,
      promise: refetchVisibleRange(accountId)
        .catch((error) => {
          debug.error('Failed to refresh events after an occurrence change:', error);
        })
        .finally(() => {
          if (refetchVisibleRangeInFlight === inFlight) refetchVisibleRangeInFlight = null;
        }),
    };
    refetchVisibleRangeInFlight = inFlight;
  }
  await refetchVisibleRangeInFlight.promise;
}

/**
 * Reconcile persisted selectedCalendarIds against a freshly fetched calendars
 * list. A selected id can be stale in id-*form* (not existence): the raw->
 * namespaced transition (aggregation switched on, an account switch, or a
 * just-created calendar added with its raw id) changes the id string while the
 * calendar is the same. Remap by raw identity so the selection survives instead
 * of silently resetting to "all". Keeps BIRTHDAY_CALENDAR_ID and ids starting
 * with one of `unloadedPrefixes` (calendars of an account that failed to load
 * are unknown, not deleted); drops ids that resolve to no calendar. A raw id
 * names a calendar of `rawOwner` (the login a single-account load was for)
 * when it has one: raw ids repeat across accounts.
 */
export function reconcileSelectedIds(
  selectedCalendarIds: string[],
  calendars: Calendar[],
  unloadedPrefixes: string[] = [],
  rawOwner?: string,
): string[] {
  const byStoreId = new Set(calendars.map((c) => c.id));
  const rawToStoreId = new Map<string, string>();
  for (const c of calendars) {
    const raw = c.originalId ?? stripLocalAccountPrefix(c.id, c.localAccountId);
    if (!rawToStoreId.has(raw)) rawToStoreId.set(raw, c.id);
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const id of selectedCalendarIds) {
    let mapped: string | undefined;
    if (id === BIRTHDAY_CALENDAR_ID || byStoreId.has(id)) mapped = id;
    // Before the raw remap: another account may hold the same raw id.
    else if (unloadedPrefixes.some((prefix) => id.startsWith(prefix))) mapped = id;
    else if (rawOwner && !id.includes(CROSS_ACCOUNT_ID_DELIMITER) && byStoreId.has(buildCrossAccountIdPrefix(rawOwner) + id)) {
      mapped = buildCrossAccountIdPrefix(rawOwner) + id;
    }
    else mapped = rawToStoreId.get(rawIdentityOf(id));
    if (mapped && !seen.has(mapped)) {
      out.push(mapped);
      seen.add(mapped);
    }
  }
  return out;
}

/**
 * The selection to keep after a calendars fetch: the reconciled one, or the
 * default when no real calendar is left in it. The virtual birthday calendar
 * always survives reconciliation, so it must not count - counting it pinned
 * the selection to "birthdays only" once the real calendars had dropped out.
 * A selection the user emptied by hiding every calendar (`chosen`) stays
 * empty; one that named calendars which are gone now falls back.
 */
function selectionAfterFetch(
  selectedCalendarIds: string[],
  calendars: Calendar[],
  defaultSelected: string[],
  unloadedPrefixes?: string[],
  rawOwner?: string,
  chosen = false,
): string[] {
  const reconciled = reconcileSelectedIds(selectedCalendarIds, calendars, unloadedPrefixes, rawOwner);
  if (reconciled.some((id) => id !== BIRTHDAY_CALENDAR_ID)) return reconciled;
  if (chosen && !selectedCalendarIds.some((id) => id !== BIRTHDAY_CALENDAR_ID)) return reconciled;
  return reconciled.includes(BIRTHDAY_CALENDAR_ID) ? [...defaultSelected, BIRTHDAY_CALENDAR_ID] : defaultSelected;
}

/**
 * Add the calendars that appeared since the last fetch, such as one just
 * shared with the user or made in another client (#1372). They start shown
 * when the default selection would hold them and the server doesn't say
 * isVisible: false; a calendar the user hid is known and stays hidden.
 * Nothing recorded yet (`known` null) counts every calendar as known.
 * Returns the selection and the calendars known from now on.
 */
function withNewCalendars(
  selection: string[],
  known: string[] | null,
  calendars: Calendar[],
  defaultSelected: string[],
  unloadedPrefixes?: string[],
  rawOwner?: string,
): { selectedCalendarIds: string[]; knownCalendarIds: string[] } {
  const ids = calendars.map((c) => c.id);
  if (!known) return { selectedCalendarIds: selection, knownCalendarIds: ids };
  const seen = new Set(reconcileSelectedIds(known, calendars, unloadedPrefixes, rawOwner));
  const eligible = new Set(defaultSelected);
  const added = calendars
    .filter((c) => !seen.has(c.id) && eligible.has(c.id) && c.isVisible !== false && !selection.includes(c.id))
    .map((c) => c.id);
  return {
    selectedCalendarIds: added.length > 0 ? [...selection, ...added] : selection,
    knownCalendarIds: [...new Set([...seen, ...ids])].filter((id) => id !== BIRTHDAY_CALENDAR_ID),
  };
}

/**
 * The login whose calendars carry no `<login>::` prefix: the one a
 * single-login load was for. Their shown/hidden choices are kept under it
 * (lib/calendar-visibility).
 */
let unprefixedLogin: string | null = null;

function loginOfClient(client: Partial<Pick<IJMAPClient, 'getUsername' | 'getServerUrl'>>): string | null {
  try {
    const username = client.getUsername?.();
    const serverUrl = client.getServerUrl?.();
    return username && serverUrl ? generateAccountId(username, serverUrl) : null;
  } catch {
    return null;
  }
}

/** `selection` with the shown/hidden choices synced with the settings (#1845). */
function withSyncedVisibility(selection: string[], calendars: Calendar[]): string[] {
  return applyVisibilityChoices(selection, calendars, useSettingsStore.getState().calendarVisibility, unprefixedLogin);
}

/**
 * Before the choices were synced, the calendars a browser hid were kept in
 * that browser only. Once a login's synced settings are loaded and have no
 * choices for it, the calendars this browser hides become its choices, so
 * they survive the next sign-out and reach the login's other browsers.
 */
function migrateLocalVisibility(): void {
  const { calendars, selectedCalendarIds, knownCalendarIds, calendarSelectionChosen } = useCalendarStore.getState();
  if (!calendarSelectionChosen || !knownCalendarIds || calendars.length === 0) return;
  const settled = calendars.filter((calendar) => {
    const at = visibilityKeyOf(calendar, unprefixedLogin);
    return !!at && isSettingsLoadSettled(at.login);
  });
  const settings = useSettingsStore.getState();
  const next = choicesFromLocalSelection(settings.calendarVisibility, selectedCalendarIds, knownCalendarIds, settled, unprefixedLogin);
  if (next !== settings.calendarVisibility) settings.updateSetting('calendarVisibility', next);
}

// In-flight refresh dedup. Concurrent callers (auto-interval +
// manual refresh, two account-switch reloads, etc.) share the same
// promise instead of double-fetching and racing the diff/import phase.
const refreshInFlight = new Map<string, Promise<void>>();
// Subscriptions whose first fetch is running inside addICalSubscription.
const subscriptionsBeingAdded = new Set<string>();

/**
 * A calendar one login sees as shared that another signed-in login owns
 * shows once, under its owner (pim-12): listed twice, each of its events
 * showed twice in the grid. One shared with several signed-in logins and
 * owned by none (a group's calendar, #1676) shows once, under the first of
 * them, and is changed through that login. `serverOf` names a calendar's
 * server: account ids repeat across servers.
 */
function withoutOwnedElsewhere(calendars: Calendar[], serverOf: (calendar: Calendar) => string = () => ''): Calendar[] {
  const key = (c: Calendar) => `${serverOf(c)}|${c.accountId}|${c.accountName ?? ''}|${c.originalId ?? c.id}`;
  const owned = new Set(calendars.filter((c) => !c.isShared && c.accountId).map(key));
  const sharedSeen = new Set<string>();
  return calendars.filter((c) => {
    if (!c.isShared) return true;
    if (!c.accountId) return true;
    const k = key(c);
    if (owned.has(k) || sharedSeen.has(k)) return false;
    sharedSeen.add(k);
    return true;
  });
}

// Ids of the calendars withoutOwnedElsewhere left out of the last load of
// several logins. Their events are the kept calendar's events as another
// login sees them, so they stay out of the store too: the grid hides them
// with the calendar, but reminders and search read every event.
let duplicateCalendarIds = new Set<string>();

function withoutDuplicateCalendarEvents(events: CalendarEvent[]): CalendarEvent[] {
  if (duplicateCalendarIds.size === 0) return events;
  return events.filter((event) => {
    const ids = Object.keys(event.calendarIds ?? {});
    return ids.length === 0 || ids.some((id) => !duplicateCalendarIds.has(id));
  });
}

// Each calendar list load gets a number: only the latest one's answer is
// kept, so a one-login load that answers after the merged one (pim-12)
// doesn't put plain ids back.
let calendarsLoadSeq = 0;

export type CalendarViewMode = 'month' | 'week' | 'day' | 'agenda' | 'team' | 'tasks';

const CALENDAR_VIEW_MODES: CalendarViewMode[] = ['month', 'week', 'day', 'agenda', 'team', 'tasks'];

export function isCalendarViewMode(value: unknown): value is CalendarViewMode {
  return typeof value === 'string' && CALENDAR_VIEW_MODES.includes(value as CalendarViewMode);
}

/**
 * Prefix used to namespace calendar/event IDs when the Pro shell aggregates
 * across accounts. EVERY aggregated account is namespaced (including the active
 * one) so an id stably identifies (account, entity) regardless of which account
 * is active - otherwise switching accounts flipped the id form. Single-account
 * (non-aggregated) code paths carry no localAccountId and keep raw ids.
 */
const CROSS_ACCOUNT_ID_DELIMITER = '::';

function buildCrossAccountIdPrefix(localAccountId: string): string {
  return `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}`;
}

// EVERY aggregated account is namespaced, including the active one. Leaving the
// active account's IDs raw made an entity's ID depend on *which* account is
// active, so switching accounts flipped the ID form and invalidated persisted
// references (selectedCalendarIds, colors, subscriptions) - the account-switch
// bug. The invariant is now: an entity is namespaced iff it carries a
// `localAccountId`; `originalId` always holds the raw JMAP ID. Mutation/consumer
// code already resolves the raw ID via `originalId || stripLocalAccountPrefix`,
// so it keeps working unchanged.
function prefixCalendarsWithLocalAccount(
  calendars: Calendar[],
  localAccountId: string,
): Calendar[] {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  // Preserve each calendar's original `isShared` flag - it distinguishes
  // the user's own calendars on the other account from calendars shared
  // *into* that account by yet another user. The sidebar uses this split
  // to render "My Calendars" vs "Shared" sub-sections per account.
  return calendars.map((cal) => ({
    ...cal,
    id: `${prefix}${cal.id}`,
    originalId: cal.originalId ?? cal.id,
    localAccountId,
  }));
}

function prefixEventsWithLocalAccount(
  events: CalendarEvent[],
  localAccountId: string,
): CalendarEvent[] {
  const prefix = buildCrossAccountIdPrefix(localAccountId);
  return events.map((event) => ({
    ...event,
    id: `${prefix}${event.id}`,
    originalId: event.originalId ?? event.id,
    localAccountId,
    calendarIds: event.calendarIds
      ? Object.fromEntries(
          Object.entries(event.calendarIds).map(([calId, v]) => [`${prefix}${calId}`, v]),
        )
      : event.calendarIds,
  }));
}

function mapCalendarIdsToStoreIds(
  calendarIds: Record<string, boolean> | undefined,
  calendars: Calendar[],
  targetAccountId?: string
): Record<string, boolean> | undefined {
  if (!calendarIds) {
    return undefined;
  }

  return Object.fromEntries(
    Object.entries(calendarIds).map(([calendarId, included]) => {
      const matchedCalendar = calendars.find((calendar) =>
        (calendar.originalId || calendar.id) === calendarId
        && (!targetAccountId || calendar.accountId === targetAccountId)
      );

      return [matchedCalendar?.id || calendarId, included];
    })
  );
}

function mapServerEventToStoreEvent(
  event: CalendarEvent,
  calendars: Calendar[],
  targetAccountId?: string
): CalendarEvent {
  const mappedCalendarIds = mapCalendarIdsToStoreIds(event.calendarIds, calendars, targetAccountId) || event.calendarIds;
  const matchedCalendar = Object.keys(event.calendarIds || {})
    .map((calendarId) => calendars.find((calendar) =>
      (calendar.originalId || calendar.id) === calendarId
      && (!targetAccountId || calendar.accountId === targetAccountId)
    ))
    .find((calendar): calendar is Calendar => Boolean(calendar));
  const resolvedAccountId = matchedCalendar?.accountId || targetAccountId;
  const isShared = matchedCalendar?.isShared || false;
  // Namespace the event id with the owning account when the store is aggregated
  // (the matched calendar carries a localAccountId). `calendarIds` are already
  // mapped to store ids above; `originalId` keeps the raw id for mutations.
  const localAccountId = matchedCalendar?.localAccountId;
  const baseId = isShared && resolvedAccountId ? `${resolvedAccountId}:${event.id}` : event.id;

  return {
    ...event,
    id: localAccountId ? `${localAccountId}${CROSS_ACCOUNT_ID_DELIMITER}${baseId}` : baseId,
    originalId: event.id,
    originalCalendarIds: event.calendarIds,
    calendarIds: mappedCalendarIds,
    accountId: resolvedAccountId,
    accountName: matchedCalendar?.accountName,
    localAccountId,
    isShared,
  };
}

function getStoreEventDebugSnapshot(event: Partial<CalendarEvent> | null | undefined): Record<string, unknown> | null {
  if (!event) {
    return null;
  }

  return {
    id: event.id,
    originalId: event.originalId,
    uid: event.uid,
    title: event.title,
    start: event.start,
    duration: event.duration,
    timeZone: event.timeZone,
    showWithoutTime: event.showWithoutTime,
    utcStart: event.utcStart,
    utcEnd: event.utcEnd,
    calendarIds: event.calendarIds,
    originalCalendarIds: event.originalCalendarIds,
    accountId: event.accountId,
    accountName: event.accountName,
    isShared: event.isShared,
    created: event.created,
    updated: event.updated,
  };
}

/** Identifies the login a subscription belongs to: server plus login name. */
export function subscriptionOwner(client: Pick<IJMAPClient, 'getServerUrl' | 'getUsername'>): string {
  return subscriptionOwnerFor(client.getServerUrl(), client.getUsername());
}

/** What a calendar was made to hold besides, or instead of, events. */
export type TaskCalendarKind = 'tasks' | 'both';

/** A calendar's key in taskCalendarKinds: ids repeat across logins. */
function taskKindKey(owner: string, rawCalendarId: string): string {
  return `${owner}\n${rawCalendarId}`;
}

/**
 * Marks the calendars made here to hold tasks (#1595). Stalwart's
 * Calendar/get doesn't name the components a calendar takes, so an empty
 * "Tasks" calendar would show on the grid as an events calendar, and neither
 * it nor an empty "Events and tasks" one would be offered for a task, and one
 * for both would leave the grid as soon as tasks were all it held. Only
 * a login's own calendars are marked. `ownerOf` names the login a calendar
 * was loaded through, or undefined when that can't be told.
 */
function withTaskKinds(
  calendars: Calendar[],
  kinds: Record<string, TaskCalendarKind>,
  ownerOf: (calendar: Calendar) => string | undefined,
): Calendar[] {
  if (Object.keys(kinds).length === 0) return calendars;
  return calendars.map((calendar) => {
    if (calendar.isShared || calendar.isCompany) return calendar;
    const owner = ownerOf(calendar);
    if (!owner) return calendar;
    const rawId = calendar.originalId || stripLocalAccountPrefix(calendar.id, calendar.localAccountId);
    const kind = kinds[taskKindKey(owner, rawId)];
    if (!kind) return calendar;
    // One for both stays on the grid while tasks are all it holds so far.
    return { ...calendar, isTasksOnly: kind === 'tasks', takesTasks: true };
  });
}

/**
 * The remembered kinds without the ones whose calendar is gone from a login
 * that was just listed: the server may hand a deleted calendar's id to a new
 * one, which must not inherit the mark.
 */
function prunedTaskKinds(
  kinds: Record<string, TaskCalendarKind>,
  listedOwners: string[],
  calendars: Calendar[],
  ownerOf: (calendar: Calendar) => string | undefined,
): Record<string, TaskCalendarKind> {
  if (Object.keys(kinds).length === 0) return kinds;
  const present = new Set<string>();
  for (const calendar of calendars) {
    const owner = ownerOf(calendar);
    if (!owner || calendar.isShared) continue;
    present.add(taskKindKey(owner, calendar.originalId || stripLocalAccountPrefix(calendar.id, calendar.localAccountId)));
  }
  const listed = listedOwners.map((owner) => `${owner}\n`);
  const kept = Object.entries(kinds).filter(([key]) => present.has(key) || !listed.some((prefix) => key.startsWith(prefix)));
  return kept.length === Object.keys(kinds).length ? kinds : Object.fromEntries(kept);
}

type CalendarStoreSet = (partial: Partial<CalendarStore> | ((state: CalendarStore) => Partial<CalendarStore>)) => void;

/**
 * Whether `client` may act on `sub`: refresh it (a destructive diff of the
 * calendar's events), rename or delete its calendar. A subscription owned
 * by this login may. One with another owner may not. One without an owner
 * (created before owners were recorded) is adopted only when its calendar
 * id and name both exist in this account - a bare id match would name an
 * unrelated calendar in another account or on another server.
 */
async function claimSubscription(client: IJMAPClient, sub: ICalSubscription, set: CalendarStoreSet): Promise<boolean> {
  const owner = subscriptionOwner(client);
  if (sub.owner) return sub.owner === owner;
  if (sub.accountId && sub.accountId !== client.getAccountId()) return false;
  let calendars: Calendar[];
  try {
    calendars = await client.getCalendars();
  } catch {
    return false;
  }
  const found = calendars.some((c) => (c.originalId ?? c.id) === sub.calendarId && c.name === sub.name);
  if (!found) return false;
  set((state) => ({
    icalSubscriptions: state.icalSubscriptions.map((s) => (s.id === sub.id ? { ...s, owner } : s)),
  }));
  return true;
}

export interface ICalSubscription {
  id: string;
  url: string;
  calendarId: string;
  // The JMAP account this subscription belongs to. Optional for back-
  // compat with subs persisted before multi-account scoping landed -
  // legacy entries with no accountId are shown only in whichever account
  // the user has active (treated as floating). New subs always set it.
  accountId?: string;
  /**
   * The login that owns the subscription (subscriptionOwner()). A JMAP
   * account id alone is not unique - two servers hand out the same small
   * ids - so a subscription is only refreshed or removed through the login
   * it was created with. Missing on subscriptions created before this was
   * recorded; those are adopted once their calendar is found in the account.
   */
  owner?: string;
  name: string;
  color: string;
  refreshInterval: number; // minutes
  lastRefreshed: string | null;
  updatedAt?: string;
}

/**
 * One connected JMAP account. When the Pro shell aggregates calendars from
 * every logged-in account, the page hands the calendar store a list of
 * these so we can fetch + tag each account's data with its local app-store
 * accountId (used to route mutations back to the right client).
 */
export interface CalendarAccountClient {
  localAccountId: string;
  client: IJMAPClient;
}

export interface FetchEventsOptions {
  /** Reload without flipping `isLoadingEvents` (background refresh after a mutation). */
  silent?: boolean;
  /**
   * Reload only these accounts' events and keep the others' (a push named
   * them as changed). The whole range is loaded again while the calendar
   * shows several logins or a plugin edits the loaded events.
   */
  accountIds?: readonly string[];
}

interface CalendarStore {
  calendars: Calendar[];
  events: CalendarEvent[];
  selectedDate: Date;
  viewMode: CalendarViewMode;
  selectedCalendarIds: string[];
  /** The user picked the visible calendars by hand: an empty pick hides them all. */
  calendarSelectionChosen: boolean;
  /** Calendars the last fetch returned: one not in it is new and starts shown (#1372). Null before the first record. */
  knownCalendarIds: string[] | null;
  selectedEventId: string | null;
  isLoading: boolean;
  isLoadingEvents: boolean;
  supportsCalendar: boolean;
  error: string | null;
  /**
   * The last range load failed. The events loaded before it stay, and the
   * calendar says they may be out of date. Only a successful range load
   * clears it, so other actions that reset `error` leave it alone.
   */
  eventsLoadError: boolean;
  /** The range last asked for, loaded or not: push and refresh reload it. */
  dateRange: { start: string; end: string } | null;
  // The user's ParticipantIdentity list (calendar addresses to organise
  // as); the default one is used as organizer of new invitations.
  participantIdentities: CalendarParticipantIdentity[];
  fetchParticipantIdentities: (client: IJMAPClient) => Promise<void>;
  setDefaultParticipantIdentity: (client: IJMAPClient, id: string) => Promise<void>;

  setSupported: (supported: boolean) => void;
  fetchCalendars: (client: IJMAPClient) => Promise<void>;
  fetchEvents: (client: IJMAPClient, start: string, end: string, options?: FetchEventsOptions) => Promise<void>;
  /**
   * The logins the calendar shows while it shows several (Pro shell, or two
   * signed-in logins: pim-12); null for the active login only. While set,
   * fetchCalendars and fetchEvents load all of them, so a push or a refresh
   * that names one client keeps the merged list.
   */
  accountClients: CalendarAccountClient[] | null;
  accountClientsActiveId: string | null;
  setAccountClients: (accounts: CalendarAccountClient[] | null, activeLocalAccountId?: string | null) => void;
  /** `activeLocalAccountId`: the login whose calendars un-namespaced selected ids name. */
  fetchAllAccountsCalendars: (accounts: CalendarAccountClient[], activeLocalAccountId?: string | null) => Promise<void>;
  fetchAllAccountsEvents: (accounts: CalendarAccountClient[], start: string, end: string, options?: FetchEventsOptions) => Promise<void>;
  createEvent: (client: IJMAPClient, event: Partial<CalendarEvent>, sendSchedulingMessages?: boolean) => Promise<CalendarEvent | null>;
  updateEvent: (
    client: IJMAPClient,
    id: string,
    updates: Partial<CalendarEvent>,
    sendSchedulingMessages?: boolean,
    options?: EventUpdateOptions,
  ) => Promise<boolean>;
  deleteEvent: (client: IJMAPClient, id: string, sendSchedulingMessages?: boolean) => Promise<boolean>;
  /**
   * `options.sentBy`: answering for the calendar's owner as their delegate
   * (`mailto:<user>`, lib/calendar-delegate.ts). Without it an old sentBy
   * on the participant is cleared, so the owner's own answer isn't sent
   * as the delegate's.
   */
  rsvpEvent: (client: IJMAPClient, eventId: string, participantId: string, status: string, replyTo?: Record<string, string> | null, scope?: 'occurrence' | 'series', options?: { sentBy?: string }) => Promise<boolean>;
  /**
   * Create `events` in the calendar, linking those whose UID the account
   * already has; resolves to how many were created or linked, or null when a
   * plugin stopped the import. With `throwIfNoneImported`, rejects with the
   * server's first refusal (its SetError type kept) when none was. With
   * `sendSchedulingMessages`, the server sends the iTIP messages the new
   * events call for (joining a forwarded invitation sends the REPLY).
   */
  importEvents: (
    client: IJMAPClient,
    events: Partial<CalendarEvent>[],
    calendarId: string,
    options?: { throwIfNoneImported?: boolean; sendSchedulingMessages?: boolean },
  ) => Promise<number | null>;
  updateCalendar: (client: IJMAPClient, calendarId: string, updates: Partial<Calendar>) => Promise<void>;
  /**
   * Subscribe to a calendar shared with the user, or unsubscribe (JMAP
   * isSubscribed, #1731). Shown at once, undone if the server says no.
   */
  setCalendarSubscribed: (client: IJMAPClient, calendarId: string, isSubscribed: boolean) => Promise<void>;
  /** Store `orderedIds` in that order by renumbering their sortOrder. */
  reorderCalendars: (client: IJMAPClient, orderedIds: string[]) => Promise<void>;
  setDefaultCalendar: (client: IJMAPClient, calendarId: string) => Promise<void>;
  shareCalendar: (client: IJMAPClient, calendarId: string, principalId: string, rights: CalendarRights | null) => Promise<void>;
  createCalendar: (client: IJMAPClient, calendar: Partial<Calendar>, options?: CreateCalendarOptions, targetAccountId?: string) => Promise<Calendar | null>;
  removeCalendar: (client: IJMAPClient, calendarId: string) => Promise<void>;
  clearCalendarEvents: (client: IJMAPClient, calendarId: string) => Promise<number>;
  setSelectedDate: (date: Date) => void;
  /** The view picked by the user, kept as their calendar view. */
  setViewMode: (mode: CalendarViewMode) => void;
  /**
   * Shows a view in this tab without keeping it as the user's view: a link
   * like /calendar/month/<date> (one a restored tab reloads with too) must not
   * replace the view picked since (#1727).
   */
  showViewMode: (mode: CalendarViewMode) => void;
  toggleCalendarVisibility: (calendarId: string) => void;
  /**
   * Task lists the tasks view leaves out. The tasks view filters by these,
   * not by the grid's calendar selection, so a task-only list (which the
   * grid never shows) has its tasks listed (pim-1).
   */
  hiddenTaskListIds: string[];
  toggleTaskListVisibility: (calendarId: string) => void;
  /**
   * The people on the Team view (#1878), per account (the auth store's
   * activeAccountId), kept on this device like the view.
   */
  teamMembers: Record<string, TeamMember[]>;
  /** Adds someone to the account's Team view; an address already on it is left alone. */
  addTeamMember: (account: string, member: TeamMember) => void;
  removeTeamMember: (account: string, email: string) => void;
  /** The Team view's period, for every account like the view. */
  teamRange: TeamRange;
  setTeamRange: (range: TeamRange) => void;
  /**
   * The calendar a new event last went into, per local account ('' with one
   * account): new events, quick create and imports preselect it (pim-p2-4).
   */
  lastEventCalendarIds: Record<string, string>;
  /**
   * Calendars made in this browser to hold tasks, by login and server id
   * (taskKindKey). The server doesn't report it, see withTaskKinds.
   */
  taskCalendarKinds: Record<string, TaskCalendarKind>;
  rememberEventCalendar: (calendar: { id: string; localAccountId?: string }) => void;
  setSelectedEventId: (id: string | null) => void;
  clearState: () => void;

  // iCal subscriptions
  icalSubscriptions: ICalSubscription[];
  deletedSubscriptionIds: Record<string, string>;
  addICalSubscription: (client: IJMAPClient, url: string, name: string, color: string, refreshInterval?: number) => Promise<ICalSubscription | null>;
  updateICalSubscription: (client: IJMAPClient, subscriptionId: string, updates: { url?: string; name?: string; color?: string; refreshInterval?: number }) => Promise<void>;
  removeICalSubscription: (client: IJMAPClient, subscriptionId: string) => Promise<void>;
  refreshICalSubscription: (client: IJMAPClient, subscriptionId: string) => Promise<void>;
  /** Drop every subscription of a signed-out login (its feed URLs are secrets). */
  forgetICalSubscriptions: (owner: string) => void;
  /** Drop all subscriptions, e.g. once nobody is signed in any more. */
  clearICalSubscriptions: () => void;
  refreshAllSubscriptions: (client: IJMAPClient) => Promise<void>;
  isSubscriptionCalendar: (calendarId: string) => boolean;

  applySyncedState: (
    subscriptions: unknown,
    deletedSubscriptionIds: unknown,
    opts: { merge: boolean; owner?: string }
  ) => void;
}

const initialState = {
  calendars: [],
  events: [],
  selectedDate: displayNow(),
  selectedCalendarIds: [] as string[],
  calendarSelectionChosen: false,
  knownCalendarIds: null as string[] | null,
  hiddenTaskListIds: [] as string[],
  lastEventCalendarIds: {} as Record<string, string>,
  taskCalendarKinds: {} as Record<string, TaskCalendarKind>,
  accountClients: null as CalendarAccountClient[] | null,
  accountClientsActiveId: null as string | null,
  selectedEventId: null as string | null,
  isLoading: false,
  isLoadingEvents: false,
  supportsCalendar: false,
  participantIdentities: [],
  error: null as string | null,
  eventsLoadError: false,
  dateRange: null as { start: string; end: string } | null,
  icalSubscriptions: [] as ICalSubscription[],
  deletedSubscriptionIds: {} as Record<string, string>,
};

function getSafeCalendarViewMode(value: unknown): CalendarViewMode {
  return isCalendarViewMode(value) ? value : 'month';
}

/**
 * The range to ask the server for, after onBeforeFetchEvents. A plugin that
 * returns something other than two dates gets the user's range, so a broken
 * plugin can't make the calendar load every event there is.
 */
async function pluginFetchRange(start: string, end: string): Promise<{ start: string; end: string }> {
  if (calendarHooks.onBeforeFetchEvents.size === 0) return { start, end };
  const range = await calendarHooks.onBeforeFetchEvents.transform({ start, end });
  if (isFetchRange(range)) return { start: range.start, end: range.end };
  debug.error('onBeforeFetchEvents returned an invalid range', range);
  return { start, end };
}

// Several tabs share calendar-storage, and each writes its whole copy on any
// change: a tab still on month put month back over the week picked in another
// tab at its next event load (#1727).
const calendarStorage = mergeOnWriteStorage<Partial<CalendarStore>>();

export const useCalendarStore = create<CalendarStore>()(
  persist(
    (set, get) => ({
      ...initialState,
      viewMode: 'month' as CalendarViewMode,
      teamMembers: {} as Record<string, TeamMember[]>,
      teamRange: 'week' as TeamRange,

      setSupported: (supported) => set({ supportsCalendar: supported }),

      setAccountClients: (accounts, activeLocalAccountId) => {
        set({ accountClients: accounts && accounts.length > 0 ? accounts : null, accountClientsActiveId: activeLocalAccountId ?? null });
      },

      fetchParticipantIdentities: async (client) => {
        if (!client.getParticipantIdentities) return;
        try {
          set({ participantIdentities: await client.getParticipantIdentities() });
        } catch (error) {
          // Servers without ParticipantIdentity (pre-draft) reject the method;
          // the organizer then falls back to the login addresses.
          debug.log('calendar', 'ParticipantIdentity/get unavailable:', error);
        }
      },

      setDefaultParticipantIdentity: async (client, id) => {
        if (!client.setDefaultParticipantIdentity) return;
        await client.setDefaultParticipantIdentity(id);
        set((state) => ({
          participantIdentities: state.participantIdentities.map((i) => ({ ...i, isDefault: i.id === id })),
        }));
      },

      // Every fetch below captures the store epoch before awaiting the server
      // and drops its result once the stores were cleared for another account
      // (lib/store-epoch.ts): a slow answer for account A must not become
      // account B's calendar list or month view.
      fetchCalendars: async (client) => {
        const merged = get().accountClients;
        if (merged) return get().fetchAllAccountsCalendars(merged, get().accountClientsActiveId);
        const epoch = currentStoreEpoch();
        const seq = ++calendarsLoadSeq;
        set({ isLoading: true, error: null });
        // Identities are independent of the calendar list; load them
        // alongside without blocking the grid.
        void get().fetchParticipantIdentities(client);
        try {
          // Throws when the primary account fails, so a failed fetch leaves the
          // list and the selection as they were.
          const { calendars: fetched, failedAccountIds } = await client.getAllCalendarsWithFailures();
          if (currentStoreEpoch() !== epoch || seq !== calendarsLoadSeq) return;
          // The login is only asked for when a calendar was made for tasks here.
          const knownKinds = get().taskCalendarKinds;
          const owner = Object.keys(knownKinds).length > 0 ? subscriptionOwner(client) : '';
          const taskCalendarKinds = owner ? prunedTaskKinds(knownKinds, [owner], fetched, () => owner) : knownKinds;
          const calendars = sortCalendars(withTaskKinds(fetched, taskCalendarKinds, () => owner));
          // Default the visible selection to event calendars only - tasks-only
          // calendars stay out of the event grid.
          const defaultSelected = calendars.filter(c => !c.isTasksOnly).map(c => c.id);
          // Shared calendars' ids are `<accountId>:<id>` (getAllCalendars).
          const unloadedPrefixes = failedAccountIds.map((accountId) => `${accountId}:`);
          unprefixedLogin = loginOfClient(client);
          const selection = withNewCalendars(
            selectionAfterFetch(
              get().selectedCalendarIds,
              calendars,
              defaultSelected,
              unloadedPrefixes,
              undefined,
              get().calendarSelectionChosen,
            ),
            get().knownCalendarIds,
            calendars,
            defaultSelected,
            unloadedPrefixes,
          );
          set({
            calendars,
            taskCalendarKinds,
            isLoading: false,
            ...selection,
            selectedCalendarIds: withSyncedVisibility(selection.selectedCalendarIds, calendars),
          });
          migrateLocalVisibility();
        } catch (error) {
          if (currentStoreEpoch() !== epoch) return;
          debug.error('Failed to fetch calendars:', error);
          set({ error: 'Failed to load calendars', isLoading: false });
        }
      },

      fetchEvents: async (client, start, end, options) => {
        const merged = get().accountClients;
        if (merged) return get().fetchAllAccountsEvents(merged, start, end, options);
        const epoch = currentStoreEpoch();
        refetchVisibleRange = async (accountId) => get().fetchEvents(client, start, end, {
          silent: true,
          accountIds: [accountId ?? client.getCalendarsAccountId()],
        });
        // Some accounts only, when the events on screen are this range's
        // (after a failed load they are the range's before) and no plugin
        // adds to them.
        const range = get().dateRange;
        const accountIds = options?.accountIds && calendarHooks.onFetchingEvents.size === 0
          && range?.start === start && range.end === end && !get().eventsLoadError
          ? options.accountIds
          : undefined;
        const seq = ++rangeLoadSeq;
        set(options?.silent ? { error: null } : { isLoadingEvents: true, error: null });

        try {
          const serverRange = await pluginFetchRange(start, end);
          const rangeFilter = { after: serverRange.start, before: serverRange.end };
          let rawEvents = accountIds
            ? await client.queryAllCalendarEvents(rangeFilter, undefined, undefined, { accountIds })
            : await client.queryAllCalendarEvents(rangeFilter)
          const editedEvents = await calendarHooks.onFetchingEvents.transform(rawEvents);
          if(calendarHooks.onFetchingEvents.size > 0){
            if(!isCalendarEventArray(editedEvents)){
              debug.error('returned events by a plugin are not a valid CalendarEvent array', rawEvents);
            }else{
              rawEvents = editedEvents;
            }
          }
          if (seq !== rangeLoadSeq || currentStoreEpoch() !== epoch) return;
          // Filter out malformed events missing required 'start' field, or
          // whose start string fails to parse (would otherwise crash format()
          // calls in the rendering path - #316).
          const validEvents = rawEvents.filter(e =>
            typeof e.start === 'string' && e.start && !isNaN(parseISO(e.start).getTime())
          );
          const droppedEvents = rawEvents.length - validEvents.length;
          // Expand recurring series that came back unexpanded - from a server
          // without synthetic-id support (lib/recurrence-instances.ts) or one
          // that ignores expandRecurrences. Occurrences the server already
          // expanded pass through untouched.
          const events = expandRecurringEvents(validEvents, start, end);
          debug.log('calendar', 'Calendar fetchEvents completed', {
            start,
            end,
            rawCount: rawEvents.length,
            validCount: validEvents.length,
            expandedCount: events.length,
            droppedEvents,
          });
          if (droppedEvents > 0) {
            debug.warn('calendar', 'Calendar fetchEvents dropped malformed events without a start field', { droppedEvents });
          }
          if (accountIds) {
            const reloaded = new Set(accountIds);
            const primaryId = client.getCalendarsAccountId();
            set((state) => ({
              events: [...state.events.filter((e) => !reloaded.has(e.accountId ?? primaryId)), ...events],
              isLoadingEvents: false,
              eventsLoadError: false,
            }));
            return;
          }
          set({ events, isLoadingEvents: false, eventsLoadError: false, dateRange: { start, end } });
        } catch (error) {
          if (currentStoreEpoch() !== epoch) return;
          debug.error('Failed to fetch events:', error);
          if (seq !== rangeLoadSeq) return;
          // Keep the events already on screen - an empty grid would read as
          // "no events" - and take the range as asked for, so a push or a
          // refresh reloads it rather than the one loaded before.
          set({ eventsLoadError: true, isLoadingEvents: false, dateRange: { start, end } });
        }
      },

      fetchAllAccountsCalendars: async (accounts, activeLocalAccountId) => {
        const epoch = currentStoreEpoch();
        const seq = ++calendarsLoadSeq;
        set({ isLoading: true, error: null });
        try {
          // Id prefixes of the calendars that could not be loaded this time.
          const unloadedPrefixes: string[] = [];
          // The logins whose own calendars were listed, for the task kinds.
          // Only asked for when a calendar was made for tasks here.
          const knownKinds = get().taskCalendarKinds;
          const hasKinds = Object.keys(knownKinds).length > 0;
          const listedOwners: string[] = [];
          const owners = new Map(hasKinds ? accounts.map(({ client, localAccountId }) => [localAccountId, subscriptionOwner(client)]) : []);
          const ownerOf = (calendar: Calendar) => (calendar.localAccountId ? owners.get(calendar.localAccountId) : undefined);
          const results = await Promise.all(
            accounts.map(async ({ client, localAccountId }) => {
              const prefix = buildCrossAccountIdPrefix(localAccountId);
              try {
                const { calendars: list, failedAccountIds } = await client.getAllCalendarsWithFailures();
                if (hasKinds) listedOwners.push(owners.get(localAccountId) ?? '');
                unloadedPrefixes.push(...failedAccountIds.map((accountId) => `${prefix}${accountId}:`));
                return prefixCalendarsWithLocalAccount(list, localAccountId);
              } catch (error) {
                debug.error(`Failed to fetch calendars for account ${localAccountId}:`, error);
                unloadedPrefixes.push(prefix);
                return [] as Calendar[];
              }
            }),
          );
          if (currentStoreEpoch() !== epoch || seq !== calendarsLoadSeq) return;
          const servers = new Map(accounts.map(({ client, localAccountId }) => [localAccountId, mailServerKey(client.getServerUrl?.() ?? '')]));
          const all = results.flat();
          const fetched = withoutOwnedElsewhere(all, (c) => servers.get(c.localAccountId ?? '') ?? '');
          const keptIds = new Set(fetched.map((c) => c.id));
          duplicateCalendarIds = new Set(all.filter((c) => !keptIds.has(c.id)).map((c) => c.id));
          const shownEvents = get().events;
          const events = withoutDuplicateCalendarEvents(shownEvents);
          const taskCalendarKinds = hasKinds ? prunedTaskKinds(knownKinds, listedOwners.filter(Boolean), fetched, ownerOf) : knownKinds;
          const calendars = sortCalendars(withTaskKinds(fetched, taskCalendarKinds, ownerOf));
          // As for one account: tasks-only calendars stay out of the grid.
          const defaultSelected = calendars.filter(c => !c.isTasksOnly).map(c => c.id);
          unprefixedLogin = activeLocalAccountId ?? null;
          const selection = withNewCalendars(
            selectionAfterFetch(
              get().selectedCalendarIds,
              calendars,
              defaultSelected,
              unloadedPrefixes,
              activeLocalAccountId ?? undefined,
              get().calendarSelectionChosen,
            ),
            get().knownCalendarIds,
            calendars,
            defaultSelected,
            unloadedPrefixes,
            activeLocalAccountId ?? undefined,
          );
          set({
            calendars,
            taskCalendarKinds,
            isLoading: false,
            ...(events.length !== shownEvents.length ? { events } : {}),
            ...selection,
            selectedCalendarIds: withSyncedVisibility(selection.selectedCalendarIds, calendars),
          });
          migrateLocalVisibility();
        } catch (error) {
          if (currentStoreEpoch() !== epoch) return;
          debug.error('Failed to fetch all-account calendars:', error);
          set({ error: 'Failed to load calendars', isLoading: false });
        }
      },

      fetchAllAccountsEvents: async (accounts, start, end, options) => {
        const epoch = currentStoreEpoch();
        refetchVisibleRange = () => get().fetchAllAccountsEvents(accounts, start, end, { silent: true });
        const seq = ++rangeLoadSeq;
        set(options?.silent ? { error: null } : { isLoadingEvents: true, error: null });
        try {
          const serverRange = await pluginFetchRange(start, end);
          let failed = false;
          const results = await Promise.all(
            accounts.map(async ({ client, localAccountId }) => {
              try {
                let raw = await client.queryAllCalendarEvents({ after: serverRange.start, before: serverRange.end })
                const edited = await calendarHooks.onFetchingEvents.transform(raw);
                if(calendarHooks.onFetchingEvents.size > 0){
                  if(!isCalendarEventArray(edited)){
                    debug.error('returned events by a plugin are not a valid CalendarEvent array', raw);
                  }else{
                    raw = edited;
                  }
                }
                const valid = raw.filter(e =>
                  typeof e.start === 'string' && e.start && !isNaN(parseISO(e.start).getTime())
                );
                const expanded = expandRecurringEvents(valid, start, end);
                return prefixEventsWithLocalAccount(expanded, localAccountId);
              } catch (error) {
                debug.error(`Failed to fetch events for account ${localAccountId}:`, error);
                failed = true;
                // Keep what this account showed instead of blanking it.
                return get().events.filter(e => e.localAccountId === localAccountId);
              }
            }),
          );
          if (seq !== rangeLoadSeq || currentStoreEpoch() !== epoch) return;
          set({
            events: withoutDuplicateCalendarEvents(results.flat()),
            isLoadingEvents: false,
            eventsLoadError: failed,
            dateRange: { start, end },
          });
        } catch (error) {
          if (currentStoreEpoch() !== epoch) return;
          debug.error('Failed to fetch all-account events:', error);
          if (seq !== rangeLoadSeq) return;
          set({ eventsLoadError: true, isLoadingEvents: false, dateRange: { start, end } });
        }
      },

      createEvent: async (client, event, sendSchedulingMessages) => {
        if (!(await calendarHooks.onBeforeEventCreate.intercept(eventToView({ id: '', ...event } as CalendarEvent)))) {
          return null;
        }
        set({ error: null });
        try {
          // Resolve shared calendar context from calendarIds. Also pin the
          // local account from the calendar so we route through that
          // server's client when in multi-account Pro mode.
          let targetAccountId = event.accountId;
          let localAccountId = event.localAccountId;
          const cleanEvent = sanitizeOutgoingCalendarEventData({ ...event });
          if (event.calendarIds) {
            const remapped: Record<string, boolean> = {};
            for (const calId of Object.keys(event.calendarIds)) {
              const cal = get().calendars.find(c => c.id === calId);
              if (cal?.localAccountId) localAccountId = cal.localAccountId;
              if (cal?.isShared && cal.originalId) {
                targetAccountId = cal.accountId;
                remapped[cal.originalId] = true;
              } else if (cal?.originalId) {
                remapped[cal.originalId] = true;
              } else {
                remapped[calId] = true;
              }
            }
            cleanEvent.calendarIds = remapped;
          }
          client = resolveAccountClient(client, localAccountId);
          if (event.originalCalendarIds) {
            cleanEvent.calendarIds = event.originalCalendarIds;
          }
          debug.log('calendar', 'Calendar createEvent request', {
            event: getStoreEventDebugSnapshot(cleanEvent),
            sendSchedulingMessages,
            targetAccountId,
            requestedCalendarIds: event.calendarIds,
            serverCalendarIds: cleanEvent.calendarIds,
            currentDateRange: get().dateRange,
            selectedCalendarIds: get().selectedCalendarIds,
          });
          // we separate the local event (for the store) from the server event (for the JMAP call) 
          // this can be used by plugin to e2e encrypt for server and keep the local event unencrypted.
          // so plugins can transform either or both.
          // we add the id to the local event to get a complete event.

          let { localEvent, serverEvent } = (await calendarHooks.onCreatingEvent.transform({localEvent: cleanEvent, serverEvent: cleanEvent}))
            ?? { localEvent: cleanEvent, serverEvent: cleanEvent };
          if (calendarHooks.onCreatingEvent.size > 0){
            if(!isPartialCalendarEvent(localEvent) || !isPartialCalendarEvent(serverEvent)){
              debug.error('returned events by a plugin are not a valid event', {localEvent, serverEvent});
              localEvent = cleanEvent;
              serverEvent = cleanEvent;
            }
          }

          let created = await client.createCalendarEvent(serverEvent, sendSchedulingMessages, targetAccountId);
          if (calendarHooks.onCreatingEvent.size > 0){
            created = { ...created, ...localEvent };
          }
          // Raw calendar ids repeat across logins: map onto the login's own (pim-12).
          const loginCalendars = localAccountId ? get().calendars.filter((c) => c.localAccountId === localAccountId) : get().calendars;
          const mappedCreated = mapServerEventToStoreEvent(created, loginCalendars, targetAccountId);
          
          const selectedCalendarIds = get().selectedCalendarIds;
          const createdCalendarIds = Object.keys(mappedCreated.calendarIds || {});
          const isVisible = createdCalendarIds.some((calendarId) => selectedCalendarIds.includes(calendarId));
          const currentDateRange = get().dateRange;
          const inCurrentDateRange = currentDateRange
            ? mappedCreated.start >= currentDateRange.start && mappedCreated.start <= currentDateRange.end
            : null;

          debug.log('calendar', 'Calendar createEvent response', {
            created: getStoreEventDebugSnapshot(created),
            mappedCreated: getStoreEventDebugSnapshot(mappedCreated),
            isVisible,
            currentDateRange,
            inCurrentDateRange,
          });

          if (!isVisible) {
            debug.warn('calendar', 'Created event is hidden by current calendar filters', {
              selectedCalendarIds,
              createdCalendarIds,
            });
          }

          if (inCurrentDateRange === false) {
            debug.warn('calendar', 'Created event is outside the currently loaded date range', {
              currentDateRange,
              createdStart: mappedCreated.start,
            });
          }

          if (mappedCreated.showWithoutTime && mappedCreated.timeZone !== null) {
            debug.warn('calendar', 'Created all-day event came back with a non-null timeZone', {
              timeZone: mappedCreated.timeZone,
              event: getStoreEventDebugSnapshot(mappedCreated),
            });
          }

          set((state) => ({ events: [...state.events, mappedCreated] }));
          // A series shows as its occurrences, which only the range load
          // expands (on the server, or in the browser): until then the grid
          // had the series itself, once, at its first occurrence.
          if ((mappedCreated.recurrenceRules?.length ?? 0) > 0) {
            await refetchAfterOccurrenceMutation(mappedCreated.accountId ?? targetAccountId);
          }
          void calendarHooks.onAfterEventCreate.emit(eventToView(mappedCreated));
          // Invitation emails are sent by the server: `sendSchedulingMessages`
          // on CalendarEvent/set makes Stalwart queue the iTIP REQUEST itself.
          // Sending a client-side iMIP copy here produced duplicate emails.
          return mappedCreated;
        } catch (error) {
          debug.error('Failed to create event:', error);
          // The caller can offer to save it without the invitations, or say
          // which limit the server holds it to - and says so itself.
          if (error instanceof SchedulingDeniedError || participantLimitOf(error) !== null) throw error;
          set({ error: 'Failed to create event' });
          return null;
        }
      },

      updateEvent: async (client, id, updates, sendSchedulingMessages, options): Promise<boolean> => {
        if (!(await calendarHooks.onBeforeEventUpdate.intercept({ eventId: id, patch: updates }))) return false;
        set({ error: null });
        try {
          // Resolve shared event IDs and client-side expanded occurrence IDs
          const target = resolveMutationTarget(get().events, id, 'occurrence');
          const { storeEvent, realId, targetAccountId } = target;
          client = resolveAccountClient(client, target.localAccountId);
          debug.log('calendar', 'Calendar updateEvent', {
            storeId: id,
            realId,
            isOccurrence: target.isOccurrence,
            uid: storeEvent?.uid,
            recurrenceId: storeEvent?.recurrenceId,
            targetAccountId,
            updateKeys: Object.keys(updates),
          });
          // A change built on the base event as the server holds it now (a
          // raise of its SEQUENCE), read where the write goes.
          if (options?.fromCurrent && !target.isOccurrence && !target.isBrowserOccurrence) {
            const current = await client.getCalendarEvent(realId, targetAccountId);
            if (current) updates = options.fromCurrent(current);
          }
          // Remap namespaced calendarIds back to original IDs
          const cleanUpdates = sanitizeOutgoingCalendarEventData(withInstanceTimeZone(storeEvent, { ...updates }));
          // The store id each raw id came from. Raw ids repeat across accounts
          // (every Stalwart account's default calendar is "b"), so the store
          // keeps its own ids, not the raw ones (#1970).
          const storeCalendarIds = new Map<string, string>();
          if (cleanUpdates.calendarIds) {
            const remapped: Record<string, boolean> = {};
            for (const [calId, v] of Object.entries(cleanUpdates.calendarIds)) {
              const cal = get().calendars.find(c => c.id === calId);
              const rawId = cal?.originalId || calId;
              remapped[rawId] = v;
              storeCalendarIds.set(rawId, calId);
            }
            cleanUpdates.calendarIds = remapped;
          }
          // An occurrence's alerts that turn the calendar's defaults off.
          const stopsDefaultAlerts = cleanUpdates.useDefaultAlerts === false && 'alerts' in cleanUpdates;
          const inTwoSteps = !!storeEvent && (target.isOccurrence || !!target.isBrowserOccurrence)
            && reachesOnlyUnanswered(storeEvent, cleanUpdates, sendSchedulingMessages, options);

          let {localUpdates, serverUpdates} = (await calendarHooks.onUpdatingEvent.transform({localUpdates : cleanUpdates, serverUpdates: cleanUpdates, eventId: id}))
            ?? { localUpdates: cleanUpdates, serverUpdates: cleanUpdates };
          if(calendarHooks.onUpdatingEvent.size > 0){
            if(!isPartialCalendarEvent(localUpdates) || !isPartialCalendarEvent(serverUpdates)){
              debug.error('returned updates by a plugin are not a valid CalendarEvent partial', {localUpdates, serverUpdates});
              localUpdates = cleanUpdates;
              serverUpdates = cleanUpdates;
            }
          }
          
          if (target.isOccurrence && storeEvent) {
            if (stopsDefaultAlerts && storeEvent.baseEventId) {
              await stopSeriesDefaultAlerts(client, storeEvent.baseEventId, targetAccountId);
            }
            if (inTwoSteps) {
              await updateNewOverrideForEveryone(client, target, serverUpdates, sendSchedulingMessages);
            } else {
              await updateOccurrence(
                client, storeEvent, realId,
                (overrideOptions) => withNewOverrideDetails(storeEvent, serverUpdates, overrideOptions),
                sendSchedulingMessages, targetAccountId,
              );
            }
          } else if (target.isBrowserOccurrence) {
            if (stopsDefaultAlerts) await stopSeriesDefaultAlerts(client, realId, targetAccountId);
            if (inTwoSteps) {
              await updateNewOverrideForEveryone(client, target, serverUpdates, sendSchedulingMessages);
            } else {
              await updateBrowserOccurrence(client, target, serverUpdates, sendSchedulingMessages);
            }
          } else {
            await updateBaseEvent(
              client, realId, serverUpdates, sendSchedulingMessages, targetAccountId,
              options?.keepSequence ? { keepSequence: true } : undefined,
            );
          }
          if (localUpdates.calendarIds) {
            localUpdates = {
              ...localUpdates,
              calendarIds: Object.fromEntries(Object.entries(localUpdates.calendarIds)
                .map(([rawId, v]) => [storeCalendarIds.get(rawId) ?? rawId, v])),
            };
          }
          // The event as it is after the change, before a refetch reshuffles
          // occurrence ids: for a single-occurrence edit this is that occurrence.
          let updatedEvent: CalendarEvent | undefined;
          set((state) => ({
            events: state.events.map(e => {
              if (e.id !== id) return e;
              const merged = { ...e, ...localUpdates };
              // When start changes, shift utcStart/utcEnd by the same delta so the
              // event renders at the new position immediately (optimistic update).
              if (localUpdates.start && e.start && e.utcStart) {
                const oldStart = new Date(e.start).getTime();
                const newStart = new Date(localUpdates.start).getTime();
                const delta = newStart - oldStart;
                if (delta !== 0) {
                  merged.utcStart = new Date(new Date(e.utcStart).getTime() + delta).toISOString();
                  if (e.utcEnd) {
                    merged.utcEnd = new Date(new Date(e.utcEnd).getTime() + delta).toISOString();
                  }
                }
              }
              // When duration changes (e.g. resize), recompute utcEnd so the event
              // renders with the new length immediately without waiting for refresh.
              if (localUpdates.duration !== undefined && merged.utcStart) {
                const durationMinutes = parseDuration(localUpdates.duration);
                merged.utcEnd = new Date(
                  new Date(merged.utcStart).getTime() + durationMinutes * 60000,
                ).toISOString();
              }
              updatedEvent = merged;
              return merged;
            }),
          }));
          if (calendarHooks.onAfterEventUpdate.size > 0) {
            const after = updatedEvent ?? ({ ...(storeEvent ?? {}), ...updates, id } as CalendarEvent);
            void calendarHooks.onAfterEventUpdate.emit(eventToView(after));
          }
          // A change to a series - or one that makes an event a series or a
          // single event again - changes which occurrences the grid shows.
          const changesSeries = 'recurrenceRules' in cleanUpdates || (storeEvent?.recurrenceRules?.length ?? 0) > 0;
          if (target.isOccurrence || target.isBrowserOccurrence || changesSeries || hasExpandedOccurrencesOf(get().events, realId, target)) {
            await refetchAfterOccurrenceMutation(targetAccountId);
          }
          // Update emails (iTIP REQUEST/REPLY) are sent by the server via the
          // `sendSchedulingMessages` argument already passed above - a manual
          // iMIP send here produced duplicate emails.
        } catch (error) {
          // Every caller says what went wrong, in the user's language (see
          // useCalendarErrorMessage); a store error would toast it twice.
          debug.error('Failed to update event:', error);
          throw error;
        }
        return true;
      },

      rsvpEvent: async (client, eventId, participantId, status, replyTo, scope = 'series', options): Promise<boolean> => {
        set({ error: null });
        // JMAP participant IDs are opaque strings - they can contain @, ., :,
        // / etc. The id is RFC 6901-escaped below before being embedded in the
        // patch pointer, so any character is safe; only reject empty values.
        if (!participantId) {
          set({ error: 'Invalid participant ID' });
          throw new Error('Invalid participant ID');
        }
        if (!(await calendarHooks.onBeforeEventRsvp.intercept({ eventId, status }))) return false;
        try {
          // Resolve shared event IDs and client-side expanded occurrence IDs.
          // Scope 'series' answers for the whole series, so an expanded
          // occurrence is resolved to its base event here; scope 'occurrence'
          // answers for that one occurrence only.
          const target = resolveMutationTarget(get().events, eventId, scope);
          const { storeEvent, realId, targetAccountId, localAccountId } = target;
          client = resolveAccountClient(client, localAccountId);
          const occurrence = target.isOccurrence || target.isBrowserOccurrence ? storeEvent ?? null : null;
          const sentBy = sentByPatchValue(storeEvent?.participants?.[participantId], options?.sentBy);
          if (occurrence) {
            await rsvpOccurrence(
              client, target, occurrence, participantId,
              status as CalendarParticipant['participationStatus'], sentBy,
            );
          } else {
            // Escape per RFC 6901 (JSON Pointer): ~ → ~0, / → ~1
            const escapedId = participantId.replace(/~/g, '~0').replace(/\//g, '~1');
            const patchKey = `participants/${escapedId}/participationStatus`;
            const patch: Record<string, unknown> = { [patchKey]: status };
            if (sentBy !== undefined) patch[`participants/${escapedId}/sentBy`] = sentBy;
            // Stalwart routes the iTIP REPLY to the stored ORGANIZER
            // (organizerCalendarAddress); the RFC 8984 replyTo property is retired
            // in jscalendarbis and ignored. Repair events that are missing the
            // organizer (e.g. imported ones), but never touch an existing one -
            // attendees may not modify the ORGANIZER.
            if (replyTo?.imip && storeEvent && !storeEvent.organizerCalendarAddress) {
              patch.organizerCalendarAddress = replyTo.imip;
            }
            await client.updateCalendarEvent(
              realId,
              patch as unknown as Partial<CalendarEvent>,
              true,
              targetAccountId
            );
          }
          set((state) => ({
            events: state.events.map(e => {
              if (e.id !== eventId || !e.participants?.[participantId]) return e;
              return {
                ...e,
                participants: {
                  ...e.participants,
                  [participantId]: withAnswer(e.participants[participantId], status as CalendarParticipant['participationStatus'], sentBy),
                },
              };
            }),
          }));
          void calendarHooks.onEventRsvp.emit({ eventId, status });
          // Only the answered event was updated above: after a series answer
          // the other occurrences in view still show the old status, after an
          // occurrence answer the synthetic ids / overrides are stale.
          if (occurrence || storeEvent?.recurrenceId || hasExpandedOccurrencesOf(get().events, realId, target)) {
            await refetchAfterOccurrenceMutation(targetAccountId);
          }
        } catch (error) {
          debug.error('Failed to RSVP:', error);
          set({ error: 'Failed to update RSVP' });
          throw error;
        }
        return true;
      },

      importEvents: async (client, events, calendarId, options) => {
        if (!(await calendarHooks.onBeforeEventsImport.intercept({ calendarId, count: events.length }))) return null;
        const imported = await importEventsUnhooked(client, events, calendarId, options);
        void calendarHooks.onEventsImport.emit({ calendarId, imported, skipped: Math.max(0, events.length - imported) });
        return imported;
      },

      deleteEvent: async (client, id, sendSchedulingMessages): Promise<boolean> => {
        const title = get().events.find((e) => e.id === id)?.title || '';
        if (!(await calendarHooks.onBeforeEventDelete.intercept({ eventId: id, title }))) return false;
        set({ error: null });
        try {
          // Resolve shared event IDs and client-side expanded occurrence IDs
          const target = resolveMutationTarget(get().events, id, 'occurrence');
          const { storeEvent, realId, targetAccountId } = target;
          client = resolveAccountClient(client, target.localAccountId);
          // Cancellation emails (iTIP CANCEL) are sent by the server via the
          // `sendSchedulingMessages` argument on the destroy below - a manual
          // iMIP send here produced duplicate emails.
          debug.log('calendar', 'Calendar deleteEvent', {
            storeId: id,
            realId,
            uid: storeEvent?.uid,
            recurrenceId: storeEvent?.recurrenceId,
            targetAccountId,
          });
          if (target.isOccurrence && storeEvent) {
            await destroyOccurrence(client, storeEvent, realId, sendSchedulingMessages, targetAccountId);
          } else if (target.isBrowserOccurrence) {
            // `realId` is the base event: destroying it would delete the series.
            await destroyBrowserOccurrence(client, target, sendSchedulingMessages);
          } else {
            await client.deleteCalendarEvent(realId, sendSchedulingMessages, targetAccountId);
          }
          const hadOccurrences = hasExpandedOccurrencesOf(get().events, realId, target);
          set((state) => ({
            events: state.events.filter(e => e.id !== id),
            selectedEventId: state.selectedEventId === id ? null : state.selectedEventId,
          }));
          void calendarHooks.onAfterEventDelete.emit({ eventId: id, title });
          if (target.isOccurrence || target.isBrowserOccurrence || hadOccurrences) {
            await refetchAfterOccurrenceMutation(targetAccountId);
          }
        } catch (error) {
          debug.error('Failed to delete event:', error);
          set({ error: 'Failed to delete event' });
          throw error;
        }
        return true;
      },

      setSelectedDate: (date) => {
        // Plugins get the shown day; a new time on the same day is no change.
        const previous = get().selectedDate;
        set({ selectedDate: date });
        if (Number.isNaN(date.getTime())) return;
        const day = format(date, 'yyyy-MM-dd');
        if (Number.isNaN(previous.getTime()) || format(previous, 'yyyy-MM-dd') !== day) {
          void calendarHooks.onCalendarDateChange.emit({ date: day });
        }
      },
      setViewMode: (mode) => {
        const view = getSafeCalendarViewMode(mode);
        const previous = get().viewMode;
        calendarStorage.claim('viewMode');
        set({ viewMode: view });
        if (previous !== view) {
          void calendarHooks.onCalendarViewChange.emit({ view });
          noteCalendarViewChange();
        }
      },

      showViewMode: (mode) => {
        const view = getSafeCalendarViewMode(mode);
        const previous = get().viewMode;
        calendarStorage.keep('viewMode', view);
        set({ viewMode: view });
        if (previous !== view) void calendarHooks.onCalendarViewChange.emit({ view });
      },

      updateCalendar: async (client, calendarId, updates) => {
        set({ error: null });
        try {
          const cal = get().calendars.find(c => c.id === calendarId);
          const realId = cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId);
          const targetAccountId = cal?.accountId;
          client = resolveAccountClient(client, cal?.localAccountId);
          await client.updateCalendar(realId, updates, targetAccountId);
          set((state) => ({
            calendars: sortCalendars(state.calendars.map(c =>
              c.id === calendarId ? { ...c, ...updates } : c
            )),
          }));
          void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
        } catch (error) {
          debug.error('Failed to update calendar:', error);
          set({ error: 'Failed to update calendar' });
          throw error;
        }
      },

      setCalendarSubscribed: async (client, calendarId, isSubscribed) => {
        const cal = get().calendars.find(c => c.id === calendarId);
        if (!cal) return;
        const previous = cal.isSubscribed;
        const patch = (value: boolean) => set((state) => ({
          calendars: state.calendars.map(c => c.id === calendarId ? { ...c, isSubscribed: value } : c),
        }));
        patch(isSubscribed);
        try {
          const realId = cal.originalId || stripLocalAccountPrefix(calendarId, cal.localAccountId);
          await resolveAccountClient(client, cal.localAccountId).updateCalendar(realId, { isSubscribed }, cal.accountId);
          void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
        } catch (error) {
          patch(previous);
          debug.error('Failed to change the calendar subscription:', error);
          throw error;
        }
      },

      reorderCalendars: async (client, orderedIds) => {
        const updates = sortOrderUpdates(get().calendars, orderedIds);
        if (updates.length === 0) return;
        const before = get().calendars;
        const withSortOrders = (sortOrders: Map<string, number>) => sortCalendars(before.map((c) =>
          sortOrders.has(c.id) ? { ...c, sortOrder: sortOrders.get(c.id)! } : c
        ));
        // Optimistic, so the list moves at once.
        set({ error: null, calendars: withSortOrders(new Map(updates.map((u) => [u.id, u.sortOrder]))) });
        const saved = new Map<string, number>();
        try {
          for (const { id, sortOrder } of updates) {
            const cal = before.find(c => c.id === id);
            const realId = cal?.originalId || stripLocalAccountPrefix(id, cal?.localAccountId);
            await resolveAccountClient(client, cal?.localAccountId).updateCalendar(realId, { sortOrder }, cal?.accountId);
            saved.set(id, sortOrder);
          }
        } catch (error) {
          debug.error('Failed to reorder calendars:', error);
          // Show the order the server now holds: the moves saved before the
          // failure stay, the rest are undone.
          set({ error: 'Failed to reorder calendars', calendars: withSortOrders(saved) });
          throw error;
        } finally {
          for (const calendarId of saved.keys()) {
            void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
          }
        }
      },

      setDefaultCalendar: async (client, calendarId) => {
        set({ error: null });
        try {
          const cal = get().calendars.find(c => c.id === calendarId);
          const realId = cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId);
          const targetAccountId = cal?.accountId;
          client = resolveAccountClient(client, cal?.localAccountId);
          await client.setDefaultCalendar(realId, targetAccountId);
          set((state) => ({
            calendars: state.calendars.map(c => {
              if (c.id === calendarId) return { ...c, isDefault: true };
              // Only one default per account - clear the flag on siblings of
              // the same local account / shared-account scope.
              if (
                c.isDefault
                && (c.localAccountId ?? null) === (cal?.localAccountId ?? null)
                && (c.accountId ?? null) === (cal?.accountId ?? null)
              ) {
                return { ...c, isDefault: false };
              }
              return c;
            }),
          }));
          void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
        } catch (error) {
          debug.error('Failed to set default calendar:', error);
          set({ error: 'Failed to set default calendar' });
          throw error;
        }
      },

      shareCalendar: async (client, calendarId, principalId, rights) => {
        set({ error: null });
        try {
          const cal = get().calendars.find(c => c.id === calendarId);
          const realId = cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId);
          const targetAccountId = cal?.accountId;
          client = resolveAccountClient(client, cal?.localAccountId);
          await client.setCalendarShare(realId, principalId, rights, targetAccountId);
          set((state) => ({
            calendars: state.calendars.map(c => {
              if (c.id !== calendarId) return c;
              const next = { ...(c.shareWith ?? {}) };
              if (rights === null) delete next[principalId];
              else next[principalId] = rights;
              return { ...c, shareWith: next };
            }),
          }));
          void calendarHooks.onCalendarChange.emit({ calendarId, change: 'updated' });
        } catch (error) {
          debug.error('Failed to share calendar:', error);
          set({ error: 'Failed to share calendar' });
          throw error;
        }
      },

      createCalendar: async (client, calendar, options, targetAccountId) => {
        set({ error: null });
        try {
          // A shared account (a group's, managed from Settings) when one is
          // named; the login's own calendar account otherwise.
          const sharedAccountId = targetAccountId && targetAccountId !== client.getCalendarsAccountId() ? targetAccountId : null;
          // The user's own order doesn't reach into another account's calendars.
          const made = sharedAccountId
            ? await client.createCalendar(calendar, sharedAccountId, options)
            : await client.createCalendar(withNextSortOrder(client, get().calendars, calendar), undefined, options);
          // A calendar asked to hold tasks is one from now on, though it is
          // empty and the server won't say so (#1595). One for tasks alone
          // stays off the grid, as it will once it holds a task. Only the
          // user's own calendars are marked (withTaskKinds).
          const components = sharedAccountId ? [] : options?.components ?? [];
          const kind: TaskCalendarKind | null = components.includes('VTODO')
            ? (components.includes('VEVENT') ? 'both' : 'tasks')
            : null;
          let created: Calendar = kind
            ? { ...made, takesTasks: true, ...(kind === 'tasks' ? { isTasksOnly: true } : {}) }
            : made;
          if (sharedAccountId) {
            // As getAllCalendars() lists it: under its account, and with an id
            // that can't be one of the user's own calendars' (ids repeat
            // across accounts).
            created = {
              ...made,
              id: `${sharedAccountId}:${made.id}`,
              originalId: made.id,
              accountId: sharedAccountId,
              accountName: client.getAccountInfo(sharedAccountId)?.name || sharedAccountId,
              isShared: true,
            };
            const localAccountId = get().accountClients?.find((a) => a.client === client)?.localAccountId;
            if (localAccountId) created = prefixCalendarsWithLocalAccount([created], localAccountId)[0];
          }
          // The user's own one is added with its raw id; the next aggregated
          // refetch namespaces it and reconcileSelectedIds() remaps the
          // selection so it stays visible.
          set((state) => ({
            calendars: sortCalendars([...state.calendars, created]),
            selectedCalendarIds: created.isTasksOnly ? state.selectedCalendarIds : [...state.selectedCalendarIds, created.id],
            ...(kind ? { taskCalendarKinds: { ...state.taskCalendarKinds, [taskKindKey(subscriptionOwner(client), made.id)]: kind } } : {}),
          }));
          void calendarHooks.onCalendarChange.emit({ calendarId: created.id, change: 'created' });
          return created;
        } catch (error) {
          debug.error('Failed to create calendar:', error);
          set({ error: 'Failed to create calendar' });
          return null;
        }
      },

      removeCalendar: async (client, calendarId) => {
        set({ error: null });
        try {
          const cal = get().calendars.find(c => c.id === calendarId);
          const realId = cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId);
          const targetAccountId = cal?.accountId;
          client = resolveAccountClient(client, cal?.localAccountId);
          await client.deleteCalendar(realId, targetAccountId);
          set((state) => ({
            calendars: state.calendars.filter(c => c.id !== calendarId),
            selectedCalendarIds: state.selectedCalendarIds.filter(id => id !== calendarId),
            events: state.events.filter(e => !e.calendarIds?.[calendarId]),
          }));
          void calendarHooks.onCalendarChange.emit({ calendarId, change: 'removed' });
        } catch (error) {
          debug.error('Failed to delete calendar:', error);
          set({ error: 'Failed to delete calendar' });
          throw error;
        }
      },

      clearCalendarEvents: async (client, calendarId) => {
        set({ error: null });
        try {
          const cal = get().calendars.find(c => c.id === calendarId);
          const realCalId = cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId);
          const targetAccountId = cal?.accountId;
          client = resolveAccountClient(client, cal?.localAccountId);
          let totalRemoved = 0;
          let firstRefusalMessage = '';
          // Loop to handle pagination (getCalendarEvents has a 1000 limit)
          let hasMore = true;
          while (hasMore) {
            // Query all events and filter client-side by calendarId
            // to avoid relying on server-side inCalendars filter support
            const allEvents = await client.getCalendarEvents(undefined, targetAccountId);
            const calendarEvents = allEvents.filter(e => e.calendarIds?.[realCalId]);
            if (calendarEvents.length === 0) break;

            // Separate events that live ONLY in this calendar (delete) from
            // events also linked to other calendars (unlink only - don't
            // cascade-delete the user's copy elsewhere).
            const idsToDelete: string[] = [];
            const eventsToUnlink: Array<{ id: string; calendarIds: Record<string, boolean> }> = [];
            for (const e of calendarEvents) {
              const otherCalIds = { ...(e.calendarIds || {}) };
              delete otherCalIds[realCalId];
              if (Object.keys(otherCalIds).length === 0) {
                idsToDelete.push(e.id);
              } else {
                eventsToUnlink.push({ id: e.id, calendarIds: otherCalIds });
              }
            }

            let removedThisPass = 0;
            if (idsToDelete.length > 0) {
              // Rejects on a method-level error or when nothing could be
              // destroyed; partial refusals are reported once below. (#434)
              const { destroyed, notDestroyed } = await client.batchDeleteCalendarEvents(idsToDelete, targetAccountId);
              removedThisPass += destroyed.length;
              const firstRefusal = Object.values(notDestroyed)[0];
              if (firstRefusal && !firstRefusalMessage) {
                firstRefusalMessage = firstRefusal.description || firstRefusal.type || 'server refused the request';
              }
            }
            for (const { id, calendarIds } of eventsToUnlink) {
              try {
                await client.updateCalendarEvent(id, { calendarIds } as Partial<CalendarEvent>, undefined, targetAccountId);
                removedThisPass++;
              } catch (err) {
                debug.warn('calendar', 'Failed to unlink event from cleared calendar:', err);
              }
            }
            totalRemoved += removedThisPass;

            // If we couldn't remove anything, stop to avoid infinite loop -
            // and say why, instead of reporting "0 events cleared". (#434)
            if (removedThisPass === 0) {
              debug.warn('calendar', 'Could not clear any events, stopping. Remaining:', calendarEvents.length);
              throw new Error(
                firstRefusalMessage
                  ? `Failed to clear calendar events: ${firstRefusalMessage}`
                  : 'Failed to clear calendar events: the server did not remove any of them',
              );
            }

            // If we got fewer than the limit, we've fetched everything
            if (allEvents.length < 1000) hasMore = false;
          }

          set((state) => ({
            events: state.events.filter(e => !e.calendarIds?.[calendarId]),
          }));
          return totalRemoved;
        } catch (error) {
          debug.error('Failed to clear calendar events:', error);
          set({ error: error instanceof Error ? error.message : 'Failed to clear calendar events' });
          throw error;
        }
      },

      toggleCalendarVisibility: (calendarId) => {
        const visible = !get().selectedCalendarIds.includes(calendarId);
        set((state) => ({
          selectedCalendarIds: visible
            ? [...state.selectedCalendarIds, calendarId]
            : state.selectedCalendarIds.filter(id => id !== calendarId),
          // Showing birthdays is a setting, not a pick of calendars.
          calendarSelectionChosen: state.calendarSelectionChosen || calendarId !== BIRTHDAY_CALENDAR_ID,
          // A calendar hidden before the next fetch recorded it stays hidden.
          knownCalendarIds: state.knownCalendarIds && !state.knownCalendarIds.includes(calendarId) && calendarId !== BIRTHDAY_CALENDAR_ID
            ? [...state.knownCalendarIds, calendarId]
            : state.knownCalendarIds,
        }));
        // Kept with the synced settings, so it stays after a sign-out and in other browsers (#1845).
        const calendar = get().calendars.find((c) => c.id === calendarId);
        if (calendar) {
          const settings = useSettingsStore.getState();
          const next = withVisibilityChoice(settings.calendarVisibility, calendar, unprefixedLogin, visible);
          if (next !== settings.calendarVisibility) settings.updateSetting('calendarVisibility', next);
        }
        void calendarHooks.onCalendarVisibilityToggle.emit({ calendarId, visible });
      },

      toggleTaskListVisibility: (calendarId) => {
        set((state) => ({
          hiddenTaskListIds: state.hiddenTaskListIds.includes(calendarId)
            ? state.hiddenTaskListIds.filter((id) => id !== calendarId)
            : [...state.hiddenTaskListIds, calendarId],
        }));
      },

      addTeamMember: (account, member) => {
        const email = member.email.trim().toLowerCase();
        const team = get().teamMembers[account] ?? [];
        if (team.some((m) => m.email === email)) return;
        set((state) => ({ teamMembers: { ...state.teamMembers, [account]: [...team, { name: member.name.trim(), email }] } }));
      },

      removeTeamMember: (account, email) => {
        const removed = email.trim().toLowerCase();
        const team = get().teamMembers[account] ?? [];
        set((state) => ({ teamMembers: { ...state.teamMembers, [account]: team.filter((m) => m.email !== removed) } }));
      },

      setTeamRange: (range) => set({ teamRange: range }),

      rememberEventCalendar: (calendar) => {
        const key = calendar.localAccountId ?? '';
        if (get().lastEventCalendarIds[key] === calendar.id) return;
        set((state) => ({ lastEventCalendarIds: { ...state.lastEventCalendarIds, [key]: calendar.id } }));
      },

      setSelectedEventId: (id) => set({ selectedEventId: id }),

      // iCal subscriptions
      isSubscriptionCalendar: (calendarId) => {
        const subs = get().icalSubscriptions;
        // Fast path: exact match (single-account, or a sub stored with the same
        // id form as the query).
        if (subs.some((s) => s.calendarId === calendarId)) return true;
        // Aggregated: the query is a namespaced store id while subs store the raw
        // JMAP calendar id. Resolve the calendar and match by raw id, scoped to
        // the owning JMAP account so raw ids that collide across accounts (e.g.
        // Stalwart's "b"/"c") don't cause false positives.
        const cal = get().calendars.find((c) => c.id === calendarId);
        if (!cal) return false;
        const rawId = cal.originalId ?? stripLocalAccountPrefix(cal.id, cal.localAccountId);
        return subs.some(
          (s) => s.calendarId === rawId && (!s.accountId || !cal.accountId || s.accountId === cal.accountId),
        );
      },

      addICalSubscription: async (client, url, name, color, refreshInterval = 60) => {
        // Normalize webcal(s):// → https:// so the server-side fetcher
        // (which only accepts http/https) doesn't reject every refresh.
        const normalizedUrl = url.replace(/^webcals?:\/\//i, 'https://');

        let calendar: Calendar | null = null;
        try {
          calendar = await client.createCalendar(withNextSortOrder(client, get().calendars, {
            name,
            color,
            isVisible: true,
            isSubscribed: true,
          }));
          if (!calendar) throw new Error('Failed to create calendar');

          const now = new Date().toISOString();
          const subscription: ICalSubscription = {
            id: generateUUID(),
            url: normalizedUrl,
            calendarId: calendar.id,
            accountId: client.getAccountId(),
            owner: subscriptionOwner(client),
            name,
            color,
            refreshInterval,
            lastRefreshed: null,
            updatedAt: now,
          };

          set((state) => {
            const { [subscription.id]: _, ...remainingTombstones } = state.deletedSubscriptionIds;
            return {
              calendars: sortCalendars([...state.calendars, calendar!]),
              selectedCalendarIds: [...state.selectedCalendarIds, calendar!.id],
              icalSubscriptions: [...state.icalSubscriptions, subscription],
              deletedSubscriptionIds: remainingTombstones,
            };
          });

          // Initial fetch - roll back the calendar create if it fails so we
          // don't leave a phantom calendar around after a bad URL / 404 / etc.
          // Plugins hear "added" for it, not also "refreshed".
          subscriptionsBeingAdded.add(subscription.id);
          try {
            await get().refreshICalSubscription(client, subscription.id);
          } finally {
            subscriptionsBeingAdded.delete(subscription.id);
          }

          void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId: subscription.id, change: 'added' });
          return subscription;
        } catch (error) {
          debug.error('Failed to add iCal subscription:', error);
          if (calendar) {
            const calendarId = calendar.id;
            try {
              await client.deleteCalendar(calendarId);
            } catch (rollbackErr) {
              debug.warn('calendar', 'Rollback failed for subscription calendar:', rollbackErr);
            }
            set((state) => ({
              calendars: state.calendars.filter(c => c.id !== calendarId),
              selectedCalendarIds: state.selectedCalendarIds.filter(id => id !== calendarId),
              icalSubscriptions: state.icalSubscriptions.filter(s => s.calendarId !== calendarId),
              events: state.events.filter(e => !e.calendarIds?.[calendarId]),
            }));
          }
          // Rethrow so the dialog can show the server's reason (size limit,
          // 404, timeout) instead of a generic failure. (#692)
          throw error;
        }
      },

      updateICalSubscription: async (client, subscriptionId, updates) => {
        const sub = get().icalSubscriptions.find(s => s.id === subscriptionId);
        if (!sub) return;
        if (!(await claimSubscription(client, sub, set))) {
          debug.warn('calendar', 'Not updating a subscription of another account', { sub: sub.name });
          return;
        }

        // Normalize webcal(s):// in the new URL so refreshes don't break.
        const normalizedUpdates: typeof updates = updates.url
          ? { ...updates, url: updates.url.replace(/^webcals?:\/\//i, 'https://') }
          : updates;

        // Update the calendar on the server if name or color changed
        if (normalizedUpdates.name || normalizedUpdates.color) {
          const calUpdates: Record<string, unknown> = {};
          if (normalizedUpdates.name) calUpdates.name = normalizedUpdates.name;
          if (normalizedUpdates.color) calUpdates.color = normalizedUpdates.color;
          await client.updateCalendar(sub.calendarId, calUpdates);
        }

        // Update local subscription record
        const updated: ICalSubscription = {
          ...sub,
          ...normalizedUpdates,
          updatedAt: new Date().toISOString(),
        };
        set((state) => ({
          icalSubscriptions: state.icalSubscriptions.map(s => s.id === subscriptionId ? updated : s),
          calendars: sortCalendars(state.calendars.map(c => {
            if (c.id !== sub.calendarId) return c;
            return {
              ...c,
              ...(normalizedUpdates.name ? { name: normalizedUpdates.name } : {}),
              ...(normalizedUpdates.color ? { color: normalizedUpdates.color } : {}),
            };
          })),
        }));
        void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId, change: 'updated' });

        // If URL changed, refresh to fetch events from new source
        if (normalizedUpdates.url && normalizedUpdates.url !== sub.url) {
          await get().refreshICalSubscription(client, subscriptionId);
        }
      },

      removeICalSubscription: async (client, subscriptionId) => {
        const sub = get().icalSubscriptions.find(s => s.id === subscriptionId);
        if (!sub) return;

        // Only destroy the calendar in the account the subscription belongs
        // to: through another login its id names an unrelated calendar.
        if (await claimSubscription(client, sub, set)) {
          try {
            await client.deleteCalendar(sub.calendarId);
          } catch (error) {
            debug.error('Failed to delete subscription calendar:', error);
            // Continue removing subscription record even if calendar delete fails
          }
        }

        const now = new Date().toISOString();
        set((state) => ({
          icalSubscriptions: state.icalSubscriptions.filter(s => s.id !== subscriptionId),
          deletedSubscriptionIds: { ...state.deletedSubscriptionIds, [subscriptionId]: now },
          calendars: state.calendars.filter(c => c.id !== sub.calendarId),
          selectedCalendarIds: state.selectedCalendarIds.filter(id => id !== sub.calendarId),
          events: state.events.filter(e => !e.calendarIds?.[sub.calendarId]),
        }));
        void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId, change: 'removed' });
      },

      applySyncedState: (subscriptions, deletedSubscriptionIds, opts) => {
        const parsed = parseSyncedSubscriptions(subscriptions);
        if (parsed === null) return;
        // A server blob speaks only for its own login. Older blobs may still
        // carry other logins' subscriptions; unowned ones stay and are
        // adopted by claimSubscription() only if their calendar is found.
        const parsedSubs = opts.owner
          ? parsed.filter((s) => !s.owner || s.owner === opts.owner)
          : parsed;
        const parsedTombstones = parseSubscriptionTombstones(deletedSubscriptionIds);

        if (opts.merge) {
          const merged = mergeSyncedSubscriptions(
            {
              icalSubscriptions: get().icalSubscriptions,
              deletedSubscriptionIds: get().deletedSubscriptionIds,
            },
            {
              icalSubscriptions: parsedSubs,
              deletedSubscriptionIds: parsedTombstones,
            }
          );
          set({
            icalSubscriptions: merged.icalSubscriptions,
            deletedSubscriptionIds: merged.deletedSubscriptionIds,
          });
        } else {
          set({
            icalSubscriptions: parsedSubs,
            deletedSubscriptionIds: parsedTombstones,
          });
        }
      },

      refreshICalSubscription: async (client, subscriptionId) => {
        const existing = refreshInFlight.get(subscriptionId);
        if (existing) return existing;

        const sub = get().icalSubscriptions.find(s => s.id === subscriptionId);
        if (!sub) return;

        // Skip unless the subscription belongs to this login - otherwise the
        // diff below would delete the events of whatever calendar in this
        // account happens to have the same id.
        if (!(await claimSubscription(client, sub, set))) {
          debug.warn('calendar', 'Skipping subscription refresh: account mismatch', { sub: sub.name });
          return;
        }

        const work = (async () => {
          const response = await apiFetch('/api/fetch-ical', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ url: sub.url }),
          });

          if (!response.ok) {
            const data = await response.json().catch(() => ({}));
            throw new Error(explainServerAuthError(response.status, data.error, 'Failed to fetch calendar'));
          }

          const blob = await response.blob();
          const file = new File([blob], 'subscription.ics', { type: 'text/calendar' });
          const uploaded = await client.uploadBlob(file);
          const accountId = client.getCalendarsAccountId();
          const parsedEvents = await client.parseCalendarEvents(accountId, uploaded.blobId);

          // Fetch ALL server-side events and filter client-side for this calendar
          // (avoids relying on server-side inCalendars filter support)
          const allServerEvents = await client.getCalendarEvents();
          const serverEvents = allServerEvents.filter(e => e.calendarIds?.[sub.calendarId]);

          // Build a map of incoming UIDs for diffing
          const incomingUids = new Set(parsedEvents.map(e => e.uid).filter(Boolean));

          // Build a map of existing UIDs on server
          const existingByUid = new Map<string, CalendarEvent[]>();
          for (const e of serverEvents) {
            if (e.uid) {
              const list = existingByUid.get(e.uid) || [];
              list.push(e);
              existingByUid.set(e.uid, list);
            }
          }

          // Events no longer in the feed. If an event lives only in the
          // subscription calendar, delete it. If it is also linked to other
          // calendars (importEvents links by UID), only unlink the
          // subscription calendar so we don't cascade-delete the user's
          // personal copy.
          const staleEvents = serverEvents.filter(e => !e.uid || !incomingUids.has(e.uid));
          const idsToDelete: string[] = [];
          const eventsToUnlink: Array<{ id: string; calendarIds: Record<string, boolean> }> = [];
          for (const e of staleEvents) {
            const otherCalIds = { ...(e.calendarIds || {}) };
            delete otherCalIds[sub.calendarId];
            if (Object.keys(otherCalIds).length === 0) {
              idsToDelete.push(e.id);
            } else {
              eventsToUnlink.push({ id: e.id, calendarIds: otherCalIds });
            }
          }
          if (idsToDelete.length > 0) {
            await client.batchDeleteCalendarEvents(idsToDelete);
          }
          for (const { id, calendarIds } of eventsToUnlink) {
            try {
              await client.updateCalendarEvent(id, { calendarIds } as Partial<CalendarEvent>);
            } catch (err) {
              debug.warn('calendar', 'Failed to unlink stale event from subscription calendar:', err);
            }
          }

          // Events still in the feed take what the feed changed (time, title,
          // place, recurrence, ...). Only those in the subscription calendar
          // alone: one also linked to another calendar is the user's own
          // event with the same UID (see importEventsUnhooked) and stays.
          const keptUids = new Set(parsedEvents.map(e => e.uid).filter((uid): uid is string =>
            !!uid && !!existingByUid.get(uid)?.some(e => Object.keys(e.calendarIds || {}).length === 1)));
          if (keptUids.size > 0) {
            const stored = await client.queryCalendarEvents({ inCalendar: sub.calendarId });
            for (const incoming of parsedEvents) {
              if (!incoming.uid || !keptUids.delete(incoming.uid)) continue;
              const current = stored.find(e => e.uid === incoming.uid && Object.keys(e.calendarIds || {}).length === 1);
              if (!current || !feedChanged(incoming, current)) continue;
              try {
                await client.updateCalendarEvent(current.originalId || current.id, feedFields(incoming), false);
              } catch (err) {
                debug.warn('calendar', 'Failed to apply a feed change to a subscribed event:', err);
              }
            }
          }

          // Import only events that don't already exist on server
          const eventsToImport = parsedEvents.filter(e => !e.uid || !existingByUid.has(e.uid));

          // Import new events (importEvents will re-fetch all events at the end)
          if (eventsToImport.length > 0) {
            await importEventsUnhooked(client, eventsToImport, sub.calendarId);
          } else {
            // No new events to import, but stale ones may have been deleted
            // Re-fetch to reflect deletions
            const { dateRange } = get();
            if (dateRange) {
              await get().fetchEvents(client, dateRange.start, dateRange.end);
            }
          }

          // Update last refreshed timestamp, here and for the other tabs
          const refreshedAt = new Date();
          set((state) => ({
            icalSubscriptions: state.icalSubscriptions.map(s =>
              s.id === subscriptionId ? { ...s, lastRefreshed: refreshedAt.toISOString() } : s
            ),
          }));
          noteRefreshed(subscriptionId, refreshedAt.getTime(), get().icalSubscriptions.map((s) => s.id));
        })();

        refreshInFlight.set(subscriptionId, work);
        try {
          await work;
          if (!subscriptionsBeingAdded.has(subscriptionId)) {
            void calendarHooks.onICalSubscriptionChange.emit({ subscriptionId, change: 'refreshed' });
          }
        } catch (error) {
          debug.error('Failed to refresh iCal subscription:', sub.name, error);
          throw error;
        } finally {
          refreshInFlight.delete(subscriptionId);
        }
      },

      refreshAllSubscriptions: async (client) => {
        // One tab at a time, and one that finds a feed fetched by another
        // tab since leaves it (lib/ical-subscription-refresh).
        await oneTabChecks(async () => {
          const { icalSubscriptions } = get();
          const currentAccountId = client.getAccountId();
          const owner = subscriptionOwner(client);
          const now = Date.now();

          for (const sub of icalSubscriptions) {
            // Only refresh subs of this login. Older ones without an owner
            // are checked (and adopted) by refreshICalSubscription.
            if (sub.owner ? sub.owner !== owner : (sub.accountId && sub.accountId !== currentAccountId)) continue;

            const lastRefreshed = Math.max(sub.lastRefreshed ? new Date(sub.lastRefreshed).getTime() : 0, refreshedInAnyTab(sub.id));
            const intervalMs = sub.refreshInterval * 60 * 1000;

            if (now - lastRefreshed >= intervalMs) {
              try {
                await get().refreshICalSubscription(client, sub.id);
              } catch {
                debug.warn('calendar', 'Failed to refresh subscription:', sub.name);
              }
            }
          }
        });
      },

      forgetICalSubscriptions: (owner) => {
        set((state) => ({ icalSubscriptions: state.icalSubscriptions.filter(s => s.owner !== owner) }));
      },

      clearICalSubscriptions: () => {
        set({ icalSubscriptions: [] });
      },

      clearState: () => {
        refetchVisibleRange = null;
        // A load still out for the account being left must not land.
        rangeLoadSeq++;
        // Preserve iCal subscriptions across the account-switch teardown.
        // They're now scoped per-account via sub.accountId - wiping them
        // here would lose them from localStorage on every switch.
        const preservedSubs = get().icalSubscriptions;
        const preservedTombstones = get().deletedSubscriptionIds;
        // Keyed by account, so a switch keeps each account's last pick.
        const preservedPicks = get().lastEventCalendarIds;
        // Keyed by login too.
        const preservedTaskKinds = get().taskCalendarKinds;
        set({
          ...initialState,
          selectedDate: displayNow(),
          icalSubscriptions: preservedSubs,
          deletedSubscriptionIds: preservedTombstones,
          lastEventCalendarIds: preservedPicks,
          taskCalendarKinds: preservedTaskKinds,
        });
        import('./calendar-notification-store').then(({ useCalendarNotificationStore }) => {
          useCalendarNotificationStore.getState().clearAll();
        }).catch(() => {});
      },
    }),
    {
      name: 'calendar-storage',
      storage: calendarStorage,
      merge: (persistedState, currentState) => {
        const mergedState = {
          ...currentState,
          ...(persistedState as Partial<CalendarStore> | undefined),
        };

        return {
          ...mergedState,
          selectedDate: displayNow(),
          viewMode: getSafeCalendarViewMode(mergedState.viewMode),
          lastEventCalendarIds: mergedState.lastEventCalendarIds && typeof mergedState.lastEventCalendarIds === 'object' && !Array.isArray(mergedState.lastEventCalendarIds)
            ? mergedState.lastEventCalendarIds
            : {},
          taskCalendarKinds: mergedState.taskCalendarKinds && typeof mergedState.taskCalendarKinds === 'object' && !Array.isArray(mergedState.taskCalendarKinds)
            ? mergedState.taskCalendarKinds
            : {},
          teamMembers: readTeams(mergedState.teamMembers),
          teamRange: isTeamRange(mergedState.teamRange) ? mergedState.teamRange : 'week',
        };
      },
      partialize: (state) => ({
        selectedCalendarIds: state.selectedCalendarIds,
        calendarSelectionChosen: state.calendarSelectionChosen,
        knownCalendarIds: state.knownCalendarIds,
        hiddenTaskListIds: state.hiddenTaskListIds,
        lastEventCalendarIds: state.lastEventCalendarIds,
        taskCalendarKinds: state.taskCalendarKinds,
        teamMembers: state.teamMembers,
        teamRange: state.teamRange,
        viewMode: state.viewMode,
        icalSubscriptions: state.icalSubscriptions,
        deletedSubscriptionIds: state.deletedSubscriptionIds,
      }),
    }
  )
);

/**
 * The calendar's view choices of an account whose session ran out (#1790). A
 * sign-out that keeps the local data removes calendar-storage with the rest;
 * when the same account signs in again, as an automatic SSO sign-in does right
 * away, it gets its hidden calendars and its view back, and the day it was on
 * when that's still today. Any other account signing in drops them.
 */
const KEPT_VIEW_KEY = 'calendar-kept-view';

interface KeptCalendarView {
  account: string;
  day: string;
  selectedCalendarIds: string[];
  calendarSelectionChosen: boolean;
  knownCalendarIds: string[] | null;
  hiddenTaskListIds: string[];
  viewMode: CalendarViewMode;
  selectedDate: string;
}

/** What setCalendarViewAside saves: read before the stores are cleared. */
export function readCalendarView(account: string): KeptCalendarView {
  const state = useCalendarStore.getState();
  return {
    account,
    day: format(displayNow(), 'yyyy-MM-dd'),
    selectedCalendarIds: [...state.selectedCalendarIds],
    calendarSelectionChosen: state.calendarSelectionChosen,
    knownCalendarIds: state.knownCalendarIds ? [...state.knownCalendarIds] : null,
    hiddenTaskListIds: [...state.hiddenTaskListIds],
    viewMode: state.viewMode,
    selectedDate: state.selectedDate.toISOString(),
  };
}

/** Keep `view` for its account's next sign-in. Runs after the sign-out's cleanup, which removes it otherwise. */
export function setCalendarViewAside(view: KeptCalendarView): void {
  try {
    localStorage.setItem(KEPT_VIEW_KEY, JSON.stringify(view));
  } catch {
    /* storage unavailable */
  }
}

/** At a sign-in: give `account` back what its last sign-out kept, and forget it either way. */
export function restoreCalendarViewSetAside(account: string): void {
  let kept: Partial<KeptCalendarView> | null = null;
  try {
    const text = localStorage.getItem(KEPT_VIEW_KEY);
    localStorage.removeItem(KEPT_VIEW_KEY);
    kept = text ? JSON.parse(text) as Partial<KeptCalendarView> : null;
  } catch {
    return;
  }
  if (!kept || kept.account !== account) return;
  const ids = (value: unknown): string[] | null => Array.isArray(value) && value.every((id) => typeof id === 'string') ? value : null;
  const date = typeof kept.selectedDate === 'string' ? new Date(kept.selectedDate) : null;
  const sameDay = kept.day === format(displayNow(), 'yyyy-MM-dd') && date && !Number.isNaN(date.getTime());
  useCalendarStore.setState({
    selectedCalendarIds: ids(kept.selectedCalendarIds) ?? [],
    calendarSelectionChosen: kept.calendarSelectionChosen === true,
    knownCalendarIds: ids(kept.knownCalendarIds),
    hiddenTaskListIds: ids(kept.hiddenTaskListIds) ?? [],
    viewMode: getSafeCalendarViewMode(kept.viewMode),
    ...(sameDay ? { selectedDate: date } : {}),
  });
}

/**
 * Imports events into a calendar without the plugin import hooks. The
 * store's importEvents wraps it with them; a subscription refresh calls it
 * directly, since syncing a feed is not the user importing a file.
 */
async function importEventsUnhooked(
  client: IJMAPClient,
  events: Partial<CalendarEvent>[],
  calendarId: string,
  options?: { throwIfNoneImported?: boolean; sendSchedulingMessages?: boolean },
): Promise<number> {
  const get = useCalendarStore.getState;
  const set = useCalendarStore.setState;
  // Resolve shared calendar IDs
  const cal = get().calendars.find(c => c.id === calendarId);
  const realCalendarId = cal?.originalId || stripLocalAccountPrefix(calendarId, cal?.localAccountId);
  const targetAccountId = cal?.accountId;
  client = resolveAccountClient(client, cal?.localAccountId);

  // Drop within-file UID duplicates first (first occurrence wins).
  // CalendarEvent/parse already merges master + RECURRENCE-ID overrides
  // into one object, so anything still sharing a UID here is a corrupt
  // feed - creating both either fails ("UID already exists") or stores
  // two events under one UID, depending on the Stalwart version.
  const seenUids = new Set<string>();
  let eventsToProcess = events.filter((e) => {
    if (!e.uid) return true;
    if (seenUids.has(e.uid)) return false;
    seenUids.add(e.uid);
    return true;
  });

  // Deduplicate UIDs: Stalwart enforces UID uniqueness across all calendars.
  // - Events already in the target calendar → skip (true duplicates)
  // - Events in other calendars → link to target calendar via calendarIds update
  // - New events → create as normal
  let linked = 0;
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

    const newEvents: Partial<CalendarEvent>[] = [];
    const eventsToLink: { eventId: string; calendarIds: Record<string, boolean> }[] = [];

    for (const e of eventsToProcess) {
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

  // Prepare all events for batch creation
  const prepared: Partial<CalendarEvent>[] = [];
  for (const event of eventsToProcess) {
    const src = sanitizeOutgoingCalendarEventData(event as Partial<CalendarEvent>);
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
      organizerCalendarAddress: src.organizerCalendarAddress || src.replyTo?.imip,
      locations: src.locations,
      virtualLocations: src.virtualLocations,
      links: src.links,
      recurrenceRules: src.recurrenceRules,
      recurrenceOverrides: src.recurrenceOverrides,
      excludedRecurrenceRules: src.excludedRecurrenceRules,
      alerts: src.alerts,
      participants: cleanParticipants,
    };
    Object.keys(data).forEach(k => {
      const v = (data as Record<string, unknown>)[k];
      if (v === undefined || v === null) delete (data as Record<string, unknown>)[k];
    });
    prepared.push(data);
  }

  if (prepared.length === 0) return linked;

  // Batch create in chunks of 50 to avoid oversized requests
  const BATCH_SIZE = 50;
  let imported = 0;
  // The first refusal, for a caller that asked to be told.
  let refusal: unknown = null;
  let failedMessage: string | null = null;
  for (let i = 0; i < prepared.length; i += BATCH_SIZE) {
    const batch = prepared.slice(i, i + BATCH_SIZE);
    try {
      const { created, failed, notCreated } = await client.batchCreateCalendarEvents(batch, targetAccountId, options?.sendSchedulingMessages ?? false);
      imported += created.length;
      if (failed.length > 0) {
        const first = Object.values(notCreated)[0];
        const reason = first?.description || first?.type || 'unknown error';
        debug.warn('calendar', `Import batch ${i / BATCH_SIZE + 1}: ${failed.length} events failed (${reason})`);
        refusal ??= jmapSetError(first?.description || 'Failed to import event', first);
        failedMessage = `${failed.length} event(s) could not be imported: ${reason}`;
      }
    } catch (error) {
      debug.error(`Import batch ${i / BATCH_SIZE + 1} failed:`, error);
      refusal ??= error;
    }
  }
  if (options?.throwIfNoneImported && imported + linked === 0 && refusal) throw refusal;
  if (failedMessage) set({ error: failedMessage });

  // Re-fetch all events properly so the store state is consistent
  // (with recurrence expansion, multi-account mapping, etc.)
  const { dateRange } = get();
  if (dateRange) {
    await get().fetchEvents(client, dateRange.start, dateRange.end);
  }

  return imported + linked;
}

registerCalendarSubscriptionSyncBridge(
  {
    getSyncedState: () => ({
      icalSubscriptions: useCalendarStore.getState().icalSubscriptions,
      deletedSubscriptionIds: useCalendarStore.getState().deletedSubscriptionIds,
    }),
    applySyncedState: (subscriptions, deletedSubscriptionIds, opts) => {
      useCalendarStore.getState().applySyncedState(subscriptions, deletedSubscriptionIds, opts);
    },
  },
  // The calendar store changes on every navigation and event load; only a
  // change to the synced subscription state should schedule a settings push.
  (listener) => useCalendarStore.subscribe((state, prev) => {
    if (
      state.icalSubscriptions !== prev.icalSubscriptions ||
      state.deletedSubscriptionIds !== prev.deletedSubscriptionIds
    ) {
      listener();
    }
  })
);

// The view goes to the user's other devices with the synced settings (#1953).
registerCalendarViewSyncBridge({
  get: () => useCalendarStore.getState().viewMode,
  apply: (view) => {
    if (!isCalendarViewMode(view) || view === useCalendarStore.getState().viewMode) return;
    calendarStorage.claim('viewMode');
    useCalendarStore.setState({ viewMode: view });
    void calendarHooks.onCalendarViewChange.emit({ view });
  },
});

// Choices that arrive with the synced settings (a sign-in, an account's
// settings loaded) show and hide the calendars on screen (#1845).
useSettingsStore.subscribe((state, prev) => {
  if (state.calendarVisibility === prev.calendarVisibility) return;
  const { selectedCalendarIds, calendars } = useCalendarStore.getState();
  const next = withSyncedVisibility(selectedCalendarIds, calendars);
  if (next.length !== selectedCalendarIds.length || next.some((id, i) => id !== selectedCalendarIds[i])) {
    useCalendarStore.setState({ selectedCalendarIds: next });
  }
});
// After the sign-in turns syncing back on, which follows the load: made
// before, the carried-over choices waited for some other change to go up.
onSettingsLoadSettled(() => { setTimeout(migrateLocalVisibility, 0); });

/**
 * Drops the calendars, events and client of login `localAccountId` (the Pro
 * shell lists every login's): it was removed, or has no client for longer,
 * so nothing done to them could reach its server.
 */
export function forgetLoginCalendars(localAccountId: string): void {
  const ofLogin = (item: { localAccountId?: string }) => item.localAccountId === localAccountId;
  const state = useCalendarStore.getState();
  if (!state.calendars.some(ofLogin) && !state.events.some(ofLogin) && !state.accountClients?.some(ofLogin)) return;
  useCalendarStore.setState((s) => {
    const goneCalendars = new Set(s.calendars.filter(ofLogin).map((calendar) => calendar.id));
    const goneEvents = new Set(s.events.filter(ofLogin).map((event) => event.id));
    return {
      calendars: s.calendars.filter((calendar) => !ofLogin(calendar)),
      events: s.events.filter((event) => !ofLogin(event)),
      selectedCalendarIds: s.selectedCalendarIds.filter((id) => !goneCalendars.has(id)),
      selectedEventId: s.selectedEventId && goneEvents.has(s.selectedEventId) ? null : s.selectedEventId,
      accountClients: s.accountClients ? s.accountClients.filter((account) => !ofLogin(account)) : s.accountClients,
    };
  });
}

