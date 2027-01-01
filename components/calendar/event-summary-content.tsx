"use client";

import { EventDateTime } from "./event-date-time";
import { cn } from "@/lib/cn";
import { LinkifiedText } from "@/components/ui/linkified-text";
import { Users, Clock, MapPin, Video, Repeat, Bell, AlignLeft, Lock } from "@/components/icons";
import { findMeetingLink, locationAction, mapsUrl, primaryLocationName } from "@/lib/event-links";
import { ParticipantStatusBadge } from "./rsvp-buttons";
import type { CalendarEvent } from "@/lib/jmap/types";
import { formatEventAlertsLabel } from "./alert-list-editor";
import { descriptionBesideLink } from "@/lib/calendar-join-line";
import { getParticipantList } from "@/lib/calendar-participants";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { gateLinkClick } from "@/lib/plugin-hook-result";
import { EventAttachmentsRow } from "./event-attachments";
import { eventPrivacyLabel } from "./event-privacy-icon";
import { EventCategories, getRecurrenceLabel } from "./event-detail-popover";
import type { EventForm } from "@/components/calendar/event-modal";
import { useSettingsStore } from "@/stores/settings-store";
import { hostOrText } from "@/lib/http-url";
import { ClampedText } from "@/components/ui/clamped-text";
import { NotToldYet } from "./not-told-yet";
import { PluginEventActions } from "./plugin-event-actions";

export function EventSummaryContent({ form, event }: { form: EventForm; event: CalendarEvent }) {
  const { calendars } = form.props;
  const { t, noThirdParty, locale } = form.display;
  const mapsProvider = useSettingsStore((s) => s.mapsProvider);
  const { rsvpMode, resolveContactName, organizerInfo } = form.permissions;
  const { attachments, downloadAttachment } = form.files;
  const { eventDetailProps } = form.plugins;
  const locationName = primaryLocationName(event) ?? null;
  // Invitations (Teams above all) leave virtualLocations empty and bury the
  // join URL in the description; it counts as the meeting link anyway.
  const meeting = findMeetingLink(event);
  const virtualLoc = meeting?.uri ?? null;
  const description = descriptionBesideLink(event, virtualLoc);
  const locationHref = locationName
    ? (() => { const action = locationAction(locationName, meeting); if (action.kind === "url") return action.uri; return noThirdParty ? null : mapsUrl(action.query, mapsProvider); })()
    : null;
  const viewParticipants = getParticipantList(event, { resolveName: resolveContactName });
  const recurrenceLabel = getRecurrenceLabel(event, t, locale);
  const alertLabel = formatEventAlertsLabel(event, calendars, t);

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="px-6 py-4 space-y-3">
        {rsvpMode && (
        <p className="text-sm text-muted-foreground">
          {t("participants.invited_by", { name: organizerInfo?.name || organizerInfo?.email || t("participants.organizer") })}
        </p>
        )}

        <EventDateTime event={event} display={form.display} />

        <NotToldYet event={event} userEmails={form.props.currentUserEmails} />

        {/* Location */}
        {locationName && (
          <div className="flex items-start gap-2.5">
            <MapPin className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            {/* A URL opens as a link, a postal address in the maps, as on the card; no maps link while third-party traffic is off (#903). */}
            <a href={locationHref ?? undefined} target="_blank" rel="noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className={cn("text-sm min-w-0 break-words", locationHref ? "text-primary hover:underline" : "text-foreground")} title={locationName}>
              {/^https?:\/\//i.test(locationName) ? hostOrText(locationName) : locationName}
            </a>
          </div>
        )}

        {/* Virtual Location */}
        {virtualLoc && (
          <div className="flex items-start gap-2.5">
            <Video className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <a href={virtualLoc} target="_blank" rel="noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline truncate" title={virtualLoc}>
              {hostOrText(virtualLoc)}
            </a>
          </div>
        )}

        {eventDetailProps && (
          <PluginEventActions surface="calendar-event-detail" context={eventDetailProps} meetingLink={virtualLoc} className="ps-[1.625rem]" />
        )}

        <EventCategories keywords={event.keywords} />

        {/* Participants */}
        {viewParticipants.length > 0 && (
          <div className="flex items-start gap-2.5">
            <Users className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <div className="text-sm min-w-0">
              <span className="text-muted-foreground">
                {t("participants.count", { count: viewParticipants.length })}
              </span>
              <div className="mt-1 space-y-0.5">
                {viewParticipants.map((p) => (
                  <div key={p.id} className="text-xs">
                    <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-foreground" title={p.email}>
                      {p.name || p.email}
                      {p.isOrganizer && (
                        <span className="text-muted-foreground ms-1">({t("participants.organizer_role")})</span>
                      )}
                      {p.optional && (
                        <span className="text-muted-foreground ms-1">({t("participants.optional_role")})</span>
                      )}
                    </span>
                    <ParticipantStatusBadge status={p.status} />
                    </div>
                    {p.comment && <ClampedText clamp="line-clamp-3" className="text-muted-foreground" showMore={t("events.show_more")} showLess={t("events.show_less")}>{p.comment}</ClampedText>}
                  </div>
                ))}
              </div>
            </div>
          </div>
        )}

        {/* Recurrence */}
        {recurrenceLabel && (
          <div className="flex items-start gap-2.5">
            <Repeat className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <span className="text-sm text-foreground">{recurrenceLabel}</span>
          </div>
        )}

        {/* Show as free, private or hidden */}
        {(event.freeBusyStatus === "free" || (event.privacy && event.privacy !== "public")) && (
          <div className="flex items-start gap-2.5" data-testid="event-visibility">
            {event.privacy && event.privacy !== "public"
              ? <Lock className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
              : <Clock className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />}
            <span className="text-sm text-foreground">
              {[
                event.freeBusyStatus === "free" ? t("form.shown_free") : null,
                eventPrivacyLabel(event.privacy, t),
              ].filter(Boolean).join(" · ")}
            </span>
          </div>
        )}

        {/* Reminder */}
        {alertLabel && (
          <div className="flex items-start gap-2.5">
            <Bell className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <span className="text-sm text-foreground">{alertLabel}</span>
          </div>
        )}

        {/* Description */}
        {description && (
          <div className="flex items-start gap-2.5">
            <AlignLeft className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <p className="text-sm text-muted-foreground whitespace-pre-line break-words">
              <LinkifiedText text={description} />
            </p>
          </div>
        )}

        <EventAttachmentsRow attachments={attachments} onDownload={downloadAttachment} />

        {eventDetailProps && <PluginSlot name="calendar-event-detail" className="w-full" extraProps={eventDetailProps} />}
      </div>
    </div>
  );
}
