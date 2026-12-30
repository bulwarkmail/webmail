import type { CalendarEventUpdateOptions, IJMAPClient } from '@/lib/jmap/client-interface';
import type { CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';
import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { debug } from '@/lib/debug';
import { hasAnsweredAttendees } from '@/lib/calendar-participants';
import { withOwnAlertIds } from '@/lib/calendar-alerts';
import {
  baseEventStoreId,
  buildFallbackExcludePatch,
  buildFallbackOverridePatch,
  buildMinimalOverridePatch,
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
import { stripLocalAccountPrefix } from '@/lib/cross-account-ids';
import { splitStoreId } from '@/stores/calendar/routing';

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
export interface MutationTarget {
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
  // Not in the store (any more): its id still says which login and which
  // shared account it belongs to, and the server wants the raw id (pim-12).
  const { rawId, accountId, localAccountId } = splitStoreId(id);
  return {
    realId: rawId,
    ...(accountId ? { targetAccountId: accountId } : {}),
    ...(localAccountId ? { localAccountId } : {}),
    isOccurrence: false,
  };
}

/**
 * A server-expanded instance reports `start` in the zone it was expanded in -
 * the request's zone whenever the event's own start is UTC or floating, as in
 * a Google Calendar export - not in its base event's zone. Stalwart reads a
 * written `start` in the base event's zone, so a start worked out from the
 * instance has to carry the instance's zone along, or the event shifts by the
 * offset between the two (#1119). All-day starts stay floating.
 */
export function withInstanceTimeZone(
  storeEvent: CalendarEvent | undefined,
  updates: Partial<CalendarEvent>,
): Partial<CalendarEvent> {
  if (!storeEvent || !isServerRecurrenceInstance(storeEvent)) return updates;
  if (updates.start === undefined || updates.timeZone !== undefined) return updates;
  if (storeEvent.showWithoutTime || updates.showWithoutTime || !storeEvent.timeZone) return updates;
  return { ...updates, timeZone: storeEvent.timeZone };
}

/** True when the store shows server-expanded occurrences of base event `baseId` on the given account. */
export function hasExpandedOccurrencesOf(events: CalendarEvent[], baseId: string, target: MutationTarget): boolean {
  return events.some(e =>
    isServerRecurrenceInstance(e)
    && e.baseEventId === baseId
    && e.accountId === target.targetAccountId
    && e.localAccountId === target.localAccountId,
  );
}

// Clients whose CalendarEvent/set rejected a synthetic id (the local store,
// for an occurrence it doesn't hold): skip the doomed attempt and go straight
// to the base-event override for them.
const syntheticIdRejected = new WeakSet<object>();

// Clients whose server refused series keys inside a recurrence override
// (Stalwart 1.0): their override writes leave them out from then on.
const overrideSeriesKeysRejected = new WeakSet<object>();

/**
 * Update a stored event. Recurrence overrides it writes carry series keys
 * (privacy, the organizer; see buildFallbackOverridePatch). Stalwart refuses
 * those inside an override
 * ("privacy cannot be set inside recurrenceOverrides."): the update then
 * goes out once more without them, and so does every later one for that
 * client.
 */
export async function updateBaseEvent(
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
 * occurrence may carry (`buildOccurrencePatch`). Where that is refused
 * (isSyntheticIdMutationUnsupported), the change is written as a recurrence
 * override on the base event instead, and that client is remembered as
 * needing the fallback. `patchFor` builds the
 * change; the base-event override asks it for the series keys as well.
 */
export async function updateOccurrence(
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
 * Stalwart shows the calendar's defaults in place of any occurrence's own
 * alerts, and refuses useDefaultAlerts on a single occurrence ("This
 * property cannot be modified on a single occurrence."): the occurrence's
 * change was stored and never shown.
 */
export async function stopSeriesDefaultAlerts(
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
export async function destroyOccurrence(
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
export function withAnswer(participant: CalendarParticipant, status: CalendarParticipant['participationStatus'], sentBy: string | null | undefined): CalendarParticipant {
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
export async function rsvpOccurrence(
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
  // In a calendar where the user may only answer (mayRSVP), the server takes
  // the people and nothing else, not even an unchanged title or sequence
  // (measured on 1.0.3, 1.3.2 and 1.4.0). A refusal with a scheduling reason
  // (e.g. notSaved after the reply already went out) is not a property refusal
  // and must not send the RSVP a second time.
  const isBareRefusal = (error: unknown) => error instanceof SchedulingDeniedError && !error.details;
  if (target.isOccurrence) {
    let sentExtra = false;
    try {
      await updateOccurrence(client, occurrence, target.realId, (options) => {
        const built = patchFor(options) ?? {};
        if (options.seriesKeys || Object.keys(buildOccurrencePatch(built)).some((k) => k !== 'participants')) sentExtra = true;
        return built;
      }, true, target.targetAccountId);
    } catch (error) {
      if (!isBareRefusal(error) || !sentExtra) throw error;
      if (syntheticIdRejected.has(client)) {
        const minimal = buildMinimalOverridePatch(occurrence, { participants: patch.participants });
        if (!minimal || !occurrence.baseEventId) throw error;
        await updateBaseEvent(client, occurrence.baseEventId, minimal, true, target.targetAccountId);
      } else {
        await updateOccurrence(client, occurrence, target.realId, () => ({ participants: patch.participants }), true, target.targetAccountId);
      }
    }
    return;
  }
  try {
    await updateBrowserOccurrence(client, target, patch, true);
  } catch (error) {
    if (!isBareRefusal(error)) throw error;
    const minimal = buildMinimalOverridePatch(occurrence, { participants: patch.participants });
    if (!minimal) throw error;
    await updateBaseEvent(client, target.realId, minimal, true, target.targetAccountId);
  }
}

/**
 * Write a change to one occurrence the browser expanded as a recurrence
 * override on its base event (`target.realId`) - never as a change to the
 * base event itself, which would move or edit the whole series.
 */
export async function updateBrowserOccurrence(
  client: IJMAPClient,
  target: MutationTarget,
  updates: Partial<CalendarEvent>,
  sendSchedulingMessages: boolean | undefined,
  asOrganizer?: boolean,
): Promise<void> {
  const occurrence = target.storeEvent!;
  const patch = buildFallbackOverridePatch(occurrence, withNewOverrideDetails(occurrence, updates, { seriesKeys: true, asOrganizer }));
  if (!patch) throw new Error('Cannot resolve the occurrence to override');
  await updateBaseEvent(client, target.realId, patch, sendSchedulingMessages, target.targetAccountId);
}

/**
 * Whether a change to one occurrence goes out in two steps
 * (updateNewOverrideForEveryone): the user organizes the event and sends the
 * change to its attendees, the change gives the occurrence its own
 * override, and an attendee who has answered stays in it.
 */
export function reachesOnlyUnanswered(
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
 * Change one occurrence that has no override yet so that the change reaches
 * every attendee who has not declined. Stalwart sends an occurrence that
 * gets its own override, like a new event, only to attendees who have not
 * answered (PARTSTAT absent or NEEDS-ACTION), and a change to an existing
 * override to everyone who has not declined (groupware scheduling,
 * send_invite_messages and send_update_messages). A first
 * change that kept the answers - a new title, another room - reached none of
 * the attendees who had answered. So the occurrence first gets its override
 * as it is, without scheduling messages, and the change then goes out as a
 * change of that override. Should the second write fail, the first leaves
 * an override identical to the occurrence.
 */
export async function updateNewOverrideForEveryone(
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
    // Written through the synthetic id, which the override keeps: change it
    // there too, now as a change of an existing override.
    if (!syntheticIdRejected.has(client)) {
      await updateOccurrence(
        client, occurrence, target.realId,
        (options) => (options.seriesKeys ? withNewOverrideDetails(occurrence, updates, options) : updates),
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
export async function destroyBrowserOccurrence(
  client: IJMAPClient,
  target: MutationTarget,
  sendSchedulingMessages: boolean | undefined,
): Promise<void> {
  const patch = buildFallbackExcludePatch(target.storeEvent!);
  if (!patch) throw new Error('Cannot resolve the occurrence to exclude');
  await client.updateCalendarEvent(target.realId, patch, sendSchedulingMessages, target.targetAccountId);
}
