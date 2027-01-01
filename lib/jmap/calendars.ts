/**
 * Calendars, events, tasks, event notifications and participant identities
 * in the Bulwark layer: shared calendar accounts merged into one view,
 * recurrence expansion, the synthetic-id and time-zone probes, and the
 * CalDAV fallback for creating a calendar with a component set.
 */
import { invoke, sendBatch, call, type Call } from "./core/batch";
import { confirmDismissal } from "./core";
import { generateUUID } from '@/lib/uuid';
import type { CalendarParticipantIdentity, CalendarEventNotification, Calendar, CalendarComponentType, CalendarEvent, CalendarEventFilter, CalendarTask, CreateCalendarOptions, GuestAnswerReport, InvitationTakeOver, JmapTaskICalendar } from "./types";
import { taskSortOrderPatch } from "@/lib/task-order";
import type { CalendarEventUpdateOptions, CalendarQueryOptions } from "./client-interface";
import { batched } from "./core/request-limits";
import { debug } from "@/lib/debug";
import { normalizeCalendarEventLike } from "@/lib/calendar-event-normalization";
import { writeParticipantRoles } from "@/lib/calendar-participant-roles";
import { parseDurationSeconds } from "@/lib/calendar-duration";
import { SYNTHETIC_ID_PROBE, RECURRENCE_BASE_PROPERTIES, hydrateRecurrenceInstances, isServerRecurrenceInstance } from "@/lib/recurrence-instances";
import { isTaskLikeObject, type ScannedCalendarObject } from "@/lib/calendar-component-detection";
import { DEFAULT_CALENDAR_COMPONENTS, mkCalendarCollection, newCalendarCollectionName, fetchCalendarCollectionComponents, davComponentsFor } from "@/lib/webdav/calendar-collection";
import { getAccountSlotHeadersFor } from "@/lib/auth/active-account-slot";
import { SchedulingDeniedError } from "./scheduling-error";
import { withoutGuestComments } from "./guest-comments";
import { canGoOnWithoutTelling, noteNotTold, tellingReason } from "./not-told";
import { refusesSentBy, withBareSentBy } from "./sent-by";
import { jmapError, type JmapErrorInfo, jmapErrorType, jmapSetError } from "./core/errors";
import { deniesAccountAccess, isAccountAccessDenial } from "./partial-accounts";
import type { ClientHost } from "./client-host";
import { scopedId, scopedKeys, splitScopedId } from "./scoped-ids";
import { CALENDAR_PRESETS } from "./share-rights";
import { CALENDARS_CAPABILITY, INVITATION_UPDATES_CAPABILITY, type JmapResponse, type JmapResult } from "./core/protocol";
import { answerAt, methodErrorOf, methodResult, resultOf } from "./core/calls";
import { moveLocalDateTime, toLocalDateTime } from "@/lib/timezone";
import { filterForServer } from "./word-starts";
import { EXPANDED_CHUNK_SLACK, LIMITED_CHUNKS_PER_REQUEST, MAX_EXPANDED_CHUNKS, type QueryRange, type RangeChunk, chunkRange, isExpansionFilterError, isOccurrenceLimitError, isTimeZoneRefusal, isTimeZoneRefusalError, localDateTimeOf, rangeOf, splitRefusedChunk, wallClockSeconds } from "./calendar-query-range";
import { CALENDAR_EVENT_IDENTITY_PROPERTIES, CALENDAR_EVENT_PROPERTIES, CALENDAR_PROPERTIES, CALENDAR_SETTABLE_PROPERTIES, CALENDAR_TASK_PROPERTIES, OVERRIDE_PROPERTIES, TASK_MARK_PROPERTIES, buildInCalendarFilter, cleanRecurrenceRules, completeBareTaskDates, getUserTimeZone, isTaskObject, normalizeCalendarTask, prepareTaskDates } from "./calendar-wire";
import { markServerRefusal } from "./calendar-move-error";
import type { IJMAPClient } from "./client-interface";
import { isAbort } from "@/lib/error-message";

/** What Calendar/get can't say about a calendar: whether it holds only tasks, refuses events, or refuses tasks. */
function taskFlags(
  tasksOnly: Map<string, boolean>,
  refusesTasks: Set<string>,
  id: string,
): Pick<Calendar, 'isTasksOnly' | 'refusesEvents' | 'refusesTasks'> {
  return {
    isTasksOnly: tasksOnly.has(id),
    ...(tasksOnly.get(id) ? { refusesEvents: true } : {}),
    ...(refusesTasks.has(id) ? { refusesTasks: true } : {}),
  };
}

/**
 * Marks a batch task-update failure where the server had already accepted one
 * or more updates (in this batch or an earlier chunk), so callers re-read from
 * the server instead of rolling every task back locally.
 */
export function markPartialTaskUpdateError(error: unknown): Error {
  const err = error instanceof Error ? error : new Error(String(error));
  (err as Error & { partialUpdate?: boolean }).partialUpdate = true;
  return err;
}

export function isPartialTaskUpdateError(error: unknown): boolean {
  return error instanceof Error && (error as Error & { partialUpdate?: boolean }).partialUpdate === true;
}

export class CalendarSteps {
  constructor(private readonly c: ClientHost) {}

  #getCalendarCapableAccountIds(): string[] {
    return this.c.capableAccountIds(CALENDARS_CAPABILITY, this.c.api.getCalendarsAccountId());
  }
  // ── CalendarEventNotification (draft-ietf-jmap-calendars §7) ───

  /**
   * Pending event notifications (invitations, updates, cancellations made by
   * other participants), oldest first. `event` is requested for the title
   * only; the default property set omits it.
   *
   * Those of shared accounts come along: the server keeps them for everyone
   * who is subscribed to the calendar, and each person dismisses their own
   * (Stalwart from 1.0). Their ids are scoped to the account.
   */
  async getCalendarEventNotifications(): Promise<CalendarEventNotification[]> {
    if (!this.c.api.supportsCalendars()) return [];
    const primaryId = this.c.api.getCalendarsAccountId();
    const accountIds = this.#getCalendarCapableAccountIds().filter((id) =>
      !(this.eventNotificationsDenied.has(id) || (id !== primaryId && this.calendarAccessDenied.has(id))));
    const perAccount = await this.#acrossAccounts(accountIds, async (accountId) => {
      try {
        const notifications = await this.#accountEventNotifications(accountId);
        if (accountId === primaryId) return notifications;
        return notifications.map((n): CalendarEventNotification => ({
          ...n,
          id: scopedId(accountId, n.id),
          accountId,
          accountName: this.c.accounts[accountId]?.name || accountId,
          isShared: true,
        }));
      } catch (error) {
        // Stalwart 0.16 answers members of the account only, and a role may
        // refuse notifications on the primary account while shared accounts allow them.
        if (deniesAccountAccess(error)) {
          this.eventNotificationsDenied.add(accountId);
          return [];
        }
        if (accountId === primaryId) throw error;
        console.error(`Failed to load calendar event notifications for account ${accountId}:`, error);
        return [];
      }
    });
    return perAccount.flat();
  }
  // Shared accounts that refuse their event notifications. Apart from
  // calendarAccessDenied: the calendars themselves may well be readable.
  private eventNotificationsDenied = new Set<string>();
  async #accountEventNotifications(accountId: string): Promise<CalendarEventNotification[]> {
    // A page at a time: unacknowledged notifications pile up, and a /get of
    // more ids than maxObjectsInGet fails as a whole, so none would ever be
    // shown and acknowledged again.
    // Capped as listPrincipals is, so a server ignoring `position` cannot
    // keep the loop going.
    const MAX_NOTIFICATIONS = 20000;
    const limit = this.c.api.getMaxObjectsInGet();
    const canChain = this.c.api.getMaxCallsInRequest() >= 2;
    const notifProps = ["id", "created", "changedBy", "comment", "type", "calendarEventId", "isDraft", "event"];
    const notifications: CalendarEventNotification[] = [];
    for (let position = 0; position < MAX_NOTIFICATIONS; position += limit) {
      let ids: string[];
      let list: CalendarEventNotification[];
      if (canChain) {
        const response = await sendBatch(this.c.transport, [
          call("CalendarEventNotification/query", {
            accountId,
            sort: [{ property: "created", isAscending: true }],
            position,
            limit,
          }),
          call("CalendarEventNotification/get", {
            accountId,
            "#ids": { resultOf: "0", name: "CalendarEventNotification/query", path: "/ids" },
            properties: notifProps,
          }, "1"),
        ], this.c.calendarUsing());
        const queryResp = response.methodResponses?.find((r) => r[0] === "CalendarEventNotification/query");
        const getResp = response.methodResponses?.find((r) => r[0] === "CalendarEventNotification/get");
        if (!queryResp || !getResp) {
          const error = response.methodResponses?.find((r) => r[0] === "error")?.[1] as { type?: string; description?: string } | undefined;
          throw jmapError(error?.description || "Failed to load calendar event notifications", error);
        }
        ids = (queryResp[1] as { ids?: string[] }).ids ?? [];
        list = (getResp[1] as { list?: CalendarEventNotification[] }).list ?? [];
      } else {
        const queryResp = await invoke(this.c.transport,
          call("CalendarEventNotification/query", {
            accountId,
            sort: [{ property: "created", isAscending: true }],
            position,
            limit,
          }),
          { onError: 'throw', message: "Failed to load calendar event notifications", serverReason: 'description', jmap: true },
          this.c.calendarUsing(),
        );
        ids = (queryResp.ids ?? []) as string[];
        if (ids.length === 0) return notifications;
        const getResp = await invoke(this.c.transport,
          call("CalendarEventNotification/get", { accountId, ids, properties: notifProps }),
          { onError: 'throw', message: "Failed to load calendar event notifications", serverReason: 'description', jmap: true },
          this.c.calendarUsing(),
        );
        list = (getResp.list ?? []) as CalendarEventNotification[];
      }
      notifications.push(...list);
      if (ids.length < limit) return notifications;
    }
    return notifications;
  }
  /**
   * Acknowledges (destroys) event notifications that have been shown, each in
   * the account its id is scoped to. When one account fails the others are
   * still done, and the first error is thrown at the end.
   */
  async destroyCalendarEventNotifications(ids: string[]): Promise<void> {
    if (ids.length === 0 || !this.c.api.supportsCalendars()) return;
    const byAccount = new Map<string, string[]>();
    for (const scoped of ids) {
      const { accountId, id } = this.#splitCalendarObjectId(scoped);
      byAccount.set(accountId, [...(byAccount.get(accountId) ?? []), id]);
    }
    const errors: unknown[] = [];
    for (const [accountId, accountIds] of byAccount) {
      try {
        for (const batch of batched(accountIds, this.c.api.getMaxObjectsInSet())) {
          const response = await sendBatch(this.c.transport, [
            call("CalendarEventNotification/set", { accountId, destroy: batch }),
          ], this.c.calendarUsing());
          confirmDismissal(response, "CalendarEventNotification", "Failed to dismiss calendar notifications", batch);
        }
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length) throw errors[0];
  }
  // ── ParticipantIdentity (draft-ietf-jmap-calendars §6) ─────────

  /**
   * The calendar addresses this user can organise events as, with the
   * server's default flagged. Empty when the server has no calendars.
   */
  async getParticipantIdentities(): Promise<CalendarParticipantIdentity[]> {
    if (!this.c.api.supportsCalendars()) return [];
    const accountId = this.c.api.getCalendarsAccountId();
    const result = await invoke(this.c.transport,
      call("ParticipantIdentity/get", { accountId }),
      { onError: 'throw', message: "Failed to load participant identities", serverReason: 'description' }, this.c.calendarUsing(),
    );
    return ((result as { list?: Array<Partial<CalendarParticipantIdentity> & { id: string }> }).list ?? []).map((i) => ({
      id: i.id,
      name: i.name ?? "",
      calendarAddress: i.calendarAddress ?? "",
      isDefault: i.isDefault === true,
    }));
  }
  /** Makes `id` the default identity (ParticipantIdentity/set onSuccessSetIsDefault). */
  async setDefaultParticipantIdentity(id: string): Promise<void> {
    await this.c.setDefaultIn("ParticipantIdentity/set", this.c.api.getCalendarsAccountId(), id, this.c.calendarUsing(), "Failed to set the default participant identity");
  }
  /**
   * Calendar/get for one account. The session's first one on the primary
   * calendar account also carries the synthetic-id probe (see
   * supportsSyntheticCalendarIds) and the time zone probe (see
   * calendarTimeZone), so the reads that follow need no round trip of their
   * own for them.
   */
  #requestCalendars(accountId: string, options?: { background?: boolean }): Promise<JmapResponse> {
    const methodCalls: Call[] = [
      call("Calendar/get", { accountId, properties: CALENDAR_PROPERTIES }),
    ];
    const maxCalls = this.c.api.getMaxCallsInRequest();
    const isPrimary = accountId === this.c.api.getCalendarsAccountId();
    const carriesProbe = !this.syntheticCalendarIdSupport && isPrimary && methodCalls.length < maxCalls;
    if (carriesProbe) methodCalls.push(this.#syntheticIdProbeCall(accountId));
    const timeZone = getUserTimeZone();
    const checksTimeZone = isPrimary && !!timeZone && timeZone !== 'UTC' && !this.timeZoneProbes.has(timeZone) && methodCalls.length < maxCalls;
    if (checksTimeZone) methodCalls.push(this.#timeZoneProbeCall(accountId, timeZone));
    const pending = sendBatch(this.c.transport, methodCalls, this.c.calendarUsing(), options?.background ? { background: true } : undefined);
    if (carriesProbe) this.#rememberSyntheticIdProbe(pending);
    if (checksTimeZone) this.#rememberTimeZoneProbe(timeZone, pending);
    return pending;
  }
  async getCalendars(): Promise<Calendar[]> {
    try {
      const accountId = this.c.api.getCalendarsAccountId();
      const response = await this.#requestCalendars(accountId);

      const calendarResult = resultOf(answerAt(response), "Calendar/get");
      if (calendarResult) {
        const calendars = (calendarResult.list || []) as Calendar[];
        const { tasksOnly, refusesTasks } = await this.#getCalendarComponentFlags(accountId, calendars);
        return calendars.map((cal) => ({ ...cal, ...taskFlags(tasksOnly, refusesTasks, cal.id) }));
      }
      return [];
    } catch (error) {
      console.error('Failed to get calendars:', error);
      return [];
    }
  }
  /**
   * Ids of the given calendars that hold only tasks and no events, so the event
   * calendar UI can hide them. Stalwart's Calendar/get exposes no
   * supported-component set over JMAP, so component support is checked over
   * CalDAV first (where an empty VTODO-only collection is recognized
   * immediately), and any other calendar is derived by inspecting objects.
   *
   * Each calendar is queried on its own with the singular `inCalendar`
   * condition, so a large event archive in one calendar no longer pushes the
   * scan past its cap for all the others. A calendar stops being scanned as
   * soon as one event turns up; one whose pages are all tasks is paged to the
   * end and only then marked. Queries are chunked by maxCallsInRequest and gets
   * by maxObjectsInGet. Past the per-calendar cap, on a failed query or on any
   * error the calendar is left visible (fail open). Empty calendars stay
   * visible unless a CalDAV collection explicitly supports only VTODO; those
   * are the ones marked true, since they can't take an event either.
   */
  async #getCalendarComponentFlags(
    accountId: string,
    rawCalendarsOrIds: Array<{ id: string; name?: string }> | string[],
    cachedDavComponents?: Record<string, CalendarComponentType[]>,
    background = false,
  ): Promise<{ tasksOnly: Map<string, boolean>; refusesTasks: Set<string> }> {
    const rawCalendarIds = rawCalendarsOrIds.map((c) => (typeof c === 'string' ? c : c.id));
    if (rawCalendarIds.length === 0) return { tasksOnly: new Map(), refusesTasks: new Set() };

    const tasksOnly = new Map<string, boolean>();
    const refusesTasks = new Set<string>();
    const davVtodoOnly = new Set<string>();
    const calendarsToScan: string[] = [];

    try {
      const ownAccount = accountId === this.c.api.getCalendarsAccountId();
      const ownerName = ownAccount ? undefined : this.c.accounts[accountId]?.name;
      const davComponents = cachedDavComponents
        ?? (ownAccount || ownerName
          ? await fetchCalendarCollectionComponents(getAccountSlotHeadersFor(this.c.username, this.c.serverUrl))
          : {});
      const named = rawCalendarsOrIds.map((c) => (typeof c === 'string' ? { id: c } : { id: c.id, name: c.name }));
      for (const cal of named) {
        const id = cal.id;
        const comps = ownAccount
          ? davComponentsFor(cal, davComponents, named)
          : (ownerName ? davComponentsFor(cal, davComponents, named, ownerName) : undefined);
        if (comps && comps.includes('VTODO') && !comps.includes('VEVENT')) {
          if (ownAccount) {
            tasksOnly.set(id, true);
          } else {
            // Check whether this VTODO-only share holds events (e.g. Stalwart 1.3.2) before hiding it.
            davVtodoOnly.add(id);
            calendarsToScan.push(id);
          }
        } else if (comps && comps.includes('VEVENT') && !comps.includes('VTODO')) {
          refusesTasks.add(id);
        } else if (comps && comps.includes('VEVENT') && !ownAccount) {
          // CalDAV says this shared calendar takes events, so keep it an events calendar even while it holds only tasks.
          continue;
        } else {
          calendarsToScan.push(id);
        }
      }
    } catch {
      calendarsToScan.push(...rawCalendarIds);
    }

    if (calendarsToScan.length === 0) return { tasksOnly, refusesTasks };

    const QUERY_PAGE = 200;
    const MAX_SCAN_PER_CALENDAR = 5000; // safety bound; beyond this we fail open
    const PROPERTIES = ['id', '@type', 'due', 'progress', 'percentComplete', 'calendarIds'];
    const timeZone = await this.#calendarTimeZone();
    const maxCalls = Math.max(1, this.c.api.getMaxCallsInRequest());
    const maxGet = Math.max(1, this.c.api.getMaxObjectsInGet());
    const position = new Map<string, number>();
    let pending = Array.from(new Set(calendarsToScan)); // calendars with no event seen so far

    const scanTransport = background ? this.c.backgroundTransport : this.c.transport;
    const reqOpts = background ? { background: true } : undefined;
    try {
      while (pending.length > 0) {
        const pageIds = new Map<string, string[]>();
        const objectMap = new Map<string, ScannedCalendarObject>();
        const canChainGet = background && pending.length * 2 <= maxCalls;

        if (canChainGet) {
          const chainedCalls: Call[] = [];
          pending.forEach((calId, idx) => {
            chainedCalls.push(
              call("CalendarEvent/query", {
                accountId,
                filter: { inCalendar: calId },
                position: position.get(calId) ?? 0,
                limit: QUERY_PAGE,
                ...(timeZone ? { timeZone } : {}),
              }, `q_${idx}`),
              call("CalendarEvent/get", {
                accountId,
                "#ids": { resultOf: `q_${idx}`, name: "CalendarEvent/query", path: "/ids" },
                properties: PROPERTIES,
                ...(timeZone ? { timeZone } : {}),
              }, `g_${idx}`),
            );
          });
          const resp = await sendBatch(this.c.transport, chainedCalls, this.c.calendarUsing(), reqOpts);
          let allGetsMatched = true;
          pending.forEach((calId, idx) => {
            const qMatch = resp.methodResponses?.find((r) => r[2] === `q_${idx}`);
            const gMatch = resp.methodResponses?.find((r) => r[2] === `g_${idx}`);
            const ids = qMatch?.[0] === "CalendarEvent/query" ? ((qMatch[1] as { ids?: string[] })?.ids || []) : undefined;
            if (ids) pageIds.set(calId, ids);
            if (gMatch?.[0] === "CalendarEvent/get") {
              for (const obj of ((gMatch[1] as { list?: ScannedCalendarObject[] } | undefined)?.list || [])) {
                if (typeof obj.id === 'string') objectMap.set(obj.id, obj);
              }
            } else if (ids && ids.length > 0) {
              allGetsMatched = false;
            }
          });
          if (!allGetsMatched) {
            const missingIds = Array.from(new Set(Array.from(pageIds.values()).flat())).filter((id) => !objectMap.has(id));
            for (let i = 0; i < missingIds.length; i += maxGet) {
              const scanned = await invoke(scanTransport,
                call("CalendarEvent/get", {
                  accountId, ids: missingIds.slice(i, i + maxGet), properties: PROPERTIES, ...(timeZone ? { timeZone } : {}),
                }),
                { onError: 'empty', empty: undefined }, this.c.calendarUsing(),
              );
              if (!scanned) return { tasksOnly: new Map(), refusesTasks };
              for (const obj of scanned.list || []) {
                if (obj.id) objectMap.set(obj.id, obj);
              }
            }
          }
        } else {
          for (let i = 0; i < pending.length; i += maxCalls) {
            const chunk = pending.slice(i, i + maxCalls);
            const queryCalls: Call[] = chunk.map((calId, idx) => call("CalendarEvent/query",
              {
                accountId,
                filter: { inCalendar: calId },
                position: position.get(calId) ?? 0,
                limit: QUERY_PAGE,
                ...(timeZone ? { timeZone } : {}),
              }, `q_${idx}`));
            const qResp = await sendBatch(this.c.transport, queryCalls, this.c.calendarUsing(), reqOpts);
            chunk.forEach((calId, idx) => {
              const match = qResp.methodResponses?.find((r) => r[2] === `q_${idx}`);
              // A failed query leaves this calendar out, so it stays visible.
              if (match?.[0] === "CalendarEvent/query") pageIds.set(calId, match[1]?.ids || []);
            });
          }

          const allIds = Array.from(new Set(Array.from(pageIds.values()).flat()));
          for (let i = 0; i < allIds.length; i += maxGet) {
            const scanned = await invoke(scanTransport,
              call("CalendarEvent/get", {
                accountId, ids: allIds.slice(i, i + maxGet), properties: PROPERTIES, ...(timeZone ? { timeZone } : {}),
              }),
              { onError: 'empty', empty: undefined }, this.c.calendarUsing(),
            );
            if (!scanned) return { tasksOnly: new Map(), refusesTasks }; // fail open
            for (const obj of scanned.list || []) {
              if (obj.id) objectMap.set(obj.id, obj);
            }
          }
        }

        const next: string[] = [];
        for (const [calId, ids] of pageIds) {
          const start = position.get(calId) ?? 0;
          const strictTasksOnly = davVtodoOnly.has(calId);
          if (ids.length === 0) {
            // End of the calendar. Mark it if earlier pages held tasks, or CalDAV said VTODO-only and it is empty.
            if (start > 0 || strictTasksOnly) tasksOnly.set(calId, strictTasksOnly);
            continue;
          }
          const calObjects = ids.map((id) => objectMap.get(id)).filter(Boolean) as ScannedCalendarObject[];
          if (calObjects.length === 0) continue;
          if (calObjects.some((obj) => !isTaskLikeObject(obj))) continue; // holds an event
          if (ids.length < QUERY_PAGE) {
            tasksOnly.set(calId, strictTasksOnly);
            continue;
          }
          const nextPosition = start + ids.length;
          if (nextPosition >= MAX_SCAN_PER_CALENDAR) continue; // too many to check, keep it visible
          position.set(calId, nextPosition);
          next.push(calId);
        }
        pending = next;
      }

      return { tasksOnly, refusesTasks };
    } catch {
      return { tasksOnly: new Map(), refusesTasks }; // fail open
    }
  }
  async getAllCalendars(): Promise<Calendar[]> {
    try {
      return (await this.getAllCalendarsWithFailures()).calendars;
    } catch (error) {
      console.error('Failed to fetch all calendars:', error);
      return [];
    }
  }
  /**
   * getAllCalendars() for callers that reconcile state against the list: a
   * failure on the primary account throws instead of yielding a list without
   * its calendars, and shared accounts that could not be loaded are named in
   * `failedAccountIds`. Read as "no calendars", a failed fetch dropped every
   * calendar from the persisted selection.
   */
  async getAllCalendarsWithFailures(options?: { background?: boolean }): Promise<{ calendars: Calendar[]; failedAccountIds: string[] }> {
    const primaryId = this.c.api.getCalendarsAccountId();
    const accountIds = this.#getCalendarCapableAccountIds()
      .filter((accountId) => accountId === primaryId || !this.calendarAccessDenied.has(accountId));

    let davComponentsPromise: Promise<Record<string, CalendarComponentType[]>> | undefined;

    // Per account: its calendars, or null when a shared account failed.
    const perAccount = await this.#acrossAccounts(accountIds, async (accountId): Promise<Calendar[] | null> => {
      const isPrimary = accountId === primaryId;
      const account = this.c.accounts[accountId];

      try {
        const calendarsPromise = this.#requestCalendars(accountId, options);
        davComponentsPromise ??= fetchCalendarCollectionComponents(
          getAccountSlotHeadersFor(this.c.username, this.c.serverUrl),
        );
        const response = await calendarsPromise;
        const result = resultOf(answerAt(response), "Calendar/get");

        if (!result) {
          const error = answerAt(response)?.[1];
          // Shared accounts are probed on suspicion (see
          // getCalendarCapableAccountIds); one that grants no calendar access
          // has no calendars to lose.
          if (!isPrimary && isAccountAccessDenial(error?.type)) return [];
          throw new Error(error?.description || error?.type || "Calendar/get failed");
        }

        const rawCalendars = (result.list || []) as Calendar[];
        const cachedDavComponents = await davComponentsPromise;
        const { tasksOnly, refusesTasks } = await this.#getCalendarComponentFlags(accountId, rawCalendars, cachedDavComponents, options?.background);
        return rawCalendars.map((cal) => ({
          ...cal,
          id: isPrimary ? cal.id : scopedId(accountId, cal.id),
          originalId: cal.id,
          accountId,
          accountName: account?.name || (isPrimary ? this.c.username : accountId),
          isShared: !isPrimary,
          ...taskFlags(tasksOnly, refusesTasks, cal.id),
        }));
      } catch (error) {
        if (isPrimary) throw error;
        console.error(`Failed to fetch calendars for account ${accountId}:`, error);
        return null;
      }
    });

    const calendars: Calendar[] = [];
    const failedAccountIds: string[] = [];
    perAccount.forEach((list, i) => {
      if (list) calendars.push(...list);
      else failedAccountIds.push(accountIds[i]);
    });
    return { calendars, failedAccountIds };
  }
  async createCalendar(calendar: Partial<Calendar>, targetAccountId?: string, options?: CreateCalendarOptions): Promise<Calendar> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    // Stalwart's Calendar/set cannot express the CalDAV
    // supported-calendar-component-set, and the server only accepts that
    // property while the collection is being created, so calendars in the
    // user's own account are made with MKCALENDAR through the WebDAV proxy and
    // finished off over JMAP. If that path is unavailable (older server, proxy
    // unreachable, shared account) we fall back to a plain Calendar/set, which
    // yields the previous "every component type" calendar (#760).
    if (accountId === this.c.api.getAccountId()) {
      const created = await this.#createCalendarViaCalDav(calendar, accountId, options?.components);
      if (created) return created;
    }

    const result = await invoke(this.c.transport,
      call("Calendar/set", {
        accountId,
        create: {
          "new-calendar": calendar
        }
      }),
      { onError: 'throw', message: "Failed to create calendar" }, this.c.calendarUsing(),
    );
    if (result.notCreated?.["new-calendar"]) {
      const error = result.notCreated["new-calendar"];
      throw new Error(error.description || "Failed to create calendar");
    }

    const createdId = result.created?.["new-calendar"]?.id;
    if (createdId) {
      // It exists from here on: when only reading it back fails, what was sent stands in for it.
      const created = await this.#getCalendarById(accountId, createdId).catch((error) => {
        debug.warn('calendar', 'Reading the new calendar back failed:', error);
        return null;
      });
      return created ?? { myRights: CALENDAR_PRESETS.manager, ...calendar, ...result.created?.["new-calendar"], id: createdId } as Calendar;
    }
    throw new Error("Failed to create calendar");
  }
  async #getCalendarById(accountId: string, calendarId: string): Promise<Calendar | null> {
    const calendarResult = await invoke(this.c.transport,
      call("Calendar/get", { accountId, ids: [calendarId], properties: CALENDAR_PROPERTIES }),
      { onError: 'empty', empty: undefined }, this.c.calendarUsing(),
    );
    return calendarResult?.list?.[0] ?? null;
  }
  async #listAccountCalendars(accountId: string, properties: readonly string[]): Promise<Calendar[]> {
    const calendarResult = await invoke(this.c.transport,
      call("Calendar/get", { accountId, ids: null, properties }),
      { onError: 'throw', message: "Failed to list calendars" }, this.c.calendarUsing(),
    );
    return (calendarResult.list || []) as Calendar[];
  }
  /**
   * MKCALENDAR the collection (pinning its component set), find the JMAP id
   * Stalwart gave it, then apply the remaining properties with Calendar/set.
   * Returns null when the CalDAV step is unavailable so the caller can fall
   * back to a JMAP-only create; throws if the collection was created but
   * could not be completed (a retry over JMAP would leave a duplicate).
   */
  async #createCalendarViaCalDav(
    calendar: Partial<Calendar>,
    accountId: string,
    components?: CalendarComponentType[],
  ): Promise<Calendar | null> {
    const displayName = typeof calendar.name === 'string' ? calendar.name.trim() : '';
    if (!displayName) return null;
    const componentSet = components && components.length > 0
      ? Array.from(new Set(components))
      : DEFAULT_CALENDAR_COMPONENTS;

    // The DAV response carries no JMAP id, so snapshot the ids beforehand and
    // pick out the newcomer afterwards.
    let before: Set<string>;
    try {
      before = new Set((await this.#listAccountCalendars(accountId, ["id"])).map((c) => c.id));
    } catch {
      return null;
    }

    let created: boolean;
    try {
      created = await mkCalendarCollection({
        collectionName: newCalendarCollectionName(),
        displayName,
        components: componentSet,
      });
    } catch (error) {
      debug.log('calendar', 'MKCALENDAR unavailable, falling back to Calendar/set', error);
      return null;
    }
    if (!created) return null;

    const fresh = (await this.#listAccountCalendars(accountId, CALENDAR_PROPERTIES)).filter((c) => !before.has(c.id));
    const found = fresh.find((c) => c.name === displayName) ?? fresh[0];
    if (!found) throw new Error("Calendar was created but could not be found");

    // The name went in with MKCALENDAR; colour, visibility etc. go over JMAP.
    const updates: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(calendar as Record<string, unknown>)) {
      if (key !== 'name' && value !== undefined && CALENDAR_SETTABLE_PROPERTIES.has(key)) {
        updates[key] = value;
      }
    }
    const componentFlags: Partial<Calendar> = !componentSet.includes('VTODO') ? { refusesTasks: true } : {};
    if (Object.keys(updates).length === 0) return { ...found, ...componentFlags };

    await this.updateCalendar(found.id, updates as Partial<Calendar>, accountId);
    const readBack = await this.#getCalendarById(accountId, found.id).catch(() => null);
    return { ...(readBack ?? { ...found, ...updates }), ...componentFlags } as Calendar;
  }
  async updateCalendar(calendarId: string, updates: Partial<Calendar>, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    // Stalwart rejects the whole update with invalidProperties if any key is
    // not settable (e.g. id, isDefault, myRights, or client-only fields), so
    // only forward the properties its Calendar/set actually accepts. Keys
    // containing '/' are JSON-pointer patches; keep those whose root segment
    // is settable (shareWith/..., defaultAlertsWithTime/...).
    const cleanUpdates: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(updates as Record<string, unknown>)) {
      const root = key.split('/', 1)[0];
      if (CALENDAR_SETTABLE_PROPERTIES.has(root)) {
        cleanUpdates[key] = value;
      }
    }

    const result = await invoke(this.c.transport,
      call("Calendar/set", {
        accountId,
        update: {
          [calendarId]: cleanUpdates
        }
      }),
      { onError: 'throw', message: "Failed to update calendar" }, this.c.calendarUsing(),
    );
    if (result.notUpdated?.[calendarId]) {
      const error = result.notUpdated[calendarId];
      throw new Error(error.description || "Failed to update calendar");
    }
  }
  /**
   * Mark a calendar as the account default. `isDefault` is read-only in
   * Stalwart's Calendar/set - the default is changed via the
   * `onSuccessSetIsDefault` request argument instead.
   */
  async setDefaultCalendar(calendarId: string, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    await this.c.setDefaultIn("Calendar/set", accountId, calendarId, this.c.calendarUsing(), "Failed to set default calendar");
  }
  async deleteCalendar(calendarId: string, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    const result = await invoke(this.c.transport,
      call("Calendar/set", {
        accountId,
        destroy: [calendarId],
        onDestroyRemoveEvents: true
      }),
      { onError: 'throw', message: "Failed to delete calendar" }, this.c.calendarUsing(),
    );
    if (result.notDestroyed?.[calendarId]) {
      const error = result.notDestroyed[calendarId];
      throw new Error(error.description || "Failed to delete calendar");
    }
  }
  /**
   * Every event of the account (or of `calendarIds`), with only the
   * identity properties (CALENDAR_EVENT_IDENTITY_PROPERTIES) filled in.
   */
  async getCalendarEvents(calendarIds?: string[], targetAccountId?: string): Promise<CalendarEvent[]> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    return this.#withCalendarTimeZone((timeZone) => this.#listCalendarEvents(accountId, calendarIds, timeZone));
  }
  /** The categories (keywords) the account's events have, each once (#1820). */
  async getCalendarEventKeywords(targetAccountId?: string): Promise<string[]> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const events = await this.#withCalendarTimeZone((timeZone) =>
      this.#listCalendarEvents(accountId, undefined, timeZone, [...CALENDAR_EVENT_IDENTITY_PROPERTIES, 'keywords']));
    const names = new Set<string>();
    for (const event of events) {
      for (const [name, on] of Object.entries(event.keywords ?? {})) if (on && name.trim()) names.add(name);
    }
    return [...names];
  }
  async #listCalendarEvents(
    accountId: string,
    calendarIds: string[] | undefined,
    timeZone: string | undefined,
    properties: readonly string[] = CALENDAR_EVENT_IDENTITY_PROPERTIES,
  ): Promise<CalendarEvent[]> {
    // Page through the query to collect ALL ids. Callers (import UID
    // deduplication, clear-calendar, subscription refresh) rely on this being
    // the complete list; a single capped query silently hid everything past
    // the first page in large accounts (#113: spurious "UID already exists"
    // import failures once an account holds >1000 events).
    const QUERY_PAGE = 1000;
    const MAX_IDS = 50000; // safety bound
    const ids: string[] = [];
    for (let position = 0; position < MAX_IDS;) {
      const queryArgs: Record<string, unknown> = { accountId, limit: QUERY_PAGE, position };
      if (timeZone) {
        queryArgs.timeZone = timeZone;
      }
      if (calendarIds && calendarIds.length > 0) {
        queryArgs.filter = buildInCalendarFilter(calendarIds);
      }

      const query = await invoke(this.c.transport,
        call("CalendarEvent/query", queryArgs),
        { onError: 'fail', what: 'CalendarEvent/query' }, this.c.calendarUsing(),
      );
      const pageIds: string[] = query.ids || [];
      ids.push(...pageIds);
      if (pageIds.length < QUERY_PAGE) break;
      position += pageIds.length;
    }

    if (ids.length === 0) return [];

    const allEvents = await this.#fetchCalendarEventsById(accountId, ids, properties, { timeZone });
    return (allEvents as unknown as CalendarEvent[])
      .filter((event) => !isTaskLikeObject(event as unknown as ScannedCalendarObject))
      .map((event) => normalizeCalendarEventLike(event, 'server'));
  }
  /**
   * CalendarEvent/get of `ids` in batches of maxObjectsInGet. With
   * `withOverrides`, each batch also asks for OVERRIDE_PROPERTIES in a second
   * call of the same request, and the overrides are merged in by id: Stalwart
   * 1.0 refuses `recurrenceOverrides` in the same get as `utcStart`/`utcEnd`.
   * A method error on either call fails the whole fetch.
   */
  async #fetchCalendarEventsById(
    accountId: string,
    ids: string[],
    properties: readonly string[],
    options: { withOverrides?: boolean; timeZone?: string } = {},
  ): Promise<Record<string, unknown>[]> {
    const { withOverrides = false, timeZone } = options;
    const objects: Record<string, unknown>[] = [];
    const canChain = !withOverrides || this.c.api.getMaxCallsInRequest() >= 2;
    for (const batch of batched(ids, this.c.api.getMaxObjectsInGet())) {
      const args = { accountId, ids: batch, ...(timeZone ? { timeZone } : {}) };
      const mainCall = call("CalendarEvent/get", { ...args, properties: [...properties] });
      const overrideCall = withOverrides
        ? call("CalendarEvent/get", { ...args, properties: [...OVERRIDE_PROPERTIES] }, canChain ? "1" : "0")
        : null;
      const response = await sendBatch(this.c.transport, overrideCall && canChain ? [mainCall, overrideCall] : [mainCall], this.c.calendarUsing());
      const list = (methodResult(response, "0", "CalendarEvent/get").list || []) as Record<string, unknown>[];
      if (overrideCall) {
        const overrideResponse = canChain ? response : await sendBatch(this.c.transport, [overrideCall], this.c.calendarUsing());
        const overrides = new Map<unknown, unknown>();
        for (const entry of (methodResult(overrideResponse, canChain ? "1" : "0", "CalendarEvent/get").list || []) as Record<string, unknown>[]) {
          if ('recurrenceOverrides' in entry) overrides.set(entry.id, entry.recurrenceOverrides);
        }
        for (const object of list) {
          if (overrides.has(object.id)) object.recurrenceOverrides = overrides.get(object.id);
        }
      }
      objects.push(...list);
    }
    return objects;
  }
  // Shared accounts the server rejected calendar access for - probed once,
  // then skipped for the rest of the session (see getCalendarCapableAccountIds
  // for why the fan-out has to probe on suspicion).
  private calendarAccessDenied = new Set<string>();
  /**
   * Whether `error` from a calendar call to the shared account `accountId`
   * means it grants no calendar access; if so, it is remembered and skipped
   * from now on. Any failure of the user's own calendars is the caller's.
   */
  #deniesCalendarAccess(accountId: string, error: unknown): boolean {
    if (accountId === this.c.api.getCalendarsAccountId()) return false;
    if (!deniesAccountAccess(error)) return false;
    this.calendarAccessDenied.add(accountId);
    debug.log('calendar', `No calendar access to account ${accountId} - skipping it from now on`);
    return true;
  }
  // Result of the one-off synthetic-id capability probe, shared by every
  // range query on this client (see supportsSyntheticCalendarIds).
  private syntheticCalendarIdSupport: Promise<boolean> | null = null;
  /**
   * Whether CalendarEvent/set accepts the synthetic ids that
   * CalendarEvent/query?expandRecurrences=true hands out (Stalwart does).
   *
   * Probed once per client with a side-effect-free update of a synthetic id
   * whose event cannot exist (see SYNTHETIC_ID_PROBE): a server that still
   * rejects synthetic ids answers `invalidProperties` before looking the
   * event up, one that supports them answers `notFound`. Anything else
   * (transport error, non-Stalwart server) counts as unsupported so the
   * client-side expansion keeps being used. The session's first Calendar/get
   * carries the probe along (getCalendars), so the usual calendar start-up
   * pays no extra round trip; a range query that comes first probes itself.
   */
  async supportsSyntheticCalendarIds(): Promise<boolean> {
    if (!this.syntheticCalendarIdSupport) {
      const accountId = this.c.api.getCalendarsAccountId();
      this.#rememberSyntheticIdProbe(
        sendBatch(this.c.transport, [this.#syntheticIdProbeCall(accountId)], this.c.calendarUsing()),
      );
    }
    return this.syntheticCalendarIdSupport!;
  }
  private static readonly SYNTHETIC_ID_PROBE_CALL_ID = 'synthetic-id-probe';
  #syntheticIdProbeCall(accountId: string): Call {
    return call("CalendarEvent/set", { accountId, update: { [SYNTHETIC_ID_PROBE]: {} } }, CalendarSteps.SYNTHETIC_ID_PROBE_CALL_ID);
  }
  /** Derive (and cache) the probe verdict from a response that carried the probe call. */
  #rememberSyntheticIdProbe(pending: Promise<JmapResponse>): void {
    this.syntheticCalendarIdSupport = pending.then(
      (response) => {
        const entry = response.methodResponses?.find((r) => r[2] === CalendarSteps.SYNTHETIC_ID_PROBE_CALL_ID);
        if (!entry || entry[0] !== "CalendarEvent/set") return false;
        const failure = (entry[1] as { notUpdated?: Record<string, { type?: string }> } | undefined)?.notUpdated?.[SYNTHETIC_ID_PROBE];
        const supported = failure?.type === 'notFound';
        debug.log('calendar', 'Synthetic calendar id probe', { supported, failure: failure ?? null });
        return supported;
      },
      (error) => {
        debug.log('calendar', 'Synthetic calendar id probe failed; using client-side recurrence expansion', error);
        return false;
      },
    );
  }
  // Time zones checked with the server (see calendarTimeZone): the probe of
  // each zone, settled or in flight, and the zones the server refused.
  private timeZoneProbes = new Map<string, Promise<void>>();
  private refusedTimeZones = new Set<string>();
  private static readonly TIME_ZONE_PROBE_CALL_ID = 'time-zone-probe';
  /** A get of no events, which the server only answers if it knows `timeZone`. */
  #timeZoneProbeCall(accountId: string, timeZone: string): Call {
    return call("CalendarEvent/get", { accountId, ids: [], properties: ["id"], timeZone }, CalendarSteps.TIME_ZONE_PROBE_CALL_ID);
  }
  /** Derive the verdict on `timeZone` from a response that carried its probe. */
  #rememberTimeZoneProbe(timeZone: string, pending: Promise<JmapResponse>): void {
    this.timeZoneProbes.set(timeZone, pending.then(
      (response) => {
        const entry = response.methodResponses?.find((r) => r[2] === CalendarSteps.TIME_ZONE_PROBE_CALL_ID);
        if (entry?.[0] === 'error' && isTimeZoneRefusal(entry[1]?.type, entry[1]?.description)) {
          this.#refuseTimeZone(timeZone);
        }
      },
      // No verdict: the zone goes out, and a refusal is still caught
      // (withCalendarTimeZone).
      () => undefined,
    ));
  }
  #refuseTimeZone(timeZone: string): void {
    if (this.refusedTimeZones.has(timeZone)) return;
    this.refusedTimeZones.add(timeZone);
    console.warn(
      `Calendar: the server does not know the time zone "${timeZone}"; asking it for UTC times instead. `
      + 'Events without a time zone of their own may show shifted.',
    );
  }
  /**
   * The `timeZone` argument for CalendarEvent/get and /query: the user's zone
   * (getUserTimeZone), or UTC once the server refused it. Stalwart fails
   * every calendar get and query that names a zone its time zone database
   * lacks. The session's first calendar list
   * checks the zone on the way (requestCalendars); a read that starts before
   * that answer, or without one, sends the user's zone and is repeated with
   * UTC if refused (withCalendarTimeZone).
   */
  async #calendarTimeZone(): Promise<string | undefined> {
    const timeZone = getUserTimeZone();
    if (!timeZone) return undefined;
    await this.timeZoneProbes.get(timeZone);
    return this.refusedTimeZones.has(timeZone) ? 'UTC' : timeZone;
  }
  /**
   * Run a calendar read with calendarTimeZone, and once more with UTC when
   * the server refuses that zone.
   */
  async #withCalendarTimeZone<T>(read: (timeZone: string | undefined) => Promise<T>): Promise<T> {
    const timeZone = await this.#calendarTimeZone();
    try {
      return await read(timeZone);
    } catch (error) {
      if (!timeZone || timeZone === 'UTC' || !isTimeZoneRefusalError(error)) throw error;
      this.#refuseTimeZone(timeZone);
      return read('UTC');
    }
  }
  async queryAllCalendarEvents(
    filter: CalendarEventFilter,
    sort?: Array<{ property: string; isAscending: boolean }>,
    limit?: number,
    options?: CalendarQueryOptions,
  ): Promise<CalendarEvent[]> {
    const primaryId = this.c.api.getCalendarsAccountId();
    const only = options?.accountIds ? new Set(options.accountIds) : null;
    const accountIds = this.#getCalendarCapableAccountIds()
      .filter((id) => !only || only.has(id))
      .filter((id) => id === primaryId || !this.calendarAccessDenied.has(id));

    const perAccount = await this.#acrossAccounts(accountIds, async (accountId): Promise<CalendarEvent[]> => {
      const isPrimary = accountId === primaryId;
      const account = this.c.accounts[accountId];
      options?.signal?.throwIfAborted();

      let events: CalendarEvent[];
      try {
        events = await this.queryCalendarEvents(filter, sort, limit, accountId, options);
      } catch (error) {
        // The user's own calendars failing fails the whole range - an empty
        // answer would read as "no events". A shared account that fails is
        // left out of the result.
        if (isPrimary || isAbort(error)) throw error;
        console.error(`Failed to query calendar events for account ${accountId}:`, error);
        return [];
      }
      return events.map((event) => ({
        ...event,
        id: isPrimary ? event.id : scopedId(accountId, event.id),
        originalId: event.id,
        originalCalendarIds: event.calendarIds,
        calendarIds: isPrimary ? (event.calendarIds || {}) : scopedKeys(event.calendarIds || {}, accountId),
        accountId,
        accountName: account?.name || (isPrimary ? this.c.username : accountId),
        isShared: !isPrimary,
      }));
    });

    return perAccount.flat();
  }
  /**
   * `task` for every account, a few accounts at a time, with the answers in
   * the accounts' order. One account after the other kept the calendar on
   * "Loading..." for a round trip or three per shared account each time it
   * opened. Half of maxConcurrentRequests leaves room for the message list and
   * push requests, as getAllMailboxes does (#1409). Once a task throws, no
   * further account is started, and the first error is the caller's once the
   * accounts under way have answered: nothing is sent for the call after it
   * settled.
   */
  async #acrossAccounts<T>(accountIds: readonly string[], task: (accountId: string) => Promise<T>): Promise<T[]> {
    const answers = new Array<T>(accountIds.length);
    let next = 0;
    const errors: unknown[] = [];
    const width = Math.min(accountIds.length, Math.max(1, Math.floor(this.c.api.getMaxConcurrentRequests() / 2)));
    await Promise.all(Array.from({ length: width }, async () => {
      while (!errors.length && next < accountIds.length) {
        const index = next++;
        try {
          answers[index] = await task(accountIds[index]);
        } catch (error) {
          errors.push(error);
        }
      }
    }));
    if (errors.length) throw errors[0];
    return answers;
  }
  async queryCalendarEvents(
    filter: CalendarEventFilter,
    sort?: Array<{ property: string; isAscending: boolean }>,
    limit?: number,
    targetAccountId?: string,
    options?: CalendarQueryOptions,
  ): Promise<CalendarEvent[]> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    try {
      return await this.#withCalendarTimeZone((timeZone) =>
        this.#queryCalendarEventsIn(accountId, filter, sort, limit, timeZone, options?.signal));
    } catch (error) {
      // The fan-out over shared accounts probes on suspicion (see
      // getCalendarCapableAccountIds) and may hit accounts that grant no
      // calendar access at all. Remember the rejection and go quiet instead
      // of re-probing - and re-logging - on every range change. Anything
      // else, and any failure of the user's own calendars, is the caller's.
      if (targetAccountId && this.#deniesCalendarAccess(accountId, error)) return [];
      throw error;
    }
  }
  /** queryCalendarEvents with `timeZone` as the request's time zone. */
  async #queryCalendarEventsIn(
    accountId: string,
    filter: CalendarEventFilter,
    sort: Array<{ property: string; isAscending: boolean }> | undefined,
    limit: number | undefined,
    timeZone: string | undefined,
    signal?: AbortSignal,
  ): Promise<CalendarEvent[]> {
    // Stalwart reads the LocalDateTime after/before filter values in the
    // request's time zone (UTC without one, shifting range boundaries), and
    // drops a `Z` or offset rather than honouring it: UTC bounds become that
    // wall clock. A bound without offset is the user's wall clock (the
    // grid's display dates); it moves along when the server refused the
    // user's zone and the request is in UTC.
    const userTimeZone = getUserTimeZone();
    const bound = (value: string) => toLocalDateTime(
      userTimeZone && timeZone ? moveLocalDateTime(value, userTimeZone, timeZone) : value,
      timeZone,
    );
    const range = rangeOf(filterForServer(this.c.api, filter as Record<string, unknown>));
    const after = range.after ? bound(range.after) : undefined;
    const before = range.before ? bound(range.before) : undefined;
    const queryArgs: Record<string, unknown> = { accountId, filter: range.withBounds(after, before) };
    if (timeZone) {
      queryArgs.timeZone = timeZone;
    }
    // Let the server expand recurring series into one synthetic id per
    // occurrence when it also accepts those ids in CalendarEvent/set
    // (Stalwart does; the server needs both range bounds for it). Other
    // servers keep the client-side expansion in
    // lib/recurrence-expansion.ts, which runs on whatever comes back.
    let expandRecurrences = Boolean(after && before)
      && await this.supportsSyntheticCalendarIds();
    if (sort) {
      queryArgs.sort = sort;
    }

    let ids: string[] | null = null;
    if (expandRecurrences) {
      ids = await this.#queryExpandedCalendarEventIds(accountId, queryArgs, { ...range, after, before }, limit, signal);
      if (!ids) {
        // The server will not expand this range within its limits. Ask
        // for the series instead; lib/recurrence-expansion.ts expands
        // them on the client.
        debug.log('calendar', 'Range expands past the server limits; expanding on the client instead');
        expandRecurrences = false;
      }
    }
    ids ??= await this.#queryCalendarEventIds(queryArgs, limit);
    if (ids.length === 0) return [];
    signal?.throwIfAborted();

    // Only series the client expands itself need their overrides here; a
    // server-expanded occurrence gets them from its base event below.
    const allEvents = await this.#fetchCalendarEventsById(accountId, ids, CALENDAR_EVENT_PROPERTIES, {
      withOverrides: !expandRecurrences,
      timeZone,
    });
    const normalized = (allEvents as unknown as CalendarEvent[])
      .filter((event) => !isTaskLikeObject(event as unknown as ScannedCalendarObject))
      .map((event) => normalizeCalendarEventLike(event, 'server'));
    const filtered = expandRecurrences
      ? await this.#hydrateExpandedOccurrences(normalized, accountId, timeZone)
      : normalized;

    return filtered;
  }
  /**
   * The ids a CalendarEvent/query matches. Without `limit` it pages through
   * the whole result: a busy calendar (or a long expanded range) holds more
   * than one page.
   */
  async #queryCalendarEventIds(queryArgs: Record<string, unknown>, limit?: number): Promise<string[]> {
    const pageSize = limit || 1000;
    const maxIds = limit || 20000;
    const ids: string[] = [];
    for (let position = 0; ids.length < maxIds;) {
      const query = await invoke(this.c.transport,
        call("CalendarEvent/query", { ...queryArgs, limit: pageSize, position, ...(limit ? {} : { calculateTotal: true }) }),
        { onError: 'fail', what: 'CalendarEvent/query' }, this.c.calendarUsing(),
      );
      const page: string[] = query.ids || [];
      ids.push(...page);
      position += page.length;
      // A server may answer with fewer ids than asked for: a short page ends
      // the list only when no total says more is left.
      if (limit || page.length === 0 || (typeof query.total === 'number' ? position >= query.total : page.length < pageSize)) break;
    }
    return ids;
  }
  /**
   * The longest range an expanded CalendarEvent/query may span, in seconds:
   * `maxExpandedQueryDuration` from the account's calendars capability (the
   * primary calendar account's when the account has none), an iCalendar
   * duration such as "P365D". Stalwart refuses a longer range with
   * `expandDurationTooLarge`.
   */
  #getMaxExpandedQuerySeconds(accountId: string): number | null {
    for (const id of [accountId, this.c.api.getCalendarsAccountId()]) {
      const capability = this.c.api.getAccountCapability("urn:ietf:params:jmap:calendars", id) as
        { maxExpandedQueryDuration?: unknown } | undefined;
      const duration = capability?.maxExpandedQueryDuration;
      const seconds = typeof duration === 'string' ? parseDurationSeconds(duration) : null;
      if (seconds) return seconds;
    }
    return null;
  }
  /**
   * The occurrence ids of an expanded range query, or null when the server
   * will not expand the range and the client has to.
   *
   * The range is cut into chunks within the server's maxExpandedQueryDuration
   * and the chunk queries go out together, as many per request as
   * maxCallsInRequest allows. A synthetic id does not depend on the range it
   * was found in, so an occurrence two chunks share is kept once. A chunk the
   * server still refuses is halved: when it is too long
   * (`expandDurationTooLarge`), or when it expands to too many occurrences,
   * down to about a week. Past that the whole range is given up - mixing
   * server- and client-expanded occurrences would show series twice.
   *
   * With a limit the chunks are read in the sort order (by start), a few
   * per request, until the limit is reached.
   */
  async #queryExpandedCalendarEventIds(
    accountId: string,
    queryArgs: Record<string, unknown>,
    range: QueryRange,
    limit?: number,
    signal?: AbortSignal,
  ): Promise<string[] | null> {
    const expandedArgs = { ...queryArgs, expandRecurrences: true };
    const start = wallClockSeconds(range.after);
    const end = wallClockSeconds(range.before);
    if (start === null || end === null || end <= start) {
      try {
        return await this.#queryCalendarEventIds(expandedArgs, limit);
      } catch (error) {
        if (jmapErrorType(error) === 'expandDurationTooLarge' || isOccurrenceLimitError(error) || isExpansionFilterError(error)) return null;
        throw error;
      }
    }

    const maxSeconds = this.#getMaxExpandedQuerySeconds(accountId);
    const span = maxSeconds === null
      ? end - start
      : maxSeconds - Math.min(EXPANDED_CHUNK_SLACK, Math.floor(maxSeconds / 2));
    const chunks = chunkRange(start, end, span);
    if (!chunks) return null;
    const [firstSort] = (queryArgs.sort as Array<{ property?: string; isAscending?: boolean }> | undefined) ?? [];
    const latestFirst = firstSort?.property === 'start' && firstSort.isAscending === false;
    if (latestFirst) chunks.reverse();

    const pageSize = limit || 1000;
    const maxIds = limit || 20000;
    const ids = new Set<string>();
    let pending = chunks;
    // Pages are bounded by maxIds; splitting is what has to stop somewhere.
    const chunksSent = new Set<RangeChunk>();
    while (pending.length > 0 && ids.size < maxIds) {
      signal?.throwIfAborted();
      const batch = pending.splice(0, limit
        ? Math.min(LIMITED_CHUNKS_PER_REQUEST, this.c.api.getMaxCallsInRequest())
        : this.c.api.getMaxCallsInRequest());
      for (const chunk of batch) if (chunk.position === 0) chunksSent.add(chunk);
      if (chunksSent.size > MAX_EXPANDED_CHUNKS) return null;
      const size = limit ? limit - ids.size : pageSize;
      const response = await sendBatch(this.c.transport, batch.map((chunk, i): Call => call("CalendarEvent/query", {
        ...expandedArgs,
        filter: range.withBounds(localDateTimeOf(chunk.start), localDateTimeOf(chunk.end)),
        position: chunk.position,
        limit: size,
        ...(limit ? {} : { calculateTotal: true }),
      }, String(i))), this.c.calendarUsing());

      // The halves of a refused chunk, and the next page of a full one, go
      // to the front of the queue. With a limit, a chunk that needs another
      // query comes before the rest of its batch in the sort order: what the
      // later chunks returned is dropped and asked for again after it.
      const again: RangeChunk[] = [];
      for (const [i, chunk] of batch.entries()) {
        let page: string[];
        let total: unknown;
        try {
          const answer = methodResult(response, String(i), "CalendarEvent/query");
          page = answer.ids || [];
          total = answer.total;
        } catch (error) {
          const halves = splitRefusedChunk(chunk, error);
          if (!halves) return null;
          again.push(...(latestFirst ? halves.reverse() : halves));
          if (limit) {
            again.push(...batch.slice(i + 1));
            break;
          }
          continue;
        }
        for (const id of page) {
          if (ids.size >= maxIds) break;
          ids.add(id);
        }
        if (ids.size >= maxIds) break;
        // A server may answer with fewer ids than asked for: the total tells.
        const moreLeft = !limit && page.length > 0 && typeof total === 'number' && chunk.position + page.length < total;
        if (page.length === size || moreLeft) {
          again.push({ ...chunk, position: chunk.position + page.length });
          if (limit) {
            again.push(...batch.slice(i + 1));
            break;
          }
        }
      }
      pending = [...again, ...pending];
    }
    return [...ids];
  }
  /**
   * Server-expanded occurrences come back without their series' recurrence
   * rule / overrides (and all-day ones without showWithoutTime). Fetch those
   * from the base events in one batched get and merge them in, so an
   * occurrence carries the same series context the client-side expansion
   * used to copy from its master.
   */
  async #hydrateExpandedOccurrences(
    events: CalendarEvent[],
    accountId: string,
    timeZone?: string,
  ): Promise<CalendarEvent[]> {
    const baseIds = Array.from(new Set(
      events
        .filter((event) => isServerRecurrenceInstance(event) && event.recurrenceId)
        .map((event) => event.baseEventId as string),
    ));
    if (baseIds.length === 0) return events;

    const bases = new Map<string, Partial<CalendarEvent>>();
    for (const base of await this.#fetchCalendarEventsById(accountId, baseIds, RECURRENCE_BASE_PROPERTIES, { timeZone })) {
      if (typeof base.id === 'string') bases.set(base.id, normalizeCalendarEventLike(base as Partial<CalendarEvent>, 'server'));
    }
    return hydrateRecurrenceInstances(events, bases);
  }
  /** One event with its recurrence overrides, or null when the server has no such id. */
  async getCalendarEvent(id: string, targetAccountId?: string): Promise<CalendarEvent | null> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const [event] = await this.#withCalendarTimeZone((timeZone) =>
      this.#fetchCalendarEventsById(accountId, [id], CALENDAR_EVENT_PROPERTIES, { withOverrides: true, timeZone }));
    return event ? normalizeCalendarEventLike(event as unknown as CalendarEvent, 'server') : null;
  }
  /** A CalendarEvent/set, sent once more with bare `sentBy` addresses when the server refuses them otherwise. */
  async #sendCalendarWrite(setArgs: Record<string, unknown>): Promise<JmapResponse> {
    const send = (args: Record<string, unknown>) => sendBatch(this.c.transport, [call("CalendarEvent/set", args)], this.c.calendarUsing());
    const response = await send(setArgs);
    const bare = refusesSentBy(resultOf(answerAt(response), "CalendarEvent/set")) ? withBareSentBy(setArgs) : null;
    return bare ? send(bare) : response;
  }
  async createCalendarEvent(event: Partial<CalendarEvent>, sendSchedulingMessages?: boolean, targetAccountId?: string): Promise<CalendarEvent> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    // Strip client-only shared fields before sending to JMAP
    const { originalId: _oi, baseEventId: _be, originalCalendarIds: _oc, accountId: _ai, accountName: _an, isShared: _is, ...cleanEvent } = event as CalendarEvent;
    cleanRecurrenceRules(cleanEvent as unknown as Record<string, unknown>);
    writeParticipantRoles(cleanEvent as unknown as Record<string, unknown>);
    // Chosen here, not by the server: if the answer is lost, this finds the event again.
    cleanEvent.uid ||= generateUUID();

    debug.group('CalendarEvent/create', 'calendar');
    debug.log('calendar', 'CalendarEvent/create outgoing payload', {
      accountId,
      sendSchedulingMessages,
      eventKeys: Object.keys(cleanEvent),
      hasParticipants: !!cleanEvent.participants,
      participantCount: cleanEvent.participants ? Object.keys(cleanEvent.participants).length : 0,
      participants: cleanEvent.participants || null,
      replyTo: cleanEvent.replyTo || null,
    });

    const setArgs: Record<string, unknown> = {
      accountId,
      create: {
        "new-event": this.#written(cleanEvent)
      }
    };
    if (sendSchedulingMessages !== undefined) {
      setArgs.sendSchedulingMessages = sendSchedulingMessages;
    }

    const response = await this.#sendCalendarWrite(setArgs);

    debug.log('calendar', 'CalendarEvent/create raw set response', answerAt(response)?.[1] || null);

    const result = resultOf(answerAt(response), "CalendarEvent/set");
    if (result) {

      if (result.notCreated?.["new-event"]) {
        const error = result.notCreated["new-event"];
        debug.warn('calendar', 'CalendarEvent/create notCreated', error);
        debug.warn('calendar', 'CalendarEvent/create invalid properties', error.properties);
        debug.warn('calendar', 'CalendarEvent/create sent keys', Object.keys(cleanEvent));
        debug.groupEnd();
        if (sendSchedulingMessages && this.#isAboutTelling(error)) {
          throw this.#cannotTell(error);
        }
        throw jmapSetError(error.description || "Failed to create calendar event", error);
      }

      const createdId = result.created?.["new-event"]?.id;
      debug.log('calendar', 'CalendarEvent/create server acknowledged created id', {
        createdId,
        created: result.created?.['new-event'] || null,
      });

      if (createdId) {
        noteNotTold(result);
        // The event exists from here on, and its invitations are on their
        // way: a failed read-back must not report a failed create, or a
        // retry creates the event twice. Fall back to what was sent.
        let created: CalendarEvent | null = null;
        try {
          created = await this.getCalendarEvent(createdId, targetAccountId);
        } catch (refetchError) {
          debug.warn('calendar', 'CalendarEvent/create could not read the created event back', refetchError);
        }
        if (!created) {
          debug.warn('calendar', 'CalendarEvent/create returns the sent event for the created id', { createdId, targetAccountId });
          created = normalizeCalendarEventLike({ ...cleanEvent, ...result.created["new-event"], id: createdId } as CalendarEvent, 'server');
        }
        debug.log('calendar', 'CalendarEvent/create fetched created event', created);
        debug.groupEnd();
        return created;
      }
    }

    debug.groupEnd();

    throw new Error("Failed to create calendar event");
  }
  /**
   * Batch-create multiple calendar events in a single JMAP request.
   * Returns arrays of successfully created events and failed creation keys.
   */
  async batchCreateCalendarEvents(
    events: Partial<CalendarEvent>[],
    targetAccountId?: string,
    sendSchedulingMessages = false,
  ): Promise<{ created: CalendarEvent[]; failed: string[]; notCreated: Record<string, JmapErrorInfo> }> {
    if (events.length === 0) return { created: [], failed: [], notCreated: {} };

    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    debug.log('calendar', 'CalendarEvent/batchCreate', { count: events.length, accountId });

    const createdIds: string[] = [];
    const sentById = new Map<string, Record<string, unknown>>();
    const failed: string[] = [];
    const notCreated: Record<string, JmapErrorInfo> = {};
    const indexed = events.map((event, index) => ({ event, index }));

    for (const batch of batched(indexed, this.c.api.getMaxObjectsInSet())) {
      // Build the create map: { "new-0": event0, "new-1": event1, ... }
      const createMap: Record<string, Partial<CalendarEvent>> = {};
      for (const { event, index } of batch) {
        const { originalId: _oi, originalCalendarIds: _oc, accountId: _ai, accountName: _an, isShared: _is, ...clean } = event as CalendarEvent;
        cleanRecurrenceRules(clean as unknown as Record<string, unknown>);
        writeParticipantRoles(clean as unknown as Record<string, unknown>);
        clean.uid ||= generateUUID();
        createMap[`new-${index}`] = this.#written(clean);
      }

      // No iMIP scheduling messages when importing (only joining a forwarded
      // invitation asks for them, to send the REPLY). Imported events often
      // carry an organizer/participants where the current user is the organizer;
      // without this, Stalwart tries to send invitation emails to every attendee
      // synchronously during CalendarEvent/set, which is both wrong (importing a
      // calendar should not spam invites) and can block the request indefinitely,
      // leaving the import spinner spinning forever (#411).
      const response = await sendBatch(this.c.transport, [
        call("CalendarEvent/set", { accountId, sendSchedulingMessages, create: createMap })
      ], this.c.calendarUsing());

      // A method-level error (unknown calendar, missing capability, …) is
      // not a per-event failure: nothing was created, say so. (#434)
      this.#throwOnCalendarSetError(response, 'create calendar events');

      const result = resultOf(answerAt(response), "CalendarEvent/set");
      if (result) {
        noteNotTold(result);
        for (const { index } of batch) {
          const key = `new-${index}`;
          if (result.created?.[key]?.id) {
            createdIds.push(result.created[key].id);
            sentById.set(result.created[key].id, { ...createMap[key], ...result.created[key] });
          } else if (result.notCreated?.[key]) {
            debug.warn('calendar', `CalendarEvent/batchCreate failed for ${key}`, result.notCreated[key]);
            failed.push(key);
            notCreated[key] = result.notCreated[key];
          }
        }
      }
    }

    if (createdIds.length === 0) {
      return { created: [], failed, notCreated };
    }

    // Read the created events back for their server-assigned properties.
    // They exist whatever the read-back says, so what was sent stands in for
    // any event it does not return.
    let fetched: Record<string, unknown>[] = [];
    try {
      fetched = await this.#withCalendarTimeZone((timeZone) =>
        this.#fetchCalendarEventsById(accountId, createdIds, CALENDAR_EVENT_PROPERTIES, { timeZone }));
    } catch (error) {
      debug.warn('calendar', 'CalendarEvent/batchCreate could not read the created events back', error);
    }
    const fetchedById = new Map(fetched.map((event) => [event.id, event]));
    const createdEvents = createdIds.map((id) =>
      normalizeCalendarEventLike((fetchedById.get(id) ?? sentById.get(id)) as unknown as CalendarEvent, 'server'));

    debug.log('calendar', 'CalendarEvent/batchCreate result', {
      requested: events.length,
      created: createdEvents.length,
      failed: failed.length,
    });

    return { created: createdEvents, failed, notCreated };
  }
  async updateCalendarEvent(
    eventId: string,
    updates: Partial<CalendarEvent>,
    sendSchedulingMessages?: boolean,
    targetAccountId?: string,
    options?: CalendarEventUpdateOptions,
  ): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    // Strip client-only and server-immutable fields before sending to JMAP
    const { id: _id, uid: _uid, '@type': _typ, created: _cr, updated: _up, sequence: _sq, isOrigin: _io, isDraft: _idr, originalId: _oi, baseEventId: _be, originalCalendarIds: _oc, accountId: _ai, accountName: _an, isShared: _is, progressUpdated: _pu, ...cleanUpdates } = updates as CalendarEvent & { progressUpdated?: string | null };
    if (options?.keepSequence && _sq != null) (cleanUpdates as Partial<CalendarEvent>).sequence = _sq;
    cleanRecurrenceRules(cleanUpdates as unknown as Record<string, unknown>);
    writeParticipantRoles(cleanUpdates as unknown as Record<string, unknown>, true);

    const setArgs: Record<string, unknown> = {
      accountId,
      update: {
        [eventId]: this.#written(cleanUpdates)
      }
    };
    if (sendSchedulingMessages !== undefined) {
      setArgs.sendSchedulingMessages = sendSchedulingMessages;
    }

    debug.log('calendar', 'CalendarEvent/set update request', {
      eventId,
      accountId,
      cleanUpdateKeys: Object.keys(cleanUpdates),
      sendSchedulingMessages,
      hasParticipants: !!cleanUpdates.participants,
      participantCount: cleanUpdates.participants ? Object.keys(cleanUpdates.participants).length : 0,
      participants: cleanUpdates.participants || null,
      replyTo: (cleanUpdates as Record<string, unknown>).replyTo || null,
    });

    const response = await this.#sendCalendarWrite(setArgs);

    const methodError = methodErrorOf(answerAt(response));
    if (methodError) {
      const errorType = methodError.type || 'unknown';
      const errorDesc = methodError.description || '';
      debug.error('CalendarEvent/set update returned JMAP error', { type: errorType, description: errorDesc });
      throw jmapError(`JMAP error (${errorType}): ${errorDesc}`, methodError);
    }

    const result = resultOf(answerAt(response), "CalendarEvent/set");
    if (result) {
      if (result.notUpdated?.[eventId]) {
        const error = result.notUpdated[eventId];
        debug.error('CalendarEvent/set notUpdated', { eventId, error });
        if (sendSchedulingMessages && this.#isAboutTelling(error)) {
          throw this.#cannotTell(error);
        }
        // Keep the SetError type: the store retries some refusals
        // differently (isOverrideSeriesKeyRejection).
        throw jmapSetError(error.description || "Failed to update calendar event", error);
      }
      noteNotTold(result);
      debug.log('calendar', 'CalendarEvent/set update full response', { result });
      debug.log('calendar', 'CalendarEvent/set update success', { eventId, updated: result.updated ? Object.keys(result.updated) : null });
      return;
    }

    debug.error('CalendarEvent/set update unexpected response', { answer: answerAt(response) });
    throw new Error("Failed to update calendar event");
  }
  async parseCalendarEvents(accountId: string, blobId: string): Promise<Partial<CalendarEvent>[]> {
    const result = await invoke(this.c.transport,
      call("CalendarEvent/parse", {
        accountId,
        blobIds: [blobId],
      }),
      { onError: 'empty', empty: undefined }, this.c.calendarUsing(),
    );
    if (result) {
      debug.log('calendar', '[CalendarEvent/parse] raw result:', result);

      if (result.notParsable && result.notParsable.includes(blobId)) {
        throw new Error("Invalid calendar file format");
      }

      if (result.notFound && result.notFound.includes(blobId)) {
        throw new Error("Uploaded file not found");
      }

      const parsed = result.parsed?.[blobId];
      if (parsed) {
        return (Array.isArray(parsed) ? parsed : [parsed])
          .map((event) => normalizeCalendarEventLike(event as Partial<CalendarEvent>, 'file'));
      }

      return [];
    }

    throw new Error("Failed to parse calendar file");
  }
  /** Whether the server takes a change it couldn't tell the others of when it is asked again without telling them. */
  #goesOnWithoutTelling(): boolean {
    return this.c.api.hasCapability(INVITATION_UPDATES_CAPABILITY);
  }
  /** A guest's comment stays with the organizer on a server that lists this (Legacy Proxy). */
  #written<T>(event: T): T {
    return this.c.api.hasCapability?.(INVITATION_UPDATES_CAPABILITY) ? event : withoutGuestComments(event);
  }
  /** Whether a refusal is about telling the others: `forbidden`, or any other type with a reason for it (notSaved keeps the calendar server's). */
  #isAboutTelling(error: JmapErrorInfo): boolean {
    return error.type === 'forbidden' || tellingReason(error.reason) !== null;
  }
  #cannotTell(error: JmapErrorInfo): SchedulingDeniedError {
    const details = tellingReason(error.reason, error.description);
    return new SchedulingDeniedError(error.description || 'forbidden', this.#goesOnWithoutTelling() && canGoOnWithoutTelling(details), details);
  }
  /**
   * Puts the organizer's version of a meeting, the calendar part `blobId` of
   * a mail, over the copy in the calendar; with `onlyCheck` says only whether
   * it is newer; with `addDays`, when the calendar holds single days of a
   * series only, puts the series next to them. The server compares the mail's From with the organizer of
   * the stored event; whether that From can be believed is the caller's to
   * judge. Null when the server doesn't offer it.
   */
  async takeOverInvitation(blobId: string, options: { onlyCheck?: boolean; addDays?: boolean } = {}): Promise<InvitationTakeOver | null> {
    // A guest's answer after all, whatever the mail calls it: asked before anything is written.
    if (!options.onlyCheck && await this.takeOverInvitation(blobId, { onlyCheck: true }) === 'notAnUpdate') return 'notAnUpdate';
    const result = await this.#takeOver<{ outcome?: InvitationTakeOver; answers?: unknown }>(blobId, options);
    return result?.answers ? 'notAnUpdate' : result?.outcome ?? null;
  }
  /**
   * Writes a guest's answer, the calendar part `blobId` of a mail, into the
   * event the user organizes; with `onlyCheck` says only what it is to it.
   * The server compares the mail's From with the guest of the stored event;
   * whether that From can be believed is the caller's to judge. Null when
   * the server doesn't offer it, and when it took the mail for something else
   * than an answer: the file says what it is, whatever the mail calls it, and
   * the organizer's version would change the whole event.
   */
  async takeOverGuestAnswer(blobId: string, options: { onlyCheck?: boolean } = {}): Promise<GuestAnswerReport | null> {
    if (!options.onlyCheck && !(await this.takeOverGuestAnswer(blobId, { onlyCheck: true }))) return null;
    const result = await this.#takeOver<Partial<GuestAnswerReport>>(blobId, options);
    return result?.outcome && result.answers ? { outcome: result.outcome, guest: result.guest ?? null, answers: result.answers } : null;
  }
  async #takeOver<T>(blobId: string, options: { onlyCheck?: boolean; addDays?: boolean }): Promise<T | null> {
    if (!this.c.api.hasCapability(INVITATION_UPDATES_CAPABILITY)) return null;
    return await invoke(this.c.transport,
      call("CalendarEvent/takeOver", { accountId: this.c.api.getCalendarsAccountId(), blobId, ...options }),
      { onError: 'throw', message: 'Failed to update the event', serverReason: true, jmap: true },
      this.c.calendarUsing(),
    ) as T;
  }
  async deleteCalendarEvent(eventId: string, sendSchedulingMessages?: boolean, targetAccountId?: string): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();

    const setArgs: Record<string, unknown> = {
      accountId,
      destroy: [eventId]
    };
    if (sendSchedulingMessages !== undefined) {
      setArgs.sendSchedulingMessages = sendSchedulingMessages;
    }

    debug.log('calendar', 'CalendarEvent/set destroy request', { eventId, accountId, sendSchedulingMessages });

    const response = await sendBatch(this.c.transport, [
      call("CalendarEvent/set", setArgs)
    ], this.c.calendarUsing());

    const methodError = methodErrorOf(answerAt(response));
    if (methodError) {
      const errorType = methodError.type || 'unknown';
      const errorDesc = methodError.description || '';
      debug.error('CalendarEvent/set destroy returned JMAP error', { type: errorType, description: errorDesc });
      throw new Error(`JMAP error (${errorType}): ${errorDesc}`);
    }

    const result = resultOf(answerAt(response), "CalendarEvent/set");
    if (result) {
      if (result.notDestroyed?.[eventId]) {
        const error = result.notDestroyed[eventId];
        debug.error('CalendarEvent/set notDestroyed', { eventId, error });
        if (sendSchedulingMessages && this.#goesOnWithoutTelling() && this.#isAboutTelling(error)) {
          throw this.#cannotTell(error);
        }
        throw new Error(error.description || "Failed to delete calendar event");
      }
      noteNotTold(result);
      debug.log('calendar', 'CalendarEvent/set destroy success', { eventId, destroyed: result.destroyed });
      return;
    }

    debug.error('CalendarEvent/set destroy unexpected response', { answer: answerAt(response) });
    throw new Error("Failed to delete calendar event");
  }
  /**
   * Reject a CalendarEvent/set response that came back as a method-level
   * error. Without this the callers counted the (empty) results and
   * reported "0 events cleared" with no error at all. (#434)
   */
  #throwOnCalendarSetError(response: JmapResponse, action: string): void {
    const [name, result] = answerAt(response) ?? [];
    if (name === "error") {
      throw new Error(`Failed to ${action}: ${result?.description || result?.type || 'unknown error'}`);
    }
  }
  /**
   * Destroy events in batches. Per-id failures come back in `notDestroyed`
   * (with the server's type/description) so the caller can report them;
   * a method-level error, or a batch in which nothing at all could be
   * destroyed, rejects with the first description. (#434)
   */
  /**
   * Rejects when nothing was deleted. When a later request fails, `failure` says why, next to
   * the ids that are gone by then.
   */
  async batchDeleteCalendarEvents(eventIds: string[], targetAccountId?: string): Promise<{ destroyed: string[]; notDestroyed: Record<string, JmapErrorInfo>; failure?: Error }> {
    if (eventIds.length === 0) return { destroyed: [], notDestroyed: {} };

    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const destroyed: string[] = [];
    const notDestroyed: Record<string, JmapErrorInfo> = {};

    try {
      for (const batch of batched(eventIds, this.c.api.getMaxObjectsInSet())) {
        const response = await sendBatch(this.c.transport, [
          call("CalendarEvent/set", { accountId, destroy: batch })
        ], this.c.calendarUsing());

        this.#throwOnCalendarSetError(response, 'delete calendar events');

        let destroyedInBatch = 0;
        const result = resultOf(answerAt(response), "CalendarEvent/set");
        if (result) {
          if (result.destroyed) {
            destroyed.push(...result.destroyed);
            destroyedInBatch = result.destroyed.length;
          }
          if (result.notDestroyed) Object.assign(notDestroyed, result.notDestroyed);
        }
        if (destroyedInBatch === 0 && batch.length > 0) {
          const first = Object.values(notDestroyed)[0];
          throw new Error(
            `Failed to delete calendar events: ${first?.description || first?.type || 'server refused the request'}`,
          );
        }
      }
    } catch (error) {
      if (destroyed.length === 0) throw error;
      return { destroyed, notDestroyed, failure: error instanceof Error ? error : new Error(String(error)) };
    }

    return { destroyed, notDestroyed };
  }
  // ─── Calendar Tasks (JSCalendar Task objects via CalendarEvent endpoints) ───

  // Store ids for shared calendars and their events and tasks are namespaced
  // `accountId:id`; bare ids belong to the primary calendars account. JMAP ids
  // never contain ':'.
  #splitCalendarObjectId(id: string): { accountId: string; id: string } {
    return splitScopedId(id) ?? { accountId: this.c.api.getCalendarsAccountId(), id };
  }
  #namespaceCalendarTask(task: CalendarTask, accountId: string): CalendarTask {
    if (accountId === this.c.api.getCalendarsAccountId()) return task;
    return {
      ...task,
      id: scopedId(accountId, task.id),
      calendarIds: scopedKeys(task.calendarIds || {}, accountId),
      originalId: task.id,
      accountId,
      isShared: true,
    };
  }
  // Maps the (possibly namespaced) calendarIds of a task to the account that
  // owns those calendars and their real ids there.
  #resolveTaskCalendarIds(calendarIds: Record<string, boolean>): { accountId: string; calendarIds: Record<string, boolean> } {
    let accountId: string | undefined;
    const real: Record<string, boolean> = {};
    for (const [key, value] of Object.entries(calendarIds)) {
      const parts = this.#splitCalendarObjectId(key);
      if (accountId && parts.accountId !== accountId) {
        throw new Error("A task can only belong to calendars of one account");
      }
      accountId = parts.accountId;
      real[parts.id] = value;
    }
    return { accountId: accountId ?? this.c.api.getCalendarsAccountId(), calendarIds: real };
  }
  /**
   * Without `targetAccountId`, collects tasks from every calendar account, not
   * just the primary one, so tasks in calendars shared with the user show up
   * too. Shared tasks come back namespaced like shared events. (#1204)
   */
  async getCalendarTasks(calendarIds?: string[], targetAccountId?: string): Promise<CalendarTask[]> {
    if (targetAccountId) return this.#getAccountCalendarTasks(calendarIds, targetAccountId);

    const primaryId = this.c.api.getCalendarsAccountId();
    const tasks: CalendarTask[] = [];
    for (const accountId of this.#getCalendarCapableAccountIds()) {
      if (accountId !== primaryId && this.calendarAccessDenied.has(accountId)) continue;
      let accountCalendarIds: string[] | undefined;
      if (calendarIds && calendarIds.length > 0) {
        accountCalendarIds = calendarIds
          .map((id) => this.#splitCalendarObjectId(id))
          .filter((parts) => parts.accountId === accountId)
          .map((parts) => parts.id);
        if (accountCalendarIds.length === 0) continue;
      }
      const accountTasks = await this.#getAccountCalendarTasks(accountCalendarIds, accountId);
      tasks.push(...accountTasks.map((task) => this.#namespaceCalendarTask(task, accountId)));
    }
    return tasks;
  }
  /**
   * One task with its recurrence overrides, or null when the server has no
   * such id. The task properties ask for the overrides already and have no
   * utcStart/utcEnd, so one get does, as in getAccountCalendarTasks.
   */
  async getCalendarTask(taskId: string, targetAccountId?: string): Promise<CalendarTask | null> {
    const source = targetAccountId ? { accountId: targetAccountId, id: taskId } : this.#splitCalendarObjectId(taskId);
    const [obj] = await this.#withCalendarTimeZone((timeZone) =>
      this.#fetchCalendarEventsById(source.accountId, [source.id], CALENDAR_TASK_PROPERTIES, { timeZone }));
    if (!obj) return null;
    const normalized = normalizeCalendarTask({ ...obj, '@type': 'Task' as const } as CalendarTask);
    return this.#namespaceCalendarTask(normalized, source.accountId);
  }
  async #getAccountCalendarTasks(calendarIds: string[] | undefined, accountId: string): Promise<CalendarTask[]> {
    debug.group('CalendarTask/fetch', 'tasks');
    debug.log('tasks', 'CalendarTask/fetch start', { accountId, calendarIds: calendarIds || 'all' });

    try {
      const objects = await this.#withCalendarTimeZone((timeZone) => this.#fetchTaskObjects(accountId, calendarIds, timeZone));
      const tasks = objects.map((obj) => normalizeCalendarTask({ ...obj, '@type': 'Task' as const } as CalendarTask));

      debug.log('tasks', 'CalendarTask/fetch complete,', tasks.length, 'tasks');
      debug.groupEnd();
      return tasks;
    } catch (error) {
      // A shared account probed on suspicion (see queryCalendarEvents) that
      // grants no calendar access has no tasks. Any other refused query or
      // get is a failure, not an empty task list: the task store keeps
      // showing what it has.
      const denied = this.#deniesCalendarAccess(accountId, error);
      if (!denied) debug.error('CalendarTask/fetch failed', error);
      debug.groupEnd();
      if (denied) return [];
      throw error;
    }
  }
  /**
   * The tasks of the account (or of `calendarIds`) with the task properties.
   * Stalwart has no filter for tasks, so every object is asked what it is
   * first, and only the tasks are read in full.
   */
  async #fetchTaskObjects(
    accountId: string,
    calendarIds: string[] | undefined,
    timeZone: string | undefined,
  ): Promise<Record<string, unknown>[]> {
    // Page through the query to collect all object ids.
    const QUERY_PAGE = 1000;
    const MAX_IDS = 50000; // safety bound
    const ids: string[] = [];
    for (let position = 0; position < MAX_IDS;) {
      const queryArgs: Record<string, unknown> = { accountId, limit: QUERY_PAGE, position };
      if (timeZone) {
        queryArgs.timeZone = timeZone;
      }
      if (calendarIds && calendarIds.length > 0) {
        queryArgs.filter = buildInCalendarFilter(calendarIds);
      }
      const query = await invoke(this.c.transport,
        call("CalendarEvent/query", queryArgs),
        { onError: 'fail', what: 'CalendarEvent/query' }, this.c.calendarUsing(),
      );
      const pageIds: string[] = query.ids || [];
      ids.push(...pageIds);
      if (pageIds.length < QUERY_PAGE) break;
      position += pageIds.length;
    }

    debug.log('tasks', 'CalendarTask/fetch query returned', ids.length, 'object ids');
    if (ids.length === 0) {
      return [];
    }

    // In batches that respect the server's /get limit.
    const marks = await this.#fetchCalendarEventsById(accountId, ids, TASK_MARK_PROPERTIES, { timeZone });
    const taskIds = marks.filter(isTaskObject).map((obj) => obj.id as string);
    return taskIds.length === 0 ? [] : this.#fetchCalendarEventsById(accountId, taskIds, CALENDAR_TASK_PROPERTIES, { timeZone });
  }
  async createCalendarTask(task: Partial<CalendarTask>, targetAccountId?: string): Promise<CalendarTask> {
    let accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const { '@type': _type, progressUpdated: _pu, id: _id, originalId: _oi, accountId: _ai, isShared: _is, ...taskData } = task as Partial<CalendarTask> & { progressUpdated?: string | null };
    if (!targetAccountId && taskData.calendarIds && Object.keys(taskData.calendarIds).length > 0) {
      // A task created in a shared calendar has to be created in the account
      // that owns the calendar. (#1204)
      const resolved = this.#resolveTaskCalendarIds(taskData.calendarIds);
      accountId = resolved.accountId;
      taskData.calendarIds = resolved.calendarIds;
    }
    const cleanTask = { ...prepareTaskDates(taskData), '@type': 'Task', uid: taskData.uid || generateUUID() };
    // A task moved to another login carries recurrenceRules, which Stalwart
    // drops under that name.
    cleanRecurrenceRules(cleanTask as Record<string, unknown>);

    debug.group('CalendarTask/create', 'tasks');
    debug.log('tasks', 'CalendarTask/create accountId', accountId);
    debug.log('tasks', 'CalendarTask/create outgoing payload', cleanTask);

    const response = await sendBatch(this.c.transport, [
      call("CalendarEvent/set", {
        accountId,
        sendSchedulingMessages: false,
        create: { "new-task": cleanTask },
      })
    ], this.c.calendarUsing());

    let result: JmapResult;
    try {
      // A method-level error (unknown calendar, missing capability) means
      // nothing was created.
      result = methodResult(response, "0", "CalendarEvent/set");
    } catch (error) {
      debug.groupEnd();
      throw error;
    }
    debug.log('tasks', 'CalendarTask/create raw set response', result);

    if (result.notCreated?.["new-task"]) {
      const error = result.notCreated["new-task"];
      debug.warn('tasks', 'CalendarTask/create REJECTED by server', error);
      debug.groupEnd();
      throw jmapSetError(error.description || "Failed to create task", error);
    }

    const createdId = result.created?.["new-task"]?.id;
    const serverCreated = result.created?.["new-task"];
    debug.log('tasks', 'CalendarTask/create server acknowledged', { createdId, serverCreated });

    if (!createdId) {
      debug.warn('tasks', 'CalendarTask/create no id in server response');
      debug.groupEnd();
      throw new Error("Failed to create task - no id returned");
    }

    // Read the task back with the task properties. It exists whatever the
    // read-back says: fall back to what was sent rather than report a failed
    // create, which a retry would duplicate.
    debug.log('calendar', 'CalendarTask/create re-fetching with task properties', { createdId, properties: [...CALENDAR_TASK_PROPERTIES] });
    let fetched: Record<string, unknown> | undefined;
    try {
      [fetched] = await this.#withCalendarTimeZone((timeZone) =>
        this.#fetchCalendarEventsById(accountId, [createdId], CALENDAR_TASK_PROPERTIES, { timeZone }));
    } catch (error) {
      debug.warn('tasks', 'CalendarTask/create could not read the created task back', error);
    }
    if (!fetched) debug.warn('tasks', 'CalendarTask/create returns the sent task for id', createdId);
    const created = this.#namespaceCalendarTask(normalizeCalendarTask({
      ...(fetched ?? { ...cleanTask, ...serverCreated, id: createdId }),
      '@type': 'Task' as const,
    } as CalendarTask), accountId);
    debug.groupEnd();
    return created;
  }
  /**
   * Updates a task and resolves to its id afterwards. Moving a task into a
   * calendar of another account (a shared calendar) recreates it there, so
   * the id changes. (#1204)
   */
  async updateCalendarTask(taskId: string, updates: Partial<CalendarTask>, targetAccountId?: string): Promise<string> {
    const source = targetAccountId ? { accountId: targetAccountId, id: taskId } : this.#splitCalendarObjectId(taskId);
    let patch = completeBareTaskDates(updates);
    if (!targetAccountId && patch.calendarIds) {
      const dest = this.#resolveTaskCalendarIds(patch.calendarIds);
      patch = { ...patch, calendarIds: dest.calendarIds };
      if (dest.accountId !== source.accountId) {
        return this.#moveCalendarTaskToAccount(source, dest.accountId, patch);
      }
    }
    await this.updateCalendarEvent(source.id, patch as unknown as Partial<CalendarEvent>, false, source.accountId);
    return taskId;
  }
  /**
   * Writes `X-APPLE-SORT-ORDER` for one or more tasks by reading each task's
   * live `iCalendar` from the server immediately before writing, building the
   * minimal `iCalendar/properties` (or whole `iCalendar` only when none exists)
   * patch from that fresh copy, and guarding the `CalendarEvent/set` with
   * `ifInState`. Retries up to 3 times on `stateMismatch` with a short pause,
   * then performs one final fresh read and writes without `ifInState`.
   *
   * Respects both `maxObjectsInGet` and `maxObjectsInSet`. When the server
   * accepts some updates before failing, the thrown error is marked partial so
   * callers refresh from the server instead of rolling every task back locally.
   */
  async batchSetTaskSortOrder(
    entries: Array<{ id: string; sortOrder: number | null }>,
    targetAccountId?: string,
  ): Promise<void> {
    if (entries.length === 0) return;
    const byAccount = new Map<string, Array<[string, number | null]>>();
    for (const entry of entries) {
      const source = targetAccountId
        ? { accountId: targetAccountId, id: entry.id }
        : this.#splitCalendarObjectId(entry.id);
      const list = byAccount.get(source.accountId) ?? [];
      list.push([source.id, entry.sortOrder]);
      byAccount.set(source.accountId, list);
    }
    const maxBatch = Math.max(1, Math.min(this.c.api.getMaxObjectsInGet(), this.c.api.getMaxObjectsInSet()));
    const STATE_MISMATCH_RETRIES = 3;
    const STATE_MISMATCH_PAUSE_MS = 50;
    let updatedCount = 0;

    const readFreshICalendar = async (
      accountId: string,
      ids: string[],
    ): Promise<{ state: string | undefined; byId: Map<string, JmapTaskICalendar | null | undefined>; notFound: Set<string> }> => {
      const res = await sendBatch(this.c.transport, [
        call("CalendarEvent/get", {
          accountId,
          ids,
          properties: ["id", "iCalendar"],
        }),
      ], this.c.calendarUsing(), { networkOnly: true });
      const got = methodResult(res, "0", "CalendarEvent/get");
      const list = (got.list as Array<{ id: string; iCalendar?: JmapTaskICalendar | null }> | undefined) ?? [];
      const notFound = new Set<string>((got.notFound as string[] | undefined) ?? []);
      const byId = new Map<string, JmapTaskICalendar | null | undefined>();
      for (const item of list) byId.set(item.id, item.iCalendar);
      const state = typeof got.state === "string" && got.state ? got.state : undefined;
      return { state, byId, notFound };
    };

    try {
      for (const [accountId, accountEntries] of byAccount) {
        for (const batch of batched(accountEntries, maxBatch)) {
          const ids = batch.map(([id]) => id);
          for (let attempt = 0; attempt <= STATE_MISMATCH_RETRIES; attempt++) {
            const { state, byId, notFound } = await readFreshICalendar(accountId, ids);
            const update: Record<string, Record<string, unknown>> = {};
            for (const [id, sortOrder] of batch) {
              if (notFound.has(id) || !byId.has(id)) continue;
              const patch = taskSortOrderPatch({ iCalendar: byId.get(id) }, sortOrder) as Record<string, unknown>;
              if (Object.keys(patch).length > 0) update[id] = patch;
            }
            if (Object.keys(update).length === 0) break;

            const useCondition = attempt < STATE_MISMATCH_RETRIES && state !== undefined;
            const response = await sendBatch(this.c.transport, [
              call("CalendarEvent/set", {
                accountId,
                ...(useCondition ? { ifInState: state } : {}),
                sendSchedulingMessages: false,
                update,
              }),
            ], this.c.calendarUsing(), { networkOnly: true });

            const methodErr = methodErrorOf(answerAt(response, 0));
            if (methodErr?.type === "stateMismatch" && attempt < STATE_MISMATCH_RETRIES) {
              await new Promise((r) => setTimeout(r, STATE_MISMATCH_PAUSE_MS));
              continue;
            }

            const result = methodResult(response, "0", "CalendarEvent/set");
            if (result.updated && typeof result.updated === "object") {
              updatedCount += Object.keys(result.updated as Record<string, unknown>).length;
            }
            const notUpdated = result.notUpdated as Record<string, { type?: string; description?: string; properties?: string[] }> | undefined;
            if (notUpdated && Object.keys(notUpdated).length > 0) {
              const first = Object.values(notUpdated)[0];
              const err = jmapSetError(first?.description || "Failed to update tasks", first);
              throw updatedCount > 0 ? markPartialTaskUpdateError(err) : err;
            }
            break;
          }
        }
      }
    } catch (error) {
      throw updatedCount > 0 ? markPartialTaskUpdateError(error) : error;
    }
  }
  /**
   * Reads a calendar object (event or task) fresh from the server with all
   * properties (including unknown JSCalendar properties), plus `iCalendar` and
   * `recurrenceOverrides` which Stalwart omits when `properties` is absent,
   * along with the account's current `CalendarEvent` state for `ifInState`.
   * Always hits the network (`networkOnly: true`).
   */
  async getCalendarObjectFull(
    id: string,
    targetAccountId?: string,
  ): Promise<{ object: Record<string, unknown>; state: string } | null> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const extraProps = ["id", "iCalendar", "recurrenceOverrides"];
    let original: Record<string, unknown> | undefined;
    let state = "";
    let extra: Record<string, unknown> | undefined;
    let extraFailed = false;

    if (this.c.api.getMaxCallsInRequest() >= 2) {
      const response = await sendBatch(this.c.transport, [
        call("CalendarEvent/get", { accountId, ids: [id] }, "0"),
        call("CalendarEvent/get", { accountId, ids: [id], properties: extraProps }, "1"),
      ], this.c.calendarUsing(), { networkOnly: true });
      const mainErr = methodErrorOf(answerAt(response, 0));
      if (mainErr) throw jmapError(mainErr.description || mainErr.type || "Failed to read calendar object", mainErr);
      const mainResult = resultOf(answerAt(response, 0), "CalendarEvent/get");
      state = typeof mainResult?.state === "string" ? mainResult.state : "";
      original = mainResult?.list?.[0] as Record<string, unknown> | undefined;
      if (methodErrorOf(answerAt(response, 1))) {
        extraFailed = true;
      } else {
        extra = resultOf(answerAt(response, 1), "CalendarEvent/get")?.list?.[0] as Record<string, unknown> | undefined;
      }
    } else {
      const fullRes = await sendBatch(this.c.transport, [
        call("CalendarEvent/get", { accountId, ids: [id] }, "0"),
      ], this.c.calendarUsing(), { networkOnly: true });
      const mainErr = methodErrorOf(answerAt(fullRes, 0));
      if (mainErr) throw jmapError(mainErr.description || mainErr.type || "Failed to read calendar object", mainErr);
      const mainResult = resultOf(answerAt(fullRes, 0), "CalendarEvent/get");
      state = typeof mainResult?.state === "string" ? mainResult.state : "";
      original = mainResult?.list?.[0] as Record<string, unknown> | undefined;
      if (original) {
        const extraRes = await sendBatch(this.c.transport, [
          call("CalendarEvent/get", { accountId, ids: [id], properties: extraProps }, "0"),
        ], this.c.calendarUsing(), { networkOnly: true });
        if (methodErrorOf(answerAt(extraRes, 0))) {
          extraFailed = true;
        } else {
          extra = resultOf(answerAt(extraRes, 0), "CalendarEvent/get")?.list?.[0] as Record<string, unknown> | undefined;
        }
      }
    }

    if (!original) return null;

    // A non-Stalwart server may reject `iCalendar` as an unknown property: fall back to overrides alone.
    if (extraFailed && !('recurrenceOverrides' in original)) {
      const ovRes = await sendBatch(this.c.transport, [
        call("CalendarEvent/get", { accountId, ids: [id], properties: ["id", "recurrenceOverrides"] }, "0"),
      ], this.c.calendarUsing(), { networkOnly: true });
      if (!methodErrorOf(answerAt(ovRes, 0))) {
        extra = resultOf(answerAt(ovRes, 0), "CalendarEvent/get")?.list?.[0] as Record<string, unknown> | undefined;
      }
    }

    const merged = { ...original };
    if (extra) {
      if (extra.iCalendar !== undefined && merged.iCalendar === undefined) {
        merged.iCalendar = extra.iCalendar;
      }
      if (extra.recurrenceOverrides && typeof extra.recurrenceOverrides === 'object') {
        if (!merged.recurrenceOverrides || typeof merged.recurrenceOverrides !== 'object') {
          merged.recurrenceOverrides = extra.recurrenceOverrides;
        } else {
          // Call 0 without `properties` omits `iCalendar` inside overrides too: merge any missing fields per override.
          const mergedOvs = { ...(merged.recurrenceOverrides as Record<string, Record<string, unknown>>) };
          for (const [k, ov] of Object.entries(extra.recurrenceOverrides as Record<string, Record<string, unknown>>)) {
            if (!ov || typeof ov !== 'object') continue;
            mergedOvs[k] = mergedOvs[k] ? { ...ov, ...mergedOvs[k], ...(ov.iCalendar !== undefined && mergedOvs[k].iCalendar === undefined ? { iCalendar: ov.iCalendar } : {}) } : ov;
          }
          merged.recurrenceOverrides = mergedOvs;
        }
      }
    }
    return { object: merged, state };
  }
  /** Queries the server (never the offline store) for object ids with the given `uid`, optionally scoped to one calendar. */
  async findCalendarObjectIdsByUid(
    uid: string,
    targetAccountId?: string,
    options?: { inCalendar?: string },
  ): Promise<string[]> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const filter: Record<string, unknown> = options?.inCalendar
      ? { uid, inCalendar: options.inCalendar }
      : { uid };
    const response = await sendBatch(this.c.transport, [
      call("CalendarEvent/query", { accountId, filter }, "0"),
    ], this.c.calendarUsing(), { networkOnly: true });
    const result = methodResult(response, "0", "CalendarEvent/query");
    return (result.ids as string[] | undefined) ?? [];
  }
  /**
   * Creates a raw calendar object payload with `sendSchedulingMessages: false`
   * and `networkOnly: true`, throwing a server-refusal-marked error when the
   * server rejects the create.
   */
  async createCalendarObjectRaw(
    payload: Record<string, unknown>,
    targetAccountId?: string,
    createKey = "new-event",
  ): Promise<{ id: string }> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const response = await sendBatch(this.c.transport, [
      call("CalendarEvent/set", {
        accountId,
        sendSchedulingMessages: false,
        create: { [createKey]: this.#written(payload) },
      }, "0"),
    ], this.c.calendarUsing(), { networkOnly: true });
    const methodErr = methodErrorOf(answerAt(response, 0));
    if (methodErr) {
      throw markServerRefusal(jmapError(methodErr.description || methodErr.type || "Failed to create calendar object", methodErr));
    }
    const result = resultOf(answerAt(response, 0), "CalendarEvent/set");
    if (result?.notCreated?.[createKey]) {
      const err = result.notCreated[createKey];
      throw markServerRefusal(jmapSetError(err.description || err.type || "Failed to create calendar object", err));
    }
    const createdId = result?.created?.[createKey]?.id;
    if (!createdId) {
      throw new Error("Failed to create calendar object - no id returned");
    }
    return { id: createdId };
  }
  /**
   * Destroys a calendar object with `sendSchedulingMessages: false` and
   * `networkOnly: true`, optionally guarded by `ifInState`, marking explicit
   * server refusals so callers can tell them apart from lost network responses.
   */
  async destroyCalendarObjectRaw(
    id: string,
    targetAccountId?: string,
    options?: { ifInState?: string },
  ): Promise<void> {
    const accountId = targetAccountId || this.c.api.getCalendarsAccountId();
    const response = await sendBatch(this.c.transport, [
      call("CalendarEvent/set", {
        accountId,
        sendSchedulingMessages: false,
        ...(options?.ifInState ? { ifInState: options.ifInState } : {}),
        destroy: [id],
      }, "0"),
    ], this.c.calendarUsing(), { networkOnly: true });
    const methodErr = methodErrorOf(answerAt(response, 0));
    if (methodErr) {
      throw markServerRefusal(jmapError(methodErr.description || methodErr.type || "Failed to delete calendar object", methodErr));
    }
    const result = resultOf(answerAt(response, 0), "CalendarEvent/set");
    if (result?.notDestroyed?.[id]) {
      const err = result.notDestroyed[id];
      throw markServerRefusal(jmapSetError(err.description || err.type || "Failed to delete calendar object", err));
    }
    if (!result) {
      throw new Error("Failed to delete calendar object");
    }
    if (!Array.isArray(result.destroyed) || !result.destroyed.includes(id)) {
      throw new Error("Failed to delete calendar object - destroy not confirmed");
    }
  }
  // JMAP has no cross-account CalendarEvent move: read fresh, create in the
  // destination account, verify, then destroy the original.
  async #moveCalendarTaskToAccount(
    source: { accountId: string; id: string },
    destAccountId: string,
    patch: Partial<CalendarTask>,
  ): Promise<string> {
    const destCalId = Object.entries(patch.calendarIds ?? {}).find(([, v]) => v)?.[0];
    if (!destCalId) throw new Error("Destination calendar is required");
    const stepClient = {
      getCalendarObjectFull: (id: string, accountId?: string) => this.getCalendarObjectFull(id, accountId),
      findCalendarObjectIdsByUid: (uid: string, accountId?: string, options?: { inCalendar?: string }) =>
        this.findCalendarObjectIdsByUid(uid, accountId, options),
      createCalendarObjectRaw: (payload: Record<string, unknown>, accountId?: string, key?: string) =>
        this.createCalendarObjectRaw(payload, accountId, key),
      destroyCalendarObjectRaw: (id: string, accountId?: string, options?: { ifInState?: string }) =>
        this.destroyCalendarObjectRaw(id, accountId, options),
      copyBlobs: this.c.api.copyBlobs ? (...args: Parameters<IJMAPClient['copyBlobs']>) => this.c.api.copyBlobs(...args) : undefined,
      fetchBlob: this.c.api.fetchBlob ? (...args: Parameters<IJMAPClient['fetchBlob']>) => this.c.api.fetchBlob(...args) : undefined,
      uploadBlob: this.c.api.uploadBlob ? (...args: Parameters<IJMAPClient['uploadBlob']>) => this.c.api.uploadBlob(...args) : undefined,
      isOfflineOnly: () => Boolean(this.c.offlineOnly),
      getServerUrl: () => this.c.serverUrl,
      getUsername: () => this.c.username,
      getAccountId: () => this.c.api.getAccountId(),
    } as unknown as IJMAPClient;

    const { moveCalendarObjectAcrossAccounts } = await import("./calendar-move");
    const fetchCalendarDefaults = async (accountId: string, calendarId: string) => {
      try {
        const res = await sendBatch(this.c.transport, [
          call("Calendar/get", {
            accountId,
            ids: [calendarId],
            properties: ["id", "name", "defaultAlertsWithTime", "defaultAlertsWithoutTime"],
          }, "0"),
        ], this.c.calendarUsing(), { networkOnly: true });
        const list = resultOf(answerAt(res, 0), "Calendar/get")?.list as Array<{
          name?: string;
          defaultAlertsWithTime?: Calendar["defaultAlertsWithTime"];
          defaultAlertsWithoutTime?: Calendar["defaultAlertsWithoutTime"];
        }> | undefined;
        return list?.[0] ?? null;
      } catch {
        return null;
      }
    };
    const result = await moveCalendarObjectAcrossAccounts(
      { client: stepClient, accountId: source.accountId, id: source.id },
      { client: stepClient, accountId: destAccountId, calendarId: destCalId },
      {
        kind: "task",
        patch: patch as Record<string, unknown>,
        resolveCalendarDefaults: async (sourceCalId) => {
          const [sourceCalendar, destCalendar] = await Promise.all([
            sourceCalId ? fetchCalendarDefaults(source.accountId, sourceCalId) : Promise.resolve(null),
            fetchCalendarDefaults(destAccountId, destCalId),
          ]);
          return { sourceCalendar, destCalendar };
        },
      },
    );
    return destAccountId === this.c.api.getCalendarsAccountId()
      ? result.createdId
      : scopedId(destAccountId, result.createdId);
  }
  async deleteCalendarTask(taskId: string, targetAccountId?: string): Promise<void> {
    const target = targetAccountId ? { accountId: targetAccountId, id: taskId } : this.#splitCalendarObjectId(taskId);
    await this.deleteCalendarEvent(target.id, false, target.accountId);
  }
}
