"use client";

import { PANE_HEAD_CLASS, PANE_HEAD_TITLE_CLASS } from "@/components/ui/pane-head";
import { useState, useId, useEffect, useLayoutEffect, type ReactNode } from "react";
import { useCornerInUse } from "@/hooks/use-corner-in-use";
import { useCloseBesideControls } from "@/hooks/use-close-beside-controls";
import { useTranslations, useLocale } from "next-intl";
import { Button } from "@/components/ui/button";
import { X, Trash2, CopyPlus, Pencil, MoreVertical, Maximize2, Minimize2 } from "@/components/icons";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/cn";
import type { CalendarEvent, Calendar, CalendarParticipant } from "@/lib/jmap/types";
import { getEventColor } from "@/lib/calendar-event-color";
import { AnswerBars } from "./answer-bars";
import type { EventEditorState } from "@/lib/recurrence-series-changes";
import { useSettingsStore } from "@/stores/settings-store";
import { useFormatEventDate } from "@/hooks/use-format-event-date";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { useIsPaneScoped } from "@/hooks/use-pane-context";
import { useCvdColor } from "@/hooks/use-cvd-color";
import { useNoThirdPartyTraffic } from "@/hooks/use-third-party-mode";
import { useCollectionNames } from "@/hooks/use-collection-names";
import { useCalendarErrorMessage } from "@/hooks/use-calendar-error-message";
import { useRecurrenceField } from "@/components/calendar/recurrence-field";
import { useEventPermissions, useEventGuests, useEventFiles, useEventAttendees } from "@/components/calendar/use-event-guests";
import { useEventFields, useEventCalendar, useEventAlerts, useEventCategories } from "@/components/calendar/use-event-fields";
import { useEventDiscard, useEventKeyboard, type EventFormDraft } from "@/components/calendar/use-event-changes";
import { SeriesScopeField, useSeriesSaveLabel } from "@/components/calendar/series-scope";
import type { RecurrenceEditScope } from "@/components/calendar/recurrence-scope-dialog";
import { useEventAvailability, useEventSchedule } from "@/components/calendar/use-event-schedule";
import { useEventPlugins } from "@/components/calendar/use-event-plugins";
import { saveEvent } from "@/components/calendar/save-event";
import { EventEditFields } from "@/components/calendar/event-edit-fields";
import { EventSummaryContent } from "@/components/calendar/event-summary-content";

export interface PendingEventPreview {
  start: Date;
  end: Date;
  title: string;
  allDay: boolean;
  calendarId: string;
}

export const MOVE_DISMISS_LOCK_MAX_MS = 30_000;

export interface EventSaveOptions {
  /** Whether any field besides `calendarId` changed in this save (edit-first-then-move). */
  hasOtherChanges?: boolean;
  /** Recurring master resolved during preflight so removing recurrence does not lose it. */
  preflightMaster?: CalendarEvent;
  /** True once saveEvent already ran the full server preflight check for this move. */
  preflightChecked?: boolean;
}

interface EventModalProps {
  event?: CalendarEvent | null;
  calendars: Calendar[];
  defaultDate?: Date;
  defaultEndDate?: Date;
  defaultAllDay?: boolean;
  /** Open an existing event straight in the form instead of its summary. */
  startInEditMode?: boolean;
  /** Title to start a new event with (from the quick editor's "More options"). */
  defaultTitle?: string;
  defaultCalendarId?: string;
  /**
   * `editor` is what the editor had besides `data`, for a save that covers
   * more than the event it was opened on (every occurrence of a series).
   * `scope`: which occurrences of a recurring event it is for.
   */
  onSave: (
    data: Partial<CalendarEvent>,
    sendSchedulingMessages?: boolean,
    editor?: EventEditorState,
    scope?: RecurrenceEditScope,
    options?: EventSaveOptions,
  ) => void | Promise<void>;
  onDelete?: (id: string, sendSchedulingMessages?: boolean) => void;
  /** Opens the editor on an unsaved copy of the event (copyOf). */
  onDuplicate?: (event: CalendarEvent) => void;
  /**
   * A new event that starts as a copy of this one: same date and time, text,
   * places, repeat, alerts and guests. Nothing is saved until Save (pim-p2-17).
   */
  copyOf?: CalendarEvent | null;
  /** `sentBy`: answering for the calendar's owner (lib/calendar-delegate.ts). False keeps the view open: it asks something first. */
  onRsvp?: (eventId: string, participantId: string, status: CalendarParticipant['participationStatus'], sentBy?: string) => void | false;
  onClose: () => void;
  /** Told while a cross-account move is locked in flight (capped at 30 s) so the host cannot dismiss the editor by accident. */
  onSavingChange?: (saving: boolean) => void;
  /** Max time (ms) a cross-account move blocks closing the editor before releasing. Defaults to 30 s. */
  moveLockTimeoutMs?: number;
  /** Asked in place of the button row, e.g. before the event is deleted. */
  question?: ReactNode;
  onPreviewChange?: (preview: PendingEventPreview | null) => void;
  /** Opens the event's action menu (export, copy, ...) under the ⋮ of the event view. */
  onMore?: (anchor: HTMLElement) => void;
  /** Told what the form holds while it has changes that aren't saved, else null, so the page can offer it back. */
  onDraftChange?: (draft: EventFormDraft | null) => void;
  /** The form drops its changes and stays open as the summary. */
  onDiscard?: () => void;
  /** Opens the form with what it held when it was closed. */
  restore?: EventFormDraft | null;
  currentUserEmails?: string[];
  isSubscriptionCalendar?: (calendarId: string) => boolean;
  /** The server's maxParticipantsPerEvent, for a warning; null when not advertised. */
  maxParticipants?: number | null;
  isMobile?: boolean;
  /**
   * The desktop sheet shows as a large dialog (#1757); onToggleExpand
   * switches it, and without it there is no button.
   */
  expanded?: boolean;
  onToggleExpand?: () => void;
  /** The events loaded in the calendar: the form says which of them share its time (#1685). */
  overlapEvents?: CalendarEvent[];
}

export function editorProps({
  event,
  calendars,
  defaultDate,
  defaultEndDate,
  defaultAllDay,
  defaultTitle,
  startInEditMode,
  defaultCalendarId,
  onSave,
  onDelete,
  onDuplicate,
  copyOf = null,
  onRsvp,
  onClose,
  onSavingChange,
  moveLockTimeoutMs,
  onPreviewChange,
  onMore,
  question,
  onDraftChange,
  onDiscard,
  restore = null,
  currentUserEmails = [],
  isSubscriptionCalendar,
  maxParticipants = null,
  isMobile = false,
  expanded = false,
  onToggleExpand,
  overlapEvents,
}: EventModalProps) {
  return {
    event, calendars, defaultDate, defaultEndDate, defaultAllDay, defaultTitle, startInEditMode,
    defaultCalendarId, onSave, onDelete, onDuplicate, copyOf, onRsvp, onClose, onSavingChange, moveLockTimeoutMs, onPreviewChange,
    onMore, question, onDraftChange, onDiscard, restore, currentUserEmails, isSubscriptionCalendar, maxParticipants, isMobile,
    expanded, onToggleExpand, overlapEvents,
  };
}

export function useEventDisplay(
  { event, startInEditMode, copyOf, restore }: ReturnType<typeof editorProps>,
) {
  const t = useTranslations("calendar");
  const paint = useCvdColor();
  const noThirdParty = useNoThirdPartyTraffic();
  // Ids that tie each visible label to its field.
  const labelIdBase = useId();
  const labelFor = (key: string) => `${labelIdBase}-${key}`;
  const tCommon = useTranslations("common");
  const tEvent = useTranslations("ux_pim_event");
  const tDelegate = useTranslations("calendar_delegate");
  const tFind = useTranslations("find_time");
  const tSchedule = useTranslations("scheduling_assistant");
  const tReminders = useTranslations("desktopReminders");
  const shownName = useCollectionNames();
  const describeError = useCalendarErrorMessage();
  // The header's close goes to its start when the window's own close is at its end.
  const [header, setHeader] = useState<HTMLDivElement | null>(null);
  const closeFirst = useCloseBesideControls(header);
  const locale = useLocale();
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  // How long a new event lasts (#1318).
  const defaultEventLength = useSettingsStore((s) => s.defaultEventLength);
  const timeDisplayFmt = timeFormat === "12h" ? "h:mm a" : "HH:mm";
  // Inside a Pro pane the "mobile" layout must cover the pane, not the
  // viewport - a `fixed inset-0` editor from a split pane would take over
  // the whole app. The absolute variant anchors to the pane's tab-body
  // wrapper (the nearest positioned ancestor), covering exactly the pane.
  const isPaneScoped = useIsPaneScoped();
  const mobileRootClass = isPaneScoped
    ? "absolute inset-0 z-40 flex flex-col bg-background"
    : "fixed inset-0 z-50 flex flex-col bg-background pt-[var(--titlebar-inset)]";
  const isEdit = !!event;
  // What the form starts from: the event, or for a copy the event copied.
  const seed = event ?? copyOf;
  const formatEventDate = useFormatEventDate();
  const { formatDateRangeLabel } = useCalendarLocale();
  const [mode, setMode] = useState<"view" | "edit">(isEdit && !startInEditMode && !restore ? "view" : "edit");

  return {
    t, paint, noThirdParty, labelFor, tCommon, tEvent, tDelegate, tFind, tSchedule, tReminders, shownName, describeError,
    setHeader, closeFirst, locale, timeFormat, defaultEventLength, timeDisplayFmt, mobileRootClass,
    isEdit, seed, formatEventDate, formatDateRangeLabel, mode, setMode,
  };
}

function useEventForm(input: EventModalProps) {
  const props = editorProps(input);
  const display = useEventDisplay(props);
  const permissions = useEventPermissions(props, display);
  const when = useEventFields(props, display);
  const calendar = useEventCalendar(props);
  const repeat = useRecurrenceField(display.seed?.recurrenceRules?.[0]);
  const alerts = useEventAlerts(props, display, when, calendar);
  const guests = useEventGuests(props, display, permissions, calendar);
  const files = useEventFiles(props, display, guests);
  const categories = useEventCategories(display, files);
  const discard = useEventDiscard(props, display, when, calendar, repeat, alerts, guests, files);
  const availability = useEventAvailability(props, display, when, calendar, guests);
  const plugins = useEventPlugins(props, display, when, calendar, repeat, guests);
  const attendees = useEventAttendees(props, guests);
  const form = { props, display, permissions, when, calendar, repeat, alerts, guests, files, categories, discard,
    availability, plugins, attendees };
  const handleSave = () => saveEvent(form);
  // Ordinary saves disable only the Save button; only a cross-account move locks closing, capped at 30 s.
  const [moveLockExpired, setMoveLockExpired] = useState(false);
  const movingInFlight = guests.isSaving && calendar.isCrossAccountMove;
  useEffect(() => {
    if (!movingInFlight) {
      setMoveLockExpired(false);
      return;
    }
    setMoveLockExpired(false);
    const timeoutMs = props.moveLockTimeoutMs ?? MOVE_DISMISS_LOCK_MAX_MS;
    const timer = setTimeout(() => setMoveLockExpired(true), timeoutMs);
    return () => clearTimeout(timer);
  }, [movingInFlight, props.moveLockTimeoutMs]);
  const moveLocked = movingInFlight && !moveLockExpired;
  const keyboard = useEventKeyboard(props, display, permissions, discard, handleSave, moveLocked);
  const schedule = useEventSchedule(props, display, permissions, when, guests, files, availability);
  return { ...form, save: { handleSave, moveLocked }, keyboard, schedule };
}

export type EventForm = ReturnType<typeof useEventForm>;
export type EventDraft = Omit<EventForm, "save" | "keyboard" | "schedule">;

export function EventModal(input: EventModalProps) {
  useCornerInUse();
  const form = useEventForm(input);
  const { event, calendars, onDelete, onDuplicate, onRsvp, onClose, onSavingChange, onMore, isMobile, expanded, onToggleExpand, question } = form.props;
  const { t, paint, tCommon, shownName, setHeader, closeFirst, mobileRootClass, isEdit, mode, setMode } = form.display;
  const { canEditBody, rsvpMode } = form.permissions;
  const { isSaving } = form.guests;
  const { handleSave, moveLocked } = form.save;
  useLayoutEffect(() => {
    onSavingChange?.(moveLocked);
    return () => onSavingChange?.(false);
  }, [moveLocked, onSavingChange]);
  const { series, backToView } = form.discard;
  const saveSeries = useSeriesSaveLabel("event", series.scope);
  const { answerView, handleAnswer, handleDuplicate, primaryRef, isModal, modalRef } = form.keyboard;
  const { hasParticipants } = form.schedule;

  // Wide screens only: the phone's editor fills the screen already.
  const expandButton = onToggleExpand && !isMobile ? (
    <IconButton
      label={expanded ? t("form.restore_size") : t("form.expand")}
      onClick={onToggleExpand}
      disabled={moveLocked}
      className="flex-shrink-0 text-muted-foreground"
      data-testid="event-editor-expand"
    >
      {expanded ? <Minimize2 /> : <Maximize2 />}
    </IconButton>
  ) : null;

  // View mode: read-only display of event details with Edit button. An
  // invitation the user can only answer is shown by the same view, with a
  // banner on top and the answer buttons below - one layout for every event,
  // like the card's.
  if ((mode === "view" || rsvpMode) && event) {
    const eventCalendar = calendars.find((c) => event.calendarIds[c.id]);
    const color = paint(getEventColor(event, eventCalendar));
    const viewClose = (
      <IconButton label={tCommon("close")} onClick={onClose} className="flex-shrink-0 mt-0.5 text-muted-foreground">
        <X />
      </IconButton>
    );
    const viewExpand = expandButton && <span className="mt-0.5 flex-shrink-0">{expandButton}</span>;

    return (
      <div ref={modalRef} role="dialog" aria-modal={isModal || undefined} aria-label={event.title || t("events.no_title")} className={isMobile ? mobileRootClass : "flex flex-col h-full bg-background"}>
        {/* Color accent bar */}
        <div className="h-1 w-full flex-shrink-0" style={{ backgroundColor: color }} />

        {/* Header */}
        <div ref={setHeader} data-window-top-row="" data-side-panel-head="" className={cn(PANE_HEAD_CLASS, "py-1")}>
          {closeFirst && viewClose}
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <span className="w-2.5 h-2.5 rounded-full flex-shrink-0" style={{ backgroundColor: color }} />
              <h2 className="text-lg font-semibold truncate" title={event.title || t("events.no_title")}>{event.title || t("events.no_title")}</h2>
            </div>
            {eventCalendar && (
              <p className="text-xs text-muted-foreground mt-0.5 ps-[18px]">{shownName.calendar(eventCalendar)}</p>
            )}
          </div>
          {onMore && (
            <IconButton label={t("toolbar.more")} aria-haspopup="menu" className="flex-shrink-0" onClick={(e) => onMore(e.currentTarget)}>
              <MoreVertical />
            </IconButton>
          )}
          {viewExpand}
          {!closeFirst && viewClose}
        </div>

        {/* Content */}
        <EventSummaryContent form={form} event={event} />

        {onRsvp && !question && (
          <AnswerBars
            view={answerView}
            className="px-6 py-3 border-t border-border flex-shrink-0 empty:hidden"
            onRespond={handleAnswer}
          />
        )}

        {/* Action Bar */}
        <div data-toast-avoid="bottom" className={cn("px-6 py-3 border-t border-border flex-shrink-0 flex items-center justify-between gap-2", question && "hidden")}>
          <div className="flex items-center gap-1">
            {onDelete && canEditBody && (
              <IconButton label={t("events.delete")} onClick={() => onDelete(event.id, hasParticipants || undefined)} className="text-destructive hover:text-destructive">
                <Trash2 />
              </IconButton>
            )}
            {onDuplicate && (
              <IconButton label={t("events.duplicate")} onClick={handleDuplicate}>
                <CopyPlus />
              </IconButton>
            )}
          </div>
          {canEditBody && (
            <Button ref={primaryRef} size="xs" onClick={() => setMode("edit")} className="whitespace-nowrap">
              <Pencil className="me-1" />
              {t("events.edit")}
            </Button>
          )}
        </div>
        {question}
      </div>
    );
  }

  const editClose = (
    <IconButton label={tCommon("close")} onClick={onClose} disabled={moveLocked} className="flex-shrink-0 text-muted-foreground">
      <X />
    </IconButton>
  );

  return (
    <div ref={modalRef} role="dialog" aria-modal={isModal || undefined} aria-label={isEdit ? t("events.edit") : t("events.create")} data-tour="event-modal" className={isMobile ? mobileRootClass : "flex flex-col h-full bg-background"}>
      <div ref={setHeader} data-window-top-row="" data-side-panel-head="" className={PANE_HEAD_CLASS}>
        {closeFirst && editClose}
        <h2 className={PANE_HEAD_TITLE_CLASS}>
          {isEdit ? t("events.edit") : t("events.create")}
        </h2>
        {expandButton}
        {!closeFirst && editClose}
      </div>

      <div className="flex-1 overflow-y-auto">
        <div className="px-6 py-5 space-y-4">
          <EventEditFields form={form} />
        </div>
      </div>

      <div data-toast-avoid="bottom" className={cn("px-6 py-4 border-t border-border flex-shrink-0", question && "hidden")}>
        {series.scoped && <SeriesScopeField ref={series.seen.ref} item="event" value={series.scope} onChange={series.setScope} disabledScopes={series.disabledScopes} className="mb-3" />}
        <div className="flex flex-wrap items-center gap-2">
          {isEdit && onDelete && (
            <IconButton size="icon" label={t("events.delete")} disabled={moveLocked} onClick={() => onDelete(event!.id, hasParticipants || undefined)} className="text-destructive hover:text-destructive">
              <Trash2 className="w-4 h-4" />
            </IconButton>
          )}
          {isEdit && onDuplicate && (
            <IconButton size="icon" label={t("events.duplicate")} disabled={moveLocked} onClick={handleDuplicate}>
              <CopyPlus className="w-4 h-4" />
            </IconButton>
          )}

          <div className="flex gap-2 ms-auto">
            <Button
              variant="outline"
              onClick={isEdit ? backToView : onClose}
              disabled={moveLocked}
              className="whitespace-nowrap"
            >
              {t("form.cancel")}
            </Button>
            <Button
              onPointerDown={series.seen.press}
              onClick={() => { if (series.seen.counts()) void handleSave(); }}
              disabled={isSaving}
              className="whitespace-nowrap"
            >
              {/* While a save is in flight the button was disabled with no visible change, so a
                  slow request (mobile, VPN) looked like a dead button for the whole timeout. */}
              {isSaving ? t("subscription.saving") : series.scoped ? saveSeries : t("form.save")}
            </Button>
          </div>
        </div>
      </div>
      {question}
    </div>
  );
}
