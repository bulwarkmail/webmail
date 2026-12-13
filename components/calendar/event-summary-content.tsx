"use client";

import { durationMinutes as eventMinutes } from "@/lib/calendar-duration";
import type { useTranslations } from "next-intl";
import { LinkifiedText } from "@/components/ui/linkified-text";
import { Users, Clock, MapPin, Video, Repeat, Bell, AlignLeft, Lock } from "@/components/icons";
import { findMeetingLink, locationAction, mapsUrl, primaryLocationName } from "@/lib/event-links";
import { ParticipantStatusBadge } from "./rsvp-buttons";
import { format, isSameDay } from "date-fns";
import type { CalendarEvent } from "@/lib/jmap/types";
import { formatEventAlertsLabel } from "./alert-list-editor";
import { buildRecurrenceSummary } from "./recurrence-editor";
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate } from "@/lib/calendar-utils";
import { eventZonedTimes, zonedTimesText } from "@/lib/event-time-zone";
import { getParticipantList } from "@/lib/calendar-participants";
import { PluginSlot } from "@/components/plugins/plugin-slot";
import { gateLinkClick } from "@/lib/plugin-hook-result";
import { formatDurationDisplay } from "./event-detail-popover";
import { EventAttachmentsRow } from "./event-attachments";
import type { EventForm } from "@/components/calendar/event-modal";

function getRecurrenceLabel(event: CalendarEvent, t: ReturnType<typeof useTranslations>, locale: string): string | null {
  if (!event.recurrenceRules?.length) return null;
  return buildRecurrenceSummary(event.recurrenceRules[0], t, locale);
}

export function EventSummaryContent({ form, event }: { form: EventForm; event: CalendarEvent }) {
  const { calendars } = form.props;
  const { t, noThirdParty, tEvent, locale, timeDisplayFmt, formatEventDate, formatDateRangeLabel } = form.display;
  const { rsvpMode, resolveContactName, organizerInfo } = form.permissions;
  const { eventDescription } = form.when;
  const { attachments, downloadAttachment } = form.files;
  const { eventDetailProps } = form.plugins;
  const startD = getEventStartDate(event);
  const durMin = eventMinutes(event.duration);
  const endD = getEventEndDate(event);
  const locationName = primaryLocationName(event) ?? null;
  // Invitations (Teams above all) leave virtualLocations empty and bury the
  // join URL in the description; it counts as the meeting link anyway.
  const meeting = findMeetingLink(event);
  const virtualLoc = meeting?.uri ?? null;
  const locationHref = locationName
    ? (() => { const action = locationAction(locationName, meeting); if (action.kind === "url") return action.uri; return noThirdParty ? null : mapsUrl(action.query); })()
    : null;
  const viewParticipants = getParticipantList(event, { resolveName: resolveContactName });
  const recurrenceLabel = getRecurrenceLabel(event, t, locale);
  const alertLabel = formatEventAlertsLabel(event, calendars, t);
  // An event on another zone's clock shows its own times too (pim-2).
  const zoned = eventZonedTimes(event, startD, endD);
  const zonedText = zoned ? zonedTimesText(zoned, startD, endD, timeDisplayFmt, locale) : null;

  return (
    <div className="flex-1 overflow-y-auto">
      <div className="px-6 py-4 space-y-3">
        {rsvpMode && (
        <p className="text-sm text-muted-foreground">
          {t("participants.invited_by", { name: organizerInfo?.name || organizerInfo?.email || t("participants.organizer") })}
        </p>
        )}

        {/* Date & Time */}
        <div className="flex items-start gap-2.5">
          <Clock className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
          <div className="text-sm">
            {(() => {
              const displayEnd = getEventDisplayEndDate(event);
              const multiDay = !isSameDay(startD, displayEnd);
              if (multiDay && event.showWithoutTime) {
                return (
                  <>
                    {/* One range as the language writes it (pim-13). */}
                    <div className="font-medium text-foreground">
                      {formatDateRangeLabel(startD, displayEnd, { weekday: "short", day: "numeric", month: "short", year: "numeric" })}
                    </div>
                    <div className="text-muted-foreground">{t("events.all_day")}</div>
                  </>
                );
              }
              if (multiDay) {
                return (
                  <>
                    <div className="font-medium text-foreground">
                      {formatEventDate(startD)}
                      <span className="ms-1.5 font-normal text-muted-foreground">
                        {format(startD, timeDisplayFmt)}
                      </span>
                    </div>
                    <div className="font-medium text-foreground">
                      {formatEventDate(endD)}
                      <span className="ms-1.5 font-normal text-muted-foreground">
                        {format(endD, timeDisplayFmt)}
                      </span>
                    </div>
                    <div className="text-muted-foreground text-xs">
                      ({formatDurationDisplay(durMin, locale)})
                    </div>
                    {zoned && zonedText && (
                      <div className="text-muted-foreground text-xs" data-testid="event-zone-times">
                        {tEvent("zone_only", { times: zonedText.times, zone: zoned.zone })}
                      </div>
                    )}
                  </>
                );
              }
              return (
                <>
                  <span className="font-medium text-foreground">
                    {formatEventDate(startD)}
                  </span>
                  {event.showWithoutTime ? (
                    <span className="text-muted-foreground ms-1.5">{t("events.all_day")}</span>
                  ) : zoned && zonedText ? (
                    <div className="text-muted-foreground" data-testid="event-zone-times">
                      {tEvent("zone_times", { times: zonedText.times, zone: zoned.zone, local: zonedText.local })}
                    </div>
                  ) : (
                    <div className="text-muted-foreground">
                      {format(startD, timeDisplayFmt)} – {format(endD, timeDisplayFmt)}
                      <span className="ms-1.5 text-xs">({formatDurationDisplay(durMin, locale)})</span>
                    </div>
                  )}
                </>
              );
            })()}
          </div>
        </div>

        {/* Location */}
        {locationName && (
          <div className="flex items-start gap-2.5">
            <MapPin className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            {/* A URL opens as a link, a postal address in the maps, as on the card; no maps link while third-party traffic is off (#903). */}
            <a href={locationHref ?? undefined} target="_blank" rel="noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline min-w-0 break-words" title={locationName}>
              {/^https?:\/\//i.test(locationName)
                ? (() => { try { return new URL(locationName).hostname; } catch { return locationName; } })()
                : locationName}
            </a>
          </div>
        )}

        {/* Virtual Location */}
        {virtualLoc && (
          <div className="flex items-start gap-2.5">
            <Video className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <a href={virtualLoc} target="_blank" rel="noreferrer" onClick={gateLinkClick} onAuxClick={gateLinkClick} className="text-sm text-primary hover:underline truncate" title={virtualLoc}>
              {(() => { try { return new URL(virtualLoc).hostname; } catch { return virtualLoc; } })()}
            </a>
          </div>
        )}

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
                  <div key={p.id} className="flex items-center justify-between gap-2 text-xs">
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
                event.privacy === "private" ? t("form.visibility_private") : null,
                event.privacy === "secret" ? t("form.visibility_secret") : null,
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
        {eventDescription && (
          <div className="flex items-start gap-2.5">
            <AlignLeft className="w-4 h-4 text-muted-foreground mt-0.5 flex-shrink-0" />
            <p className="text-sm text-muted-foreground whitespace-pre-line break-words">
              <LinkifiedText text={eventDescription} />
            </p>
          </div>
        )}

        <EventAttachmentsRow attachments={attachments} onDownload={downloadAttachment} />

        {eventDetailProps && <PluginSlot name="calendar-event-detail" className="w-full" extraProps={eventDetailProps} />}
      </div>
    </div>
  );
}
