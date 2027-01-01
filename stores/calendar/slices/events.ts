import type { IJMAPClient } from '@/lib/jmap/client-interface';
import type { Calendar, CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';
import { debug } from '@/lib/debug';
import { endInstant } from '@/lib/calendar-zoned-time';
import { eventStartInstant } from '@/lib/calendar-event-time';
import { sanitizeOutgoingCalendarEventData, normalizeCalendarEventLike } from '@/lib/calendar-event-normalization';
import { assertEventMovableAcrossAccounts, CalendarMoveError, moveCalendarObjectAcrossAccounts } from '@/lib/jmap/calendar-move';
import { isServerRecurrenceInstance } from '@/lib/recurrence-instances';
import { serverKey, useOfflineStore } from '@/lib/offline/state';
import { noteCalendarAccountChanged } from '@/lib/offline/offline-mode';
import { currentStoreEpoch } from '@/lib/store-epoch';
import { useAuthStore } from '@/stores/auth-store';
import { notifyCalendarMoved } from '@/stores/calendar/slices/event-range';
import { SchedulingDeniedError } from '@/lib/jmap/scheduling-error';
import { participantLimitOf } from '@/lib/calendar-participants';
import { baseEventStoreId, withNewOverrideDetails } from '@/lib/recurrence-instances';
import type { EventUpdateOptions } from '@/lib/recurrence-scope-edit';
import { calendarHooks } from '@/lib/plugin-hooks';
import { eventToView } from '@/lib/plugin-projection';
import { isPartialCalendarEvent } from '@/lib/plugin-calendar-hooks';
import { sentByPatchValue } from '@/lib/calendar-delegate';
import type { CalendarStoreSet, CalendarStore } from '@/stores/calendar/types';
import { resolveAccountClient } from '@/lib/cross-account-ids';
import { OtherAccountCalendarError, isInOtherAccount, mapServerEventToStoreEvent, splitStoreId } from '@/stores/calendar/routing';
import {
  type MutationTarget,
  resolveMutationTarget,
  withInstanceTimeZone,
  hasExpandedOccurrencesOf,
  updateBaseEvent,
  updateOccurrence,
  stopSeriesDefaultAlerts,
  destroyOccurrence,
  withAnswer,
  rsvpOccurrence,
  updateBrowserOccurrence,
  reachesOnlyUnanswered,
  updateNewOverrideForEveryone,
  destroyBrowserOccurrence,
} from '@/stores/calendar/occurrences';
import { refetchAfterOccurrenceMutation } from '@/stores/calendar/slices/event-range';
import { pointerToken } from '@/lib/jmap/patch-pointer';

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

function prepareNewEvent(event: Partial<CalendarEvent>, calendars: Calendar[]) {
  // Resolve shared calendar context from calendarIds. Also pin the
  // local account from the calendar so we route through that
  // server's client when in multi-account Pro mode.
  let targetAccountId = event.accountId;
  let localAccountId = event.localAccountId;
  const cleanEvent = sanitizeOutgoingCalendarEventData({ ...event });
  if (event.calendarIds) {
    const remapped: Record<string, boolean> = {};
    for (const calId of Object.keys(event.calendarIds)) {
      const cal = calendars.find(c => c.id === calId);
      if (cal?.localAccountId) localAccountId = cal.localAccountId;
      if (cal?.isShared && cal.originalId) targetAccountId = cal.accountId;
      remapped[cal?.originalId || calId] = true;
    }
    cleanEvent.calendarIds = remapped;
  }
  if (event.originalCalendarIds) {
    cleanEvent.calendarIds = event.originalCalendarIds;
  }
  return { cleanEvent, localAccountId, targetAccountId };
}

function projectEventUpdate(e: CalendarEvent, localUpdates: Partial<CalendarEvent>): CalendarEvent {
  const merged = { ...e, ...localUpdates };
  // When start changes, shift utcStart/utcEnd by the same delta so the
  // event renders at the new position immediately (optimistic update).
  // In another zone the clock times say nothing about the distance: the
  // new start is read in its own zone.
  const zoneChanged = localUpdates.timeZone !== undefined && localUpdates.timeZone !== e.timeZone;
  const rezonedStart = zoneChanged && e.utcStart ? eventStartInstant({ ...merged, utcStart: undefined }) : null;
  if (rezonedStart) {
    merged.utcStart = rezonedStart.toISOString();
    merged.utcEnd = endInstant(rezonedStart, merged.duration, merged.timeZone).toISOString();
  } else if (localUpdates.start && e.start && e.utcStart) {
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
    merged.utcEnd = endInstant(new Date(merged.utcStart), localUpdates.duration, merged.timeZone).toISOString();
  }
  return merged;
}

function prepareEventUpdate(storeEvent: CalendarEvent | undefined, updates: Partial<CalendarEvent>, calendars: Calendar[]) {
  // Remap namespaced calendarIds back to original IDs
  const cleanUpdates = sanitizeOutgoingCalendarEventData(withInstanceTimeZone(storeEvent, { ...updates }));
  // The store id each raw id came from. Raw ids repeat across accounts
  // (every Stalwart account's default calendar is "b"), so the store
  // keeps its own ids, not the raw ones (#1970).
  const storeCalendarIds = new Map<string, string>();
  if (cleanUpdates.calendarIds) {
    const remapped: Record<string, boolean> = {};
    for (const [calId, v] of Object.entries(cleanUpdates.calendarIds)) {
      const cal = calendars.find(c => c.id === calId);
      const rawId = cal?.originalId || splitStoreId(calId).rawId;
      remapped[rawId] = v;
      storeCalendarIds.set(rawId, calId);
    }
    cleanUpdates.calendarIds = remapped;
  }
  return { cleanUpdates, storeCalendarIds };
}

async function writeEventUpdate(
  client: IJMAPClient, target: MutationTarget, id: string, cleanUpdates: Partial<CalendarEvent>,
  sendSchedulingMessages?: boolean, options?: EventUpdateOptions,
) {
  const { storeEvent, realId, targetAccountId } = target;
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
        (overrideOptions) => withNewOverrideDetails(storeEvent, serverUpdates, { ...overrideOptions, asOrganizer: options?.asOrganizer }),
        sendSchedulingMessages, targetAccountId,
      );
    }
  } else if (target.isBrowserOccurrence) {
    if (stopsDefaultAlerts) await stopSeriesDefaultAlerts(client, realId, targetAccountId);
    if (inTwoSteps) {
      await updateNewOverrideForEveryone(client, target, serverUpdates, sendSchedulingMessages);
    } else {
      await updateBrowserOccurrence(client, target, serverUpdates, sendSchedulingMessages, options?.asOrganizer);
    }
  } else {
    await updateBaseEvent(
      client, realId, serverUpdates, sendSchedulingMessages, targetAccountId,
      options?.keepSequence ? { keepSequence: true } : undefined,
    );
  }
  return localUpdates;
}

export function createEventsSlice(set: CalendarStoreSet, get: () => CalendarStore): Pick<CalendarStore,
  'createEvent' | 'updateEvent' | 'moveEventToAccount' | 'rsvpEvent' | 'deleteEvent'
> {
  return {
    createEvent: async (client, event, sendSchedulingMessages) => {
      if (!(await calendarHooks.onBeforeEventCreate.intercept(eventToView({ id: '', ...event } as CalendarEvent)))) {
        return null;
      }
      set({ error: null });
      try {
        const { cleanEvent, localAccountId, targetAccountId } = prepareNewEvent(event, get().calendars);
        client = resolveAccountClient(client, localAccountId);
        debug.log('calendar', 'Calendar createEvent request', {
          event: getStoreEventDebugSnapshot(cleanEvent),
          sendSchedulingMessages,
          targetAccountId,
          requestedCalendarIds: event.calendarIds,
          serverCalendarIds: cleanEvent.calendarIds,
          currentDateRange: get().dateRange,
          selectedCalendarIds: get().selectedCalendarIds,
        });
        // A plugin may encrypt the server copy and keep the local one readable.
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

        debug.log('calendar', 'Calendar createEvent response', {
          created: getStoreEventDebugSnapshot(created),
          mappedCreated: getStoreEventDebugSnapshot(mappedCreated),
        });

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
        const isShared = storeEvent
          ? !!storeEvent.isShared
          : (get().events.find(e => baseEventStoreId(e) === id)?.isShared ?? !!splitStoreId(id).accountId);
        if (isInOtherAccount(
          { accountId: targetAccountId, localAccountId: target.localAccountId, isShared },
          updates.calendarIds,
          get().calendars,
          get().accountClientsActiveId,
        )) {
          throw new OtherAccountCalendarError();
        }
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
        const { cleanUpdates, storeCalendarIds } = prepareEventUpdate(storeEvent, updates, get().calendars);
        let localUpdates = await writeEventUpdate(client, target, id, cleanUpdates, sendSchedulingMessages, options);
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
            updatedEvent = projectEventUpdate(e, localUpdates);
            return updatedEvent;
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

    moveEventToAccount: async (client, event, destCalendarId, options = {}): Promise<CalendarEvent | null> => {
      // Capture epoch, auth client, and calendars BEFORE the first await so a
      // login switch or sign-out while the move runs never writes into the new
      // account's store, while letting the server-side move finish cleanly.
      const startEpoch = currentStoreEpoch();
      const startAuthClient = useAuthStore.getState().client;
      const isSameSession = () => currentStoreEpoch() === startEpoch && useAuthStore.getState().client === startAuthClient;
      const startCalendars = get().calendars;
      const isSubscriptionCalendar = get().isSubscriptionCalendar;
      const userEmails = options.userEmails ?? [];

      set({ error: null });

      let sourceClient: IJMAPClient | null = null;
      let destClient: IJMAPClient | null = null;
      let sourceAccountId = '';
      let destAccountId = '';

      const refreshBothAccounts = async () => {
        if (sourceClient && sourceAccountId) noteCalendarAccountChanged(sourceClient, sourceAccountId);
        if (destClient && destAccountId) noteCalendarAccountChanged(destClient, destAccountId);
        const affected = [sourceAccountId, destAccountId].filter(Boolean);
        if (affected.length > 0) notifyCalendarMoved(affected);
        if (!isSameSession()) return;
        const { dateRange, accountClients } = get();
        if (dateRange) {
          if (accountClients && accountClients.length > 0) {
            await get().fetchAllAccountsEvents(accountClients, dateRange.start, dateRange.end, { silent: true }).catch(() => {});
          } else if (affected.length > 0) {
            await get().fetchEvents(client, dateRange.start, dateRange.end, { silent: true, accountIds: affected }).catch(() => {});
          }
        } else {
          if (destAccountId) await refetchAfterOccurrenceMutation(destAccountId).catch(() => {});
          if (sourceAccountId && sourceAccountId !== destAccountId && !accountClients) {
            await refetchAfterOccurrenceMutation(sourceAccountId).catch(() => {});
          }
        }
      };

      try {
        assertEventMovableAcrossAccounts(event, {
          calendars: startCalendars,
          isSubscriptionCalendar,
          userEmails,
          destCalendarId,
          scope: options.scope,
        });

        const destCal = startCalendars.find((c) => c.id === destCalendarId);
        if (!destCal) throw new CalendarMoveError('readonly');
        const sourceCalId = Object.keys(event.calendarIds ?? {}).find((id) => event.calendarIds?.[id]);
        const sourceCal = sourceCalId ? startCalendars.find((c) => c.id === sourceCalId) ?? null : null;

        sourceClient = resolveAccountClient(client, event.localAccountId);
        destClient = resolveAccountClient(client, destCal.localAccountId);

        // Refuse immediately while offline or when either server is known down.
        const offline = useOfflineStore.getState();
        const serverDown = (c: IJMAPClient) => {
          const url = c.getServerUrl?.();
          return Boolean(url && offline.downServers.includes(serverKey(url)));
        };
        if (
          offline.browserOffline
          || offline.startedOffline
          || sourceClient.isOfflineOnly?.()
          || destClient.isOfflineOnly?.()
          || serverDown(sourceClient)
          || serverDown(destClient)
        ) {
          throw new CalendarMoveError('offline');
        }

        const sourceStoreBaseId = baseEventStoreId(event) ?? event.id;
        const sourceParts = splitStoreId(sourceStoreBaseId);
        const sourceRawId = isServerRecurrenceInstance(event) && event.baseEventId
          ? event.baseEventId
          : (event.originalId && !event.recurrenceId ? event.originalId : sourceParts.rawId);
        sourceAccountId = event.accountId || sourceParts.accountId || sourceClient.getCalendarsAccountId();

        const destParts = splitStoreId(destCal.id);
        const destRawCalId = destCal.originalId || destParts.rawId;
        destAccountId = destCal.accountId || destParts.accountId || destClient.getCalendarsAccountId();

        // Plugin intercept hooks for both create (destination) and delete (source) before any write.
        const plannedEvent: CalendarEvent = {
          ...event,
          id: '',
          calendarIds: { [destCalendarId]: true },
        };
        if (!(await calendarHooks.onBeforeEventCreate.intercept(eventToView(plannedEvent)))) return null;
        if (!(await calendarHooks.onBeforeEventDelete.intercept({ eventId: sourceStoreBaseId, title: event.title || '' }))) return null;

        debug.log('calendar', 'Calendar moveEventToAccount', {
          sourceStoreBaseId,
          sourceRawId,
          sourceAccountId,
          sourceLogin: event.localAccountId ?? null,
          destCalendarId,
          destRawCalId,
          destAccountId,
          destLogin: destCal.localAccountId ?? null,
          uid: event.uid,
        });

        const result = await moveCalendarObjectAcrossAccounts(
          { client: sourceClient, accountId: sourceAccountId, id: sourceRawId },
          { client: destClient, accountId: destAccountId, calendarId: destRawCalId },
          {
            kind: 'event',
            userEmails,
            sourceCalendar: sourceCal,
            destCalendar: destCal,
          },
        );

        // When a lost /set response was recovered by UID or retry, hooks.record
        // never saw the response: tell the kept offline copy for both accounts.
        if (result.recoveredByUid) {
          noteCalendarAccountChanged(sourceClient, sourceAccountId);
          noteCalendarAccountChanged(destClient, destAccountId);
        }
        notifyCalendarMoved([sourceAccountId, destAccountId]);

        const created = normalizeCalendarEventLike(result.createdObject as unknown as CalendarEvent, 'server');
        const destLoginCalendars = destCal.localAccountId
          ? startCalendars.filter((c) => c.localAccountId === destCal.localAccountId)
          : startCalendars;
        const mappedCreated = mapServerEventToStoreEvent(created, destLoginCalendars, destAccountId);

        // Never write into a different login's store after an account switch or sign-out.
        if (isSameSession()) {
          const hadOccurrences = (event.recurrenceRules?.length ?? 0) > 0
            || (mappedCreated.recurrenceRules?.length ?? 0) > 0
            || event.recurrenceId != null
            || get().events.some((e) => e.id !== event.id && baseEventStoreId(e) === sourceStoreBaseId);

          set((state) => ({
            events: [
              ...state.events.filter((e) => e.id !== event.id && e.id !== sourceStoreBaseId && baseEventStoreId(e) !== sourceStoreBaseId),
              mappedCreated,
            ],
            selectedEventId: state.selectedEventId === event.id || state.selectedEventId === sourceStoreBaseId
              ? mappedCreated.id
              : state.selectedEventId,
          }));

          if (hadOccurrences) {
            await refetchAfterOccurrenceMutation(destAccountId);
            if (sourceAccountId !== destAccountId && !get().accountClients) {
              await refetchAfterOccurrenceMutation(sourceAccountId);
            }
          }
        }

        void calendarHooks.onAfterEventCreate.emit(eventToView(mappedCreated));
        void calendarHooks.onAfterEventDelete.emit({ eventId: sourceStoreBaseId, title: event.title || '' });
        return mappedCreated;
      } catch (error) {
        if (
          error instanceof CalendarMoveError
          && (error.code === 'both_exist' || error.code === 'create_uncertain' || error.code === 'delete_uncertain')
        ) {
          void refreshBothAccounts();
        }
        debug.error('Failed to move event to another account:', error);
        throw error;
      }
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
          const escapedId = pointerToken(participantId);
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
        // Whoever asked for it says why the organizer can't be told.
        if (!(error instanceof SchedulingDeniedError)) set({ error: 'Failed to update RSVP' });
        throw error;
      }
      return true;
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
        // The caller can offer to delete it without telling the others.
        if (!(error instanceof SchedulingDeniedError)) set({ error: 'Failed to delete event' });
        throw error;
      }
      return true;
    },
  };
}
