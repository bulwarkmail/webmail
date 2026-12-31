"use client";

import { useRef } from "react";
import { flushSync } from "react-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { TimeField } from "@/components/ui/time-field";
import { EventDateField } from "./event-date-field";
import {
  Users,
  Pencil,
  Clock,
  MapPin,
  Video,
  Repeat,
  Bell,
  AlignLeft,
  AlertTriangle,
  Paperclip,
  Globe,
  X,
  Calendar as CalendarIcon,
} from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import type { CalendarEvent } from "@/lib/jmap/types";
import { AlertListEditor, AlertSummary } from "./alert-list-editor";
import { RecurrenceEditor } from "./recurrence-editor";
import { sanitizeColor } from "@/lib/calendar-event-color";
import { CalendarColorPicker } from "@/components/settings/calendar-management-settings";
import { displayNow } from "@/lib/timezone";
import { TimeZonePicker } from "@/components/settings/time-zone-picker";
import { formStart, formEnd } from "@/lib/calendar-event-form-values";
import { parseDurationSeconds } from "@/lib/calendar-duration";
import { countDates, generateDates } from "@/lib/recurrence-dates";
import { displayToZoneWall } from "@/lib/event-time-zone";
import { timeZoneCity } from "@/lib/time-zone-choices";
import { ResourceFinder } from "./resource-finder";
import { ParticipantInput } from "./participant-input";
import { SchedulingTimeline } from "./scheduling-assistant";
import { CalendarSelect } from "@/components/calendar/calendar-select";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { linkCallback } from "@/lib/plugin-sandbox/slot-callbacks";
import { PluginEventActions, formMeetingLink } from "./plugin-event-actions";
import { cn } from "@/lib/cn";
import { EventAttachmentList } from "./event-attachments";
import { RecurrenceSelect, selectedRecurrenceRule } from "@/components/calendar/recurrence-field";
import type { EventForm } from "@/components/calendar/event-modal";
import { CategoryComboBox } from "@/components/contacts/category-combo-box";
import { useTranslations } from "next-intl";

/**
 * One line of the editor: the field's icon in the gutter, the field beside
 * it. The icon stands in for the label, which screen readers still get.
 */
function FormRow({ icon: Icon, children }: { icon: React.ComponentType<{ className?: string; "aria-hidden"?: boolean | "true" | "false" }>; children: React.ReactNode }) {
  return (
    <div className="flex items-start gap-3">
      <Icon data-field-icon="" className="mt-3 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      <div className="min-w-0 flex-1">{children}</div>
    </div>
  );
}

const selectClass = "w-full rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-hidden";
const linkClass = "text-sm text-blue-600 underline-offset-2 hover:underline focus-visible:underline dark:text-blue-400";

function EventTimeFields({ form }: { form: EventForm }) {
  const { t, labelFor, tEvent, timeFormat } = form.display;
  const {
    userTimeZone, handleTimeZoneChange, showZonePicker, setShowZonePicker, startDate, startTime, endDate,
    endTime, allDay, handleAllDayChange, fieldZone, formYourTimes, handleStartDateChange,
    handleStartTimeChange, endDateShown, handleEndDateChange, handleEndTimeChange, endZone, endFieldZone,
    showEndZonePicker, setShowEndZonePicker, handleEndTimeZoneChange,
  } = form.when;
  const {
    recurrence, customRule, showRecurrenceEditor, setShowRecurrenceEditor, handleRecurrenceEditorSave,
    handleRecurrenceEditorCancel,
  } = form.repeat;
  const { conflictWarnings } = form.availability;
  const startZoneRef = useRef<HTMLButtonElement>(null);
  const addEndZoneRef = useRef<HTMLButtonElement>(null);
  // One zone picker at a time.
  const openStartZonePicker = () => { setShowEndZonePicker(false); setShowZonePicker(true); };
  const openEndZonePicker = () => { setShowZonePicker(false); setShowEndZonePicker(true); };
  const pickEndZone = (zone: string | null) => {
    if (zone && zone !== fieldZone) return handleEndTimeZoneChange(zone);
    // Back to the start's zone: what was pressed goes away, the focus stays beside it.
    flushSync(() => handleEndTimeZoneChange(null));
    (startZoneRef.current ?? addEndZoneRef.current)?.focus();
  };
  const timeFieldClass = "rounded-md border border-input bg-background px-3 py-2 text-sm focus:outline-hidden";
  const timeWidth = timeFormat === "12h" ? "w-24" : "w-[4.5rem]";
  return (
    <FormRow icon={Clock}>
      {allDay ? (
        <div className="flex items-center gap-2">
          <EventDateField hideLabel className="min-w-0 flex-1" id={labelFor("start_date")} label={t("form.start_date")} value={startDate} onChange={handleStartDateChange} />
          <span aria-hidden="true" className="text-muted-foreground">–</span>
          <EventDateField hideLabel className="min-w-0 flex-1" id={labelFor("end_date")} label={t("form.end_date")} value={endDate} onChange={handleEndDateChange} />
        </div>
      ) : endDateShown ? (
        <div className="space-y-2">
          <div className="flex flex-wrap items-center gap-2" data-event-time-row="">
            <EventDateField hideLabel className="min-w-[8.5rem] max-sm:min-w-[10.5rem] flex-1" id={labelFor("start_date")} label={t("form.start_date")} value={startDate} onChange={handleStartDateChange} />
            <label htmlFor={labelFor("start_time")} className="sr-only">{t("form.start_time")}</label>
            <TimeField id={labelFor("start_time")} data-event-time-field={timeFormat} value={startTime} onChange={handleStartTimeChange} className={cn(timeFieldClass, "w-24")} />
          </div>
          <div className="flex flex-wrap items-center gap-2" data-event-time-row="">
            <EventDateField hideLabel className="min-w-[8.5rem] max-sm:min-w-[10.5rem] flex-1" id={labelFor("end_date")} label={t("form.end_date")} value={endDate} onChange={handleEndDateChange} />
            <label htmlFor={labelFor("end_time")} className="sr-only">{t("form.end_time")}</label>
            <TimeField id={labelFor("end_time")} data-event-time-field={timeFormat} value={endTime} onChange={handleEndTimeChange} className={cn(timeFieldClass, "w-24")} />
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-2" data-event-time-row="">
          <EventDateField hideLabel className="min-w-[8.5rem] max-sm:min-w-[10.5rem] flex-1" id={labelFor("start_date")} label={t("form.start_date")} value={startDate} onChange={handleStartDateChange} />
          <div className="flex items-center gap-2">
            <label htmlFor={labelFor("start_time")} className="sr-only">{t("form.start_time")}</label>
            <TimeField id={labelFor("start_time")} data-event-time-field={timeFormat} value={startTime} onChange={handleStartTimeChange} className={cn(timeFieldClass, timeWidth)} />
            <span aria-hidden="true" className="text-muted-foreground">–</span>
            <label htmlFor={labelFor("end_time")} className="sr-only">{t("form.end_time")}</label>
            <TimeField id={labelFor("end_time")} data-event-time-field={timeFormat} value={endTime} onChange={handleEndTimeChange} className={cn(timeFieldClass, timeWidth)} />
          </div>
        </div>
      )}

      {/* All day, the zone the times are on (pim-2) and the repeat rule:
          one line of small controls under the times. A floating event
          has no zone. */}
      <div className="mt-2 flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
        <label className="flex min-h-8 cursor-pointer items-center gap-1.5 hover:text-foreground">
          <input
            type="checkbox"
            id="allDay"
            checked={allDay}
            onChange={(e) => handleAllDayChange(e.target.checked)}
            className="rounded border-input"
          />
          {t("events.all_day")}
        </label>
        {fieldZone && !showZonePicker && (
          <button
            type="button"
            ref={startZoneRef}
            onClick={openStartZonePicker}
            aria-label={tEvent("time_zone_line", { zone: timeZoneCity(fieldZone) })}
            data-testid="event-time-zone"
            className={cn("flex min-h-8 items-center gap-1 rounded-sm hover:text-foreground", fieldZone !== userTimeZone && "text-foreground")}
          >
            <Globe className="h-4 w-4" aria-hidden="true" />
            {timeZoneCity(fieldZone)}
          </button>
        )}
        {/* The zone the event ends in, when it is another (a flight). */}
        {endZone && !showEndZonePicker && (
          <span className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={openEndZonePicker}
              aria-label={tEvent("end_time_zone_line", { zone: timeZoneCity(endZone) })}
              data-testid="event-end-time-zone"
              className="flex min-h-8 items-center gap-1 rounded-sm text-foreground"
            >
              <Globe className="h-4 w-4" aria-hidden="true" />
              {timeZoneCity(endZone)}
            </button>
            <IconButton label={tEvent("use_start_time_zone")} onClick={() => pickEndZone(null)} data-testid="event-end-time-zone-clear" className="text-muted-foreground">
              <X />
            </IconButton>
          </span>
        )}
        <span className="flex min-h-8 min-w-0 items-center gap-1">
          <Repeat className="h-4 w-4 shrink-0" aria-hidden="true" />
          <label htmlFor={labelFor("recurrence")} className="sr-only">{t("recurrence.title")}</label>
          <RecurrenceSelect
            id={labelFor("recurrence")}
            field={form.repeat}
            className={cn(
              "min-w-0 max-w-[16rem] cursor-pointer truncate appearance-none rounded-sm bg-transparent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring [&>option]:bg-background [&>option]:text-foreground",
              recurrence !== "none" && "text-foreground",
            )}
          />
          {recurrence === "custom" && !showRecurrenceEditor && (
            <IconButton label={t("recurrence.edit_custom")} onClick={() => setShowRecurrenceEditor(true)} className="text-muted-foreground">
              <Pencil />
            </IconButton>
          )}
        </span>
      </div>
      {fieldZone && formYourTimes && !showZonePicker && !showEndZonePicker && (
        <p className="text-xs text-muted-foreground">{tEvent("your_time", { times: formYourTimes })}</p>
      )}
      {fieldZone && showZonePicker && (
        // Settings' picker (pim-p2-5): cities with offsets, common zones first, searchable.
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <TimeZonePicker
            value={fieldZone}
            onChange={handleTimeZoneChange}
            withAuto={false}
            label={tEvent("time_zone")}
            className="min-w-0 flex-1 basis-56"
            fullWidthMenu
            defaultOpen
          />
          {/* Few events end in another zone: offered to those who are at the zone anyway. */}
          {!endZone && (
            <Button
              type="button"
              variant="ghost"
              size="xs"
              ref={addEndZoneRef}
              onClick={openEndZonePicker}
              data-testid="event-end-time-zone-add"
              className="text-muted-foreground"
            >
              {tEvent("different_end_time_zone")}
            </Button>
          )}
        </div>
      )}
      {endFieldZone && showEndZonePicker && (
        // The end's zone starts as the start's, until one is picked.
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1">
          <TimeZonePicker
            value={endFieldZone}
            onChange={pickEndZone}
            withAuto={false}
            label={tEvent("end_time_zone")}
            className="min-w-0 flex-1 basis-56"
            fullWidthMenu
            defaultOpen
          />
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={() => pickEndZone(null)}
            data-testid="event-end-time-zone-picker-clear"
            className="text-muted-foreground"
          >
            <X aria-hidden="true" />
            {tEvent("use_start_time_zone")}
          </Button>
        </div>
      )}
      {showRecurrenceEditor && (
        <RecurrenceEditor
          rule={customRule}
          eventStart={(() => {
            const d = new Date(`${startDate}T${allDay ? "00:00" : (startTime || "00:00")}:00`);
            return isNaN(d.getTime()) ? displayNow() : d;
          })()}
          onSave={handleRecurrenceEditorSave}
          onCancel={handleRecurrenceEditorCancel}
        />
      )}
      {conflictWarnings.length > 0 && (
        <div className="mt-2 space-y-1" data-testid="event-conflict-warnings">
          {conflictWarnings.map(w => (
            <p
              key={w.key}
              className={cn(
                "text-sm",
                w.severity === "error" ? "text-destructive" : w.severity === "info" ? "text-muted-foreground" : "text-amber-600 dark:text-amber-400",
              )}
              title={w.message}
            >
              {w.message}
            </p>
          ))}
        </div>
      )}
    </FormRow>
  );
}

function meetingHasEnded({ when, repeat, props }: EventForm): boolean {
  const { startDate, startTime, zoneEnd: { endDate, endTime }, allDay, fieldZone } = when;
  const now = displayToZoneWall(displayNow(), fieldZone);
  const end = new Date(formEnd(endDate, endTime, allDay));
  if (!(end < now)) return false;

  // Expanded occurrences can carry their master's rule. Only a series
  // needs the last meeting's end, on the same clock as the edited fields.
  const rule = selectedRecurrenceRule(repeat.recurrence, repeat.customRule);
  if (!rule || props.event?.recurrenceId) return true;
  if (!rule.count && !rule.until) return false;
  const start = new Date(formStart(startDate, startTime, allDay));
  if (!(start <= end)) return false;
  const duration = end.getTime() - start.getTime();
  const threshold = new Date(now.getTime() - duration);
  // A moved or additional meeting can outlive the rule that created it.
  for (const [id, override] of Object.entries(props.event?.recurrenceOverrides ?? {})) {
    if ("excluded" in override && override.excluded) continue;
    const seconds = parseDurationSeconds(override.duration);
    const length = seconds == null ? duration : seconds * 1000;
    if (new Date(override.start ?? id).getTime() + length >= now.getTime()) return false;
  }
  if (rule.count) {
    // Only claim the series ended if all occurrences have been accounted for.
    return countDates(start, rule, threshold) >= rule.count;
  }
  // UNTIL is inclusive. Skip old periods even for years of daily meetings.
  const until = new Date(rule.until!);
  if (isNaN(until.getTime())) return false;
  return until < threshold ||
    generateDates(start, rule, threshold, new Date(until.getTime() + 1), true, 1).length === 0;
}

function EventGuestFields({ form }: { form: EventForm }) {
  const { maxParticipants } = form.props;
  const { t, labelFor, tFind, isEdit } = form.display;
  const { userIsOrganizer, existingParticipants } = form.permissions;
  const { attendees, participantInputRef, guestText, setGuestText } = form.guests;
  const { availabilityWindow } = form.availability;
  const { statusCounts, handleAddAttendee, handleRemoveAttendee, handleToggleOptional } = form.attendees;
  const { availability, participantStatus, timelineOffered, openTimeline } = form.schedule;
  return (
    <FormRow icon={Users}>
      <label htmlFor={labelFor("participants")} className="sr-only">{t("participants.title")}</label>
      {/* The organizer decides who is invited; an attendee's save
          keeps the list as it came. */}
      <ParticipantInput
        id={labelFor("participants")}
        ref={participantInputRef}
        participants={attendees}
        onAdd={handleAddAttendee}
        onRemove={handleRemoveAttendee}
        onToggleOptional={handleToggleOptional}
        disabled={!userIsOrganizer}
        statusOf={participantStatus}
        text={guestText}
        onTextChange={setGuestText}
      />
      {attendees.length > 0 && meetingHasEnded(form) && (
        <p role="status" className="mt-1.5 text-xs text-muted-foreground">{t("participants.past_event")}</p>
      )}
      {userIsOrganizer && <ResourceFinder attendees={attendees} onAdd={handleAddAttendee}
        start={availabilityWindow.start} end={availabilityWindow.end} />}
      {availability.kind === "unavailable" && (
        // Stalwart 1.0 with directory queries off (its default), or a role
        // without the permission: the gap is explained, not left blank.
        <p className="mt-1.5 text-xs text-muted-foreground" role="status" data-testid="participant-availability-unavailable">
          {t("participants.availability.unavailable_on_server")}
        </p>
      )}
      {availability.kind === "ok" && availability.notLookedUp && (
        <p className="mt-1 text-xs text-muted-foreground" data-testid="participant-availability-directory-off">
          {tFind("directory_off")}
        </p>
      )}
      {/* Stalwart refuses to save more participants - the organizer
          entry a save adds counts too. */}
      {maxParticipants != null && attendees.length > 0 && attendees.length + 1 > maxParticipants && (
        <p role="status" className="mt-1.5 flex items-start gap-1.5 text-xs text-amber-600 dark:text-amber-400">
          <AlertTriangle className="mt-px h-3.5 w-3.5 flex-shrink-0" />
          {t("participants.limit_warning", { max: maxParticipants })}
        </p>
      )}
      {isEdit && statusCounts && (existingParticipants.length > 0) && (
        <p className="text-xs text-muted-foreground mt-1.5">
          {t("participants.status_summary", {
            accepted: statusCounts.accepted,
            pending: statusCounts.tentative + statusCounts['needs-action'],
          })}
        </p>
      )}
      {timelineOffered && (
        <button type="button" onClick={openTimeline} className={cn(linkClass, "mt-1 min-h-8")} data-testid="find-a-time-link">
          {t("form.find_a_time")}
        </button>
      )}
    </FormRow>
  );
}

function EventLocationFields({ form }: { form: EventForm }) {
  const { event } = form.props;
  const { t, labelFor } = form.display;
  const {
    title, description, location, setLocation, virtualLocation, setVirtualLocation, startDate,
    startTime, endDate, endTime, allDay,
  } = form.when;
  const { calendarId } = form.calendar;
  const { attendees } = form.guests;
  const eventData = {
    title,
    description,
    start: startDate + 'T' + startTime,
    end: endDate + 'T' + endTime,
    isAllDay: allDay,
    location,
    virtualLocation,
    calendarId,
    uid: event?.uid,
    attendees: attendees.map((a) => a.email),
  };
  return (
    <>
      <FormRow icon={MapPin}>
        <label htmlFor={labelFor("location")} className="sr-only">{t("form.location")}</label>
        <Input
          id={labelFor("location")}
          value={location}
          onChange={(e) => setLocation(e.target.value)}
          placeholder={t("form.location_example")}
          maxLength={500}
        />
      </FormRow>

      <FormRow icon={Video}>
        <label htmlFor={labelFor("meeting_link")} className="sr-only">{t("form.meeting_link")}</label>
        <Input
          id={labelFor("meeting_link")}
          type="url"
          value={virtualLocation}
          onChange={(e) => setVirtualLocation(e.target.value)}
          placeholder="https://meet.example.com/..."
          maxLength={2000}
        />
        <PluginSlot
          name="calendar-event-actions"
          className="mt-2 flex flex-wrap gap-2 empty:hidden"
          extraProps={{
            eventData,
            // The plugin's frame calls this with whatever it sends: only an
            // http(s) link that fits the field goes in; anything else is
            // ignored, and the plugin is answered false.
            setVirtualLocation: linkCallback(setVirtualLocation, 2000),
          }}
        />
        {/* The same place's buttons given as data, drawn by the form. */}
        <PluginEventActions
          context={{ eventData }}
          meetingLink={formMeetingLink({ virtualLocation, location, description })}
          setVirtualLocation={setVirtualLocation}
          setLocation={setLocation}
          className="mt-2"
        />
      </FormRow>
    </>
  );
}

function EventReminderFields({ form }: { form: EventForm }) {
  const { t } = form.display;
  const {
    useDefaultAlerts, setUseDefaultAlerts, preservedAlerts, alertRows, setAlertRows,
    setRefreshDefaults, defaultAlerts, customizeAlerts,
  } = form.alerts;
  return (
    <FormRow icon={Bell}>
      <span className="sr-only">{t("alerts.title")}</span>
      {useDefaultAlerts ? (
        <div className="flex min-h-10 items-start justify-between gap-3 pt-2">
          <div className="min-w-0">
            <AlertSummary alerts={defaultAlerts} />
            <p className="mt-0.5 text-xs text-muted-foreground">{t("alerts.calendar_defaults")}</p>
          </div>
          <button type="button" onClick={customizeAlerts} className={cn(linkClass, "shrink-0")}>
            {t("alerts.customize")}
          </button>
        </div>
      ) : (
        <AlertListEditor
          rows={alertRows}
          onChange={setAlertRows}
          keptCount={Object.keys(preservedAlerts).length}
          extraAction={
            <button
              type="button"
              onClick={() => { setUseDefaultAlerts(true); setRefreshDefaults(true); }}
              className={linkClass}
            >
              {t("alerts.use_defaults")}
            </button>
          }
        />
      )}
    </FormRow>
  );
}

function EventMoreOptions({ form }: { form: EventForm }) {
  const { calendars } = form.props;
  const { t, paint, labelFor, tDelegate, tSchedule } = form.display;
  const { userIsOrganizer } = form.permissions;
  const {
    freeBusyStatus, setFreeBusyStatus, showAsPickedRef, privacy, setPrivacy, status, setStatus, color,
    setColor, keywordsStr, setKeywordsStr, categoryDraft, setCategoryDraft,
  } = form.when;
  const { knownCategories } = form.categories;
  // The Categories field speaks as the contacts form's does.
  const tContacts = useTranslations("contacts.form");
  const { calendarId, privacyEditable } = form.calendar;
  const { recurrence } = form.repeat;
  const {
    attendees, sendInvitations, setSendInvitations, ownerOrganizer,
    showOwnerOrganizer,
  } = form.guests;
  const {
    setRemovedAttachments, pendingAttachments, setPendingAttachments, keptAttachments,
    downloadAttachment, canAttachFiles, attachInputRef, handlePickAttachments,
  } = form.files;
  const { availabilityWindow, savedWindow, handlePickSlot } = form.availability;
  const { moreOpen, setMoreOpen, timelineOffered, timelineRef } = form.schedule;
  return (
    <>
      <div className="ps-7">
        <button
          type="button"
          onClick={() => setMoreOpen((open) => !open)}
          aria-expanded={moreOpen}
          aria-controls={moreOpen ? labelFor("more") : undefined}
          className={cn(linkClass, "min-h-10 font-medium")}
          data-testid="event-more-options"
        >
          {moreOpen ? t("events.show_less") : t("quick_create.more_options")}
        </button>
      </div>

      {moreOpen && (
        <div id={labelFor("more")} className="ps-7 space-y-5" data-testid="event-more-section">
          {timelineOffered && (
            <section aria-labelledby={labelFor("availability")}>
              <h3 id={labelFor("availability")} className="text-sm font-medium mb-2">{tSchedule("title")}</h3>
              <SchedulingTimeline
                ref={timelineRef}
                attendees={attendees}
                start={availabilityWindow.start!}
                end={availabilityWindow.end!}
                onPick={handlePickSlot}
                savedWindow={savedWindow}
              />
            </section>
          )}

          {/* Only the organizer's messages: the editor never changes the
              user's own answer, which the answer buttons send. */}
          {attendees.length > 0 && userIsOrganizer && (
            <label className="flex items-center gap-2 text-sm">
              <input
                type="checkbox"
                id="sendInvitations"
                checked={sendInvitations}
                onChange={(e) => setSendInvitations(e.target.checked)}
                className="rounded border-input"
              />
              {t("participants.send_invitations")}
            </label>
          )}

          {showOwnerOrganizer && ownerOrganizer && (
            <div>
              <div className="text-sm font-medium mb-1">{t("participants.organizer")}</div>
              <div
                data-testid="shared-calendar-organizer"
                className="text-sm text-muted-foreground rounded-md border border-input bg-muted/40 px-3 py-2"
              >
                {ownerOrganizer.sentBy
                  ? tDelegate("organizer_owner", { name: ownerOrganizer.name })
                  : ownerOrganizer.name}
              </div>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor={labelFor("show_as")} className="text-sm font-medium mb-1 block">{t("form.show_as")}</label>
              <select
                id={labelFor("show_as")}
                value={freeBusyStatus}
                onChange={(e) => { showAsPickedRef.current = true; setFreeBusyStatus(e.target.value as CalendarEvent["freeBusyStatus"]); }}
                className={selectClass}
              >
                <option value="busy">{t("form.show_as_busy")}</option>
                <option value="free">{t("form.show_as_free")}</option>
              </select>
            </div>
            {/* Only the organizer sets an event's status: an invitation's is theirs (#1909). */}
            {userIsOrganizer && (
              <div>
                <label htmlFor={labelFor("status")} className="text-sm font-medium mb-1 block">{t("form.status")}</label>
                <select
                  id={labelFor("status")}
                  value={status}
                  onChange={(e) => setStatus(e.target.value as CalendarEvent["status"])}
                  className={selectClass}
                >
                  <option value="confirmed">{t("form.status_confirmed")}</option>
                  <option value="tentative">{t("form.status_tentative")}</option>
                  <option value="cancelled">{t("form.status_cancelled")}</option>
                </select>
              </div>
            )}
            {privacyEditable && (
              <div className="col-span-2">
                <label htmlFor={labelFor("visibility")} className="text-sm font-medium mb-1 block">{t("form.visibility")}</label>
                <select
                  id={labelFor("visibility")}
                  value={privacy}
                  onChange={(e) => setPrivacy(e.target.value as CalendarEvent["privacy"])}
                  aria-describedby={labelFor("visibility_hint")}
                  className={selectClass}
                >
                  <option value="public">{t("form.visibility_public")}</option>
                  <option value="private">{t("form.visibility_private")}</option>
                  <option value="secret">{t("form.visibility_secret")}</option>
                </select>
                <p id={labelFor("visibility_hint")} className="mt-1 text-xs text-muted-foreground">
                  {privacy === "secret" ? t("form.visibility_hint_secret")
                    : privacy === "private" ? t("form.visibility_hint_private")
                    : t("form.visibility_hint_public")}
                  {recurrence !== "none" && <> {t("form.visibility_series")}</>}
                </p>
              </div>
            )}
          </div>

          {/* The event's own colour, or its calendar's (#1668). */}
          <div>
            <span id={labelFor("color")} className="text-sm font-medium mb-1 block">{t("form.color")}</span>
            <div role="group" aria-labelledby={labelFor("color")} className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <button
                type="button"
                onClick={() => setColor(null)}
                aria-pressed={color === null}
                data-testid="event-color-calendar"
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md border border-input px-2 py-1 text-sm hover:bg-muted transition-colors",
                  color === null && "ring-2 ring-offset-1 ring-offset-background ring-foreground",
                )}
              >
                <span
                  aria-hidden="true"
                  className="w-3.5 h-3.5 rounded-full flex-shrink-0"
                  style={{ backgroundColor: paint(sanitizeColor(calendars.find((c) => c.id === calendarId)?.color)) }}
                />
                {t("form.color_calendar")}
              </button>
              <CalendarColorPicker value={color ?? ""} onChange={setColor} allowCustom />
            </div>
          </div>

          {/* The event's categories (#1820), a series' for all its occurrences. */}
          <div>
            <span className="text-sm font-medium mb-1 block">{tContacts("categories")}</span>
            <CategoryComboBox
              keywordsStr={keywordsStr}
              onChange={setKeywordsStr}
              inputValue={categoryDraft}
              onInputChange={setCategoryDraft}
              allKeywords={knownCategories}
              placeholder={tContacts("categories_placeholder")}
              hint={tContacts("categories_hint")}
              addLabel={tContacts("category_add")}
            />
            {recurrence !== "none" && <p className="text-xs text-muted-foreground mt-1">{t("form.visibility_series")}</p>}
          </div>

          {/* Only the organizer changes the files: an attendee's copy would
              lose or gain one nobody else sees. */}
          {(keptAttachments.length > 0 || pendingAttachments.length > 0 || (canAttachFiles && userIsOrganizer)) && (
            <div>
              <span className="text-sm font-medium mb-1 block">{t("attachments.title")}</span>
              <EventAttachmentList
                attachments={keptAttachments}
                onDownload={downloadAttachment}
                onRemove={userIsOrganizer ? (key) => setRemovedAttachments((r) => [...r, key]) : undefined}
                pending={pendingAttachments}
                onRemovePending={(id) => setPendingAttachments((p) => p.filter((x) => x.id !== id))}
              />
              {canAttachFiles && userIsOrganizer && (
                <>
                  <input ref={attachInputRef} type="file" multiple hidden onChange={handlePickAttachments} />
                  <Button variant="outline" size="sm" className="mt-1.5" onClick={() => attachInputRef.current?.click()}>
                    <Paperclip className="w-4 h-4 me-1.5" />
                    {t("attachments.add")}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

export function EventEditFields({ form }: { form: EventForm }) {
  const { expanded } = form.props;
  const { t, labelFor } = form.display;
  const { title, setTitle, description, setDescription } = form.when;
  const { calendarId, setCalendarId, selectableCalendars } = form.calendar;
  const { eventFormProps } = form.plugins;
  const { titleRef } = form.keyboard;
  return (
    <>
      <div>
        <label htmlFor={labelFor("title")} className="sr-only">{t("form.title")}</label>
        <input
          id={labelFor("title")}
          ref={titleRef}
          value={title}
          onChange={(e) => setTitle(e.target.value)}
          placeholder={t("form.title_example")}
          maxLength={500}
          className="w-full border-0 border-b-2 border-input bg-transparent px-0 pb-1.5 text-xl font-semibold text-foreground placeholder:font-normal placeholder:text-muted-foreground focus:border-primary focus:outline-none"
        />
      </div>
      <EventTimeFields form={form} />
      <EventGuestFields form={form} />
      <EventLocationFields form={form} />

      {/* A lone calendar goes without saying, unless it is someone else's. */}
      {(selectableCalendars.length > 1 || selectableCalendars[0]?.isShared) && (
        <FormRow icon={CalendarIcon}>
          <label htmlFor={labelFor("calendar_select")} className="sr-only">{t("form.calendar_select")}</label>
          <CalendarSelect
            id={labelFor("calendar_select")}
            calendars={selectableCalendars}
            value={calendarId}
            onChange={setCalendarId}
            className={selectClass}
          />
        </FormRow>
      )}

      <EventReminderFields form={form} />

      <FormRow icon={AlignLeft}>
        <label htmlFor={labelFor("description")} className="sr-only">{t("form.description")}</label>
        <textarea
          id={labelFor("description")}
          value={description}
          onChange={(e) => setDescription(e.target.value)}
          placeholder={t("form.description_example")}
          rows={expanded ? 10 : 3}
          maxLength={10000}
          className="w-full rounded-md border border-input bg-background px-3 py-2 text-sm resize-y placeholder:text-muted-foreground focus:outline-hidden"
        />
      </FormRow>

      <PluginSlot name="calendar-event-form" className="w-full empty:hidden" extraProps={eventFormProps} />

      <EventMoreOptions form={form} />
    </>
  );
}
