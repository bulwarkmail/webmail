"use client";

import { toast } from "@/stores/toast-store";
import { isHtmlDescription, plainDescriptionFields } from "@/lib/calendar-description";
import { joinLineFields, joinLineLink } from "@/lib/calendar-join-line";
import { locationsWithName } from "@/lib/calendar-event-normalization";
import { parseISO } from "date-fns";
import type { CalendarEvent, CalendarLink } from "@/lib/jmap/types";
import { withTypeFromName } from "@/lib/media-type";
import { buildAllDayDuration, getEventEndDate, getEventStartDate } from "@/lib/calendar-utils";
import { compareWall, wallFields, zoneFieldsToDisplay } from "@/lib/event-time-zone";
import { sameRecurrenceRules } from "@/lib/recurrence-rule";
import { hasGuestsWithoutOrganizer, participantFieldsToSave } from "@/lib/calendar-participants";
import { attendeeChanges, changesWhen, tellsGuests, type EditorAttendee, type EventEditorState } from "@/lib/recurrence-series-changes";
import { eventLengthMs } from "@/lib/calendar-event-length";
import { generateUUID } from "@/lib/uuid";
import { confirmInvitationRecipients } from "@/lib/outgoing/external-recipients";
import { calendarFormHooks, type CalendarEventFormSavePatch } from "@/lib/plugin-hooks";
import { attachmentLink, linksWithAttachmentChanges } from "@/lib/calendar-attachments";
import { selectedRecurrenceRule } from "@/components/calendar/recurrence-field";
import type { EventDraft } from "@/components/calendar/event-modal";
import { formEnd, formStart, savedStatusFields, timedFormDuration } from "@/lib/calendar-event-form-values";
import { buildAlertsPatch } from "@/lib/calendar-event-form-alerts";
import { blankContactKeywords } from "@/lib/contacts/keywords";
import { shiftWallClock } from "@/lib/calendar-event-time";
import { calendarAddressKey } from "@/lib/calendar-address";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";

function virtualLocations(uri: string): CalendarEvent["virtualLocations"] {
  return {
    vl1: { "@type": "VirtualLocation", name: null, description: null, uri, features: null },
  };
}

function eventTiming(form: EventDraft) {
  const { event } = form.props;
  const { defaultEventLength } = form.display;
  // The end on the start's clock: one in a zone of its own is the same moment there.
  const { timeZone, endZone, startDate, startTime, zoneEnd: { endDate, endTime }, allDay } = form.when;
  const { initialForm } = form.discard;

  const startStr = formStart(startDate, startTime, allDay);

  const start = allDay ? parseISO(startStr) : new Date(startStr);
  let duration: string;
  // The last day of an all-day event, the end of a timed one.
  let end: Date;
  let timedWhen: { start: Date; end: Date } | undefined;

  if (allDay) {
    let inclusiveEnd = new Date(`${endDate}T00:00:00`);
    if (inclusiveEnd < start) {
      inclusiveEnd = new Date(start);
    }
    duration = buildAllDayDuration(start, inclusiveEnd);
    end = inclusiveEnd;
  } else {
    // Clock fields, not Dates: see wallFields.
    const startWall = wallFields(startDate, startTime);
    let endWall = wallFields(endDate, endTime);
    // An end at or before the start becomes the default length - but an
    // event that lasts no time (a deadline, a reminder) keeps doing so.
    const lastedNoTime = !!event && !event.showWithoutTime
      && getEventEndDate(event).getTime() === getEventStartDate(event).getTime();
    const order = compareWall(endWall, startWall);
    if (order < 0 || (order === 0 && !lastedNoTime)) {
      endWall = shiftWallClock(startWall, 0, eventLengthMs(defaultEventLength) / 1000);
    }
    // Exact time in the event's zone, not the browser's; for a series the time on its clock.
    const { series } = form.discard;
    const forSeries = !!selectedRecurrenceRule(form.repeat.recurrence, form.repeat.customRule)
      && !(series.repeats && series.scope === "this");
    const original = forSeries && !series.repeats ? undefined : event?.duration;
    duration = timedFormDuration(startWall, endWall, timeZone, original, forSeries);
    // The fields are the wall clock in the form's zone: the event's own, so
    // an edit keeps it, or the one the user picked.
    end = zoneFieldsToDisplay(endWall, timeZone);
    timedWhen = { start: zoneFieldsToDisplay(startWall, timeZone), end };
  }

  // The editor state below is in display dates, as the rest of the calendar.
  const when = {
    allDay,
    start: allDay ? start : timedWhen!.start,
    end: allDay ? end : timedWhen!.end,
  };
  const timeZoneChanged = !!event && !allDay && timeZone !== initialForm.timeZone;
  // Another end zone puts the end on another clock: a change of the time too.
  const endTimeZoneChanged = !!event && endZone !== initialForm.endTimeZone;
  return { startStr, duration, when, timeZoneChanged, endTimeZoneChanged };
}

function eventDetails(form: EventDraft, { startStr, duration, endTimeZoneChanged }: ReturnType<typeof eventTiming>) {
  const { event } = form.props;
  const { seed } = form.display;
  const { userIsOrganizer } = form.permissions;
  const {
    title, eventDescription, description, location, virtualLocation, timeZone, endZone, allDay, freeBusyStatus,
    privacy, status, color, keywordsStr, categoryDraft,
  } = form.when;
  const { calendarId, privacyEditable } = form.calendar;
  const { knownCategories } = form.categories;
  const { initialForm, series } = form.discard;

  const trimmedTitle = title.trim();
  const trimmedDescription = description.trim();

  const data: Partial<CalendarEvent> = {
    title: trimmedTitle,
    start: startStr,
    duration,
    timeZone: allDay ? null : timeZone,
    // Stalwart 1.4 takes a `false` where there was none for a change, on a meeting
    // made with 1.3, and mails every guest. A series is compared on its way out.
    ...(allDay || !event || event.showWithoutTime || series.repeats ? { showWithoutTime: allDay } : {}),
    calendarIds: { [calendarId]: true },
    ...savedStatusFields(event, {
      freeBusyStatus,
      privacy: privacyEditable ? privacy : undefined,
      status: userIsOrganizer ? status : undefined,
    }),
  };
  // The end's own zone: for a new event only when it has one, for an edit
  // only when it changed (null goes back to the start's), as Stalwart mails
  // the guests about a change. All-day has none.
  if (event ? endTimeZoneChanged : !!endZone) data.endTimeZone = endZone;
  // Sent only when it changed; null goes back to the calendar's colour.
  if (event ? color !== (event.color || null) : !!color) data.color = color;
  // The categories too, so a save leaves alone what other clients set (#1820).
  // Blank ones (iOS) stay; a typed one that matches a known category takes
  // its spelling.
  const keywords: Record<string, boolean> = blankContactKeywords(event?.keywords ?? undefined);
  for (const name of keywordsStr.split(",").map((k) => k.trim()).filter(Boolean)) keywords[name] = true;
  for (const name of categoryDraft.split(",").map((k) => k.trim()).filter(Boolean)) {
    keywords[knownCategories.find((k) => k.toLowerCase() === name.toLowerCase()) ?? name] = true;
  }
  const hasKeywords = Object.keys(keywords).length > 0;
  if (event ? keywordsStr !== initialForm.keywordsStr || !!categoryDraft.trim() : hasKeywords) {
    data.keywords = hasKeywords ? keywords : null;
  }

  // The empty string is how a description gets cleared. Where there was none it
  // is a change to the meeting, which Stalwart mails to every guest, and a new
  // event gets a `DESCRIPTION:` with nothing after it, which invitation e-mails
  // render as a "Description" heading over blank space.
  // An HTML description the user did not touch stays as it was; one they
  // edited is saved as the plain text it now is.
  const keepsHtml = !!seed && isHtmlDescription(seed) && trimmedDescription === eventDescription.trim();
  if ((trimmedDescription || event?.description) && !keepsHtml) {
    Object.assign(data, plainDescriptionFields(event, trimmedDescription));
  } else if (keepsHtml && !event) {
    // A copy keeps the formatted description it was made from.
    data.description = seed.description;
    data.descriptionContentType = seed.descriptionContentType;
  }

  if (!event) {
    data.uid = generateUUID();
  }

  if (location.trim()) {
    data.locations = locationsWithName(location.trim(), seed?.locations);
  } else if (event && event.locations && Object.keys(event.locations).length > 0) {
    data.locations = null;
  }

  if (virtualLocation.trim()) {
    data.virtualLocations = virtualLocations(virtualLocation.trim());
  } else if (event && event.virtualLocations && Object.keys(event.virtualLocations).length > 0) {
    data.virtualLocations = null;
  }
  return data;
}

function applyRecurrenceAndAlerts(form: EventDraft, data: Partial<CalendarEvent>) {
  const { event, calendars } = form.props;
  const { calendarId } = form.calendar;
  const { recurrence, customRule, initialRecurrenceRef } = form.repeat;
  const { useDefaultAlerts, preservedAlerts, alertRows, defaultAlerts } = form.alerts;

  const rule = selectedRecurrenceRule(recurrence, customRule);
  if (rule) {
    data.recurrenceRules = [rule];
  } else if (event && event.recurrenceRules?.length) {
    data.recurrenceRules = null;
    if (event.recurrenceOverrides) data.recurrenceOverrides = null;
    if (event.excludedRecurrenceRules) data.excludedRecurrenceRules = null;
  }

  if (useDefaultAlerts) {
    data.useDefaultAlerts = true;
    // Stalwart copies the calendar's defaults into a new event itself
    // (sending alerts too would double them), but setting the flag on an
    // update keeps whatever alerts the event had, so updates carry them.
    if (event) data.alerts = defaultAlerts ? structuredClone(defaultAlerts) : null;
  } else {
    const defaultAlertIds = calendars
      .filter((c) => c.id === calendarId || event?.calendarIds?.[c.id])
      .flatMap((c) => [...Object.keys(c.defaultAlertsWithTime ?? {}), ...Object.keys(c.defaultAlertsWithoutTime ?? {})]);
    Object.assign(data, buildAlertsPatch(event, alertRows, preservedAlerts, defaultAlertIds));
  }

  // A rule the user did not touch is no change, however the server spells it.
  const initial = initialRecurrenceRef.current;
  return !!event && (recurrence !== initial.recurrence || customRule !== initial.customRule)
    && !sameRecurrenceRules(event.recurrenceRules, data.recurrenceRules === undefined ? event.recurrenceRules : data.recurrenceRules);
}

/** Resolves with the meeting link a plugin put in, or null when none did. */
async function applyFormPlugins(
  form: EventDraft, data: Partial<CalendarEvent>, startStr: string, effectiveAttendees: EditorAttendee[],
) {
  const { event } = form.props;
  // The end on the start's clock, as `start` is: plugins know one zone.
  const { title, description, location, virtualLocation, zoneEnd: { endDate, endTime }, allDay } = form.when;
  const { calendarId } = form.calendar;

  const pluginPatch = await calendarFormHooks.onCalendarEventFormSave.transform<
    CalendarEventFormSavePatch
  >(
    {},
    {
      title: title.trim(),
      description: description.trim(),
      start: startStr,
      end: formEnd(endDate, endTime, allDay),
      isAllDay: allDay,
      location,
      virtualLocation,
      calendarId,
      uid: data.uid ?? event?.uid,
      attendees: effectiveAttendees.map((a) => a.email),
    },
  );
  if (pluginPatch && typeof pluginPatch.virtualLocation === "string") {
    if (pluginPatch.virtualLocation.trim()) {
      data.virtualLocations = virtualLocations(pluginPatch.virtualLocation.trim());
    } else if (event) {
      data.virtualLocations = null;
    } else {
      delete data.virtualLocations;
    }
    return pluginPatch.virtualLocation.trim();
  }
  return null;
}

async function applyAttachments(form: EventDraft, data: Partial<CalendarEvent>) {
  const { event } = form.props;
  const { t } = form.display;
  const { removedAttachments, pendingAttachments, attachTarget } = form.files;

  if (pendingAttachments.length > 0 || removedAttachments.length > 0) {
    let added: CalendarLink[] = [];
    if (pendingAttachments.length > 0) {
      try {
        if (!attachTarget) throw new Error("Not connected");
        added = await Promise.all(pendingAttachments.map(async ({ file }) => attachmentLink(
          await attachTarget.client.uploadBlob(withTypeFromName(file), { accountId: attachTarget.accountId, noHold: true }),
          file.name,
        )));
      } catch {
        toast.error(t("attachments.upload_failed"));
        return false;
      }
    }
    const links = linksWithAttachmentChanges(event?.links, removedAttachments, added);
    if (links !== undefined) data.links = links;
  }
  return true;
}

export async function saveEvent(form: EventDraft) {
  const { event, calendars, isSubscriptionCalendar, onSave, currentUserEmails } = form.props;
  const { t, tReminders, seed, describeError } = form.display;
  const { userIsOrganizer, resolveContactName } = form.permissions;
  const { title, description, location, virtualLocation, setVirtualLocation } = form.when;
  const { series, closeSaved, hasOtherChanges } = form.discard;
  const {
    isSaving, setIsSaving, savingRef, initialAttendees, attendees, sendInvitations, organizerOnBehalf,
    participantInputRef,
  } = form.guests;

  // No title is fine, as in the quick editor: the screen says "(No title)" (pim-p3-12).
  const trimmedTitle = title.trim();
  if (isSaving || savingRef.current) return;
  if (trimmedTitle.length > 500 || description.trim().length > 10000 || location.trim().length > 500) {
    // This guard returned silently, so a rejected save was indistinguishable from a dead
    // button. The fields also enforce their limits via maxLength, so this is a backstop —
    // but if it ever fires, say so.
    toast.error(t("notifications.event_error"));
    return;
  }

  const pendingAttendee = participantInputRef.current?.flush() ?? null;
  const effectiveAttendees = pendingAttendee ? [...attendees, pendingAttendee] : attendees;

  const timing = eventTiming(form);
  const { startStr, when, timeZoneChanged, endTimeZoneChanged } = timing;
  const data = eventDetails(form, timing);
  const ruleChanged = applyRecurrenceAndAlerts(form, data);

  // An invitation can arrive without an organizer. Saving its existing
  // guests would make the user the organizer, even on a colour change.
  const saveGuests = userIsOrganizer && (!event || !hasGuestsWithoutOrganizer(event)
    || attendeeChanges(initialAttendees, effectiveAttendees).changed);
  if (saveGuests) {
    Object.assign(data, participantFieldsToSave(event, effectiveAttendees, {
      userEmail: currentUserEmails[0],
      userEmails: currentUserEmails,
      organizer: organizerOnBehalf,
      resolveName: resolveContactName,
      rescheduled: !!event && (changesWhen(event, when) || timeZoneChanged || endTimeZoneChanged || (ruleChanged && !event.recurrenceId)),
    }));
  }

  const movingAcrossAccounts = form.calendar.isCrossAccountMove;

  // Plugin form-save hook: a handler may refresh form-derived values
  // (currently the virtual-location link) in the same save that sends
  // scheduling messages, so invites carry what plugins set here rather
  // than a stale value from before the save.
  // The handlers can take seconds (a plugin minting a meeting room), so the
  // save counts as in flight from here: a second click or Ctrl+Enter must
  // not start another save, which for a new event would create a second
  // copy (fresh uid) and send its invitations twice.
  savingRef.current = true;
  setIsSaving(true);
  try {
    // For cross-account moves, check every condition that can refuse the move
    // against the fresh server event (including master overrides, custom time
    // zones, post-edit privacy, destination UID, and both accounts' connectivity)
    // BEFORE running plugins, uploading attachments, or saving any edit.
    let preflightMaster: CalendarEvent | undefined;
    let preflightChecked = false;
    if (movingAcrossAccounts && event) {
      try {
        const { preflightCrossAccountEventMove } = await import("@/lib/jmap/calendar-move");
        const authClient = useAuthStore.getState().client;
        const preflight = await preflightCrossAccountEventMove({
          client: authClient,
          event,
          destCalendarId: form.calendar.calendarId,
          calendars,
          isSubscriptionCalendar: isSubscriptionCalendar ?? (() => false),
          userEmails: currentUserEmails,
          updates: data,
          scope: series.repeats ? series.scope : undefined,
          loadedEvents: useCalendarStore.getState().events,
        });
        preflightMaster = preflight.targetEvent;
        preflightChecked = Boolean(authClient);
      } catch (error) {
        toast.error(describeError(error, t("notifications.event_move_error")));
        return;
      }
    }

    // A pure cross-account move copies the event on the server unchanged:
    // skip form plugins and attachment uploads unless other fields changed.
    let effectiveOtherChanges = hasOtherChanges;
    if (!movingAcrossAccounts || hasOtherChanges) {
      const pluginLink = await applyFormPlugins(form, data, startStr, effectiveAttendees);
      if (pluginLink !== null && pluginLink !== virtualLocation.trim()) {
        effectiveOtherChanges = true;
      }
      if (series.repeats && !series.scoped) {
        // A link a plugin puts in as it saves is a change like a typed one: the form
        // takes it, and asks which occurrences get it.
        if (pluginLink !== null && pluginLink !== virtualLocation.trim()) {
          setVirtualLocation(pluginLink);
          return;
        }
        if (!series.seriesWide) {
          savingRef.current = false;
          setIsSaving(false);
          form.props.onSavingChange?.(false);
          closeSaved();
          return;
        }
      }
    }

    const shouldSendScheduling = !movingAcrossAccounts && saveGuests && effectiveAttendees.length > 0 && sendInvitations;
    // Invitations are mail too: newly invited people outside the
    // organisation get the same confirm as a message (Back keeps the
    // editor open, nothing saved).
    if (shouldSendScheduling) {
      const known = new Set(initialAttendees.map((a) => calendarAddressKey(a.email)));
      const invited = effectiveAttendees.map((a) => a.email).filter((email) => email && !known.has(calendarAddressKey(email)));
      if (!(await confirmInvitationRecipients(invited))) return;
    }
    if (!movingAcrossAccounts || effectiveOtherChanges) {
      if (!await applyAttachments(form, data)) return;
    }
    const editor: EventEditorState = {
      initialAttendees,
      attendees: effectiveAttendees,
      when,
      ruleChanged,
      ...(timeZoneChanged ? { timeZoneChanged } : {}),
      ...(endTimeZoneChanged ? { endTimeZoneChanged } : {}),
      ...(organizerOnBehalf ? { organizer: organizerOnBehalf } : {}),
    };
    // The meeting link as the description's last line, only with a save the
    // guests hear of anyway. A series gets it where its scope is worked out.
    if (saveGuests && tellsGuests(event, data, editor)) {
      const word = tReminders("join");
      if (series.repeats) editor.joinWord = word;
      else Object.assign(data, joinLineFields({ ...event, ...data }, {
        known: [joinLineLink(seed)], word, hasGuests: effectiveAttendees.length > 0,
      }));
    }
    await onSave(
      data,
      shouldSendScheduling,
      editor,
      series.repeats ? series.scope : undefined,
      movingAcrossAccounts
        ? { hasOtherChanges: effectiveOtherChanges, preflightMaster, preflightChecked }
        : undefined,
    );
  } finally {
    savingRef.current = false;
    setIsSaving(false);
  }
}
