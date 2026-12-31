import { calendarAddressKey, calendarEmail } from '@/lib/calendar-address';
import type { CalendarEvent, CalendarParticipant, CalendarRecurrenceRule } from "@/lib/jmap/types";
import { downloadBlob } from "@/lib/download-blob";
import { exportFileStem } from "@/lib/export-filename";
import { normalizeAllDayDuration } from "@/lib/calendar-utils";
import { parseDurationParts } from "@/lib/calendar-duration";
import { applyOverridePatch } from "@/lib/recurrence-instances";
import { fromWallClock, getWallClock, isValidTimeZone, parseLocalDateTime } from "@/lib/timezone-core";
import { endInstant } from "@/lib/calendar-zoned-time";
import { seriesOccursAt } from "@/lib/recurrence-expansion";
import { descriptionAsText } from "@/lib/calendar-description";
import { escapeIcsText, foldIcsLine, icsParamValue } from "@/lib/ics-format";

/** The URI a video link holds: the value itself, else the first web link in pasted text. */
function uriIn(value: string): string | null {
  const trimmed = value.trim();
  if (/^[a-z][a-z0-9+.-]*:[^\s]+$/i.test(trimmed)) return trimmed;
  const link = /https?:\/\/[^\s<>"']+/i.exec(trimmed)?.[0];
  // Trailing punctuation belongs to the sentence, not the link.
  return link ? link.replace(/[).,;:!?\]]+$/, "") : null;
}

// RFC 8984 §4.4.6 roles as RFC 5545 ROLE. REQ-PARTICIPANT is the default
// and goes unsaid.
function attendeeRole(p: CalendarParticipant): string {
  if (p.roles?.chair) return ";ROLE=CHAIR";
  if (p.roles?.optional) return ";ROLE=OPT-PARTICIPANT";
  if (p.roles?.informational) return ";ROLE=NON-PARTICIPANT";
  return "";
}


function stripDateSeparators(value: string): string {
  return value.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function dateOnly(value: string): string {
  return value.replace(/-/g, "").substring(0, 8);
}

/**
 * The day after an all-day event's last one, counted from its start: the
 * date of utcEnd is a day early in zones east of UTC.
 */
function allDayEnd(start: string, duration: string): string {
  const days = parseDurationParts(normalizeAllDayDuration(duration) ?? "P1D")?.days ?? 1;
  const end = new Date(`${start.substring(0, 10)}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() + days);
  return end.toISOString();
}

/**
 * The end of a timed event that ends in another zone than it starts in
 * (endTimeZone, a flight), as the clock there reads it: "20261210T220000".
 * Null without one, or when its start isn't known as an instant.
 */
function zonedEnd(event: CalendarEvent): string | null {
  if (event.showWithoutTime || !event.endTimeZone || !isValidTimeZone(event.endTimeZone)) return null;
  if (!event.timeZone || !isValidTimeZone(event.timeZone)) return null;
  let end = event.utcEnd ? new Date(event.utcEnd) : null;
  if (!end || Number.isNaN(end.getTime())) {
    const wall = event.start ? parseLocalDateTime(event.start) : null;
    if (!wall) return null;
    end = endInstant(fromWallClock(wall, event.timeZone), event.duration, event.timeZone);
  }
  if (Number.isNaN(end.getTime())) return null;
  const w = getWallClock(end, event.endTimeZone);
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return `${pad(w.year, 4)}${pad(w.month)}${pad(w.day)}T${pad(w.hour)}${pad(w.minute)}${pad(w.second)}`;
}

function formatNow(): string {
  return stripDateSeparators(new Date().toISOString().replace(/\.\d{3}/, ""));
}

function pushDateProp(
  lines: string[],
  prop: "DTSTART" | "DTEND" | "EXDATE" | "RDATE" | "RECURRENCE-ID",
  value: string,
  showWithoutTime: boolean,
  tz?: string | null,
): void {
  if (showWithoutTime) {
    lines.push(`${prop};VALUE=DATE:${dateOnly(value)}`);
    return;
  }
  if (value.endsWith("Z")) {
    lines.push(`${prop}:${stripDateSeparators(value)}`);
    return;
  }
  const basic = stripDateSeparators(value);
  if (tz) {
    lines.push(`${prop};TZID=${icsParamValue(tz)}:${basic}`);
  } else {
    lines.push(`${prop}:${basic}`);
  }
}

/**
 * RFC 5545 §3.3.10: UNTIL is a date next to an all-day start and an instant in
 * UTC next to one with a zone. Next to a floating start it is floating too.
 */
function untilValue(until: string, event: CalendarEvent): string {
  if (event.showWithoutTime) return dateOnly(until);
  const wall = parseLocalDateTime(until);
  if (!wall || !event.timeZone || !isValidTimeZone(event.timeZone)) return stripDateSeparators(until);
  return stripDateSeparators(fromWallClock(wall, event.timeZone).toISOString());
}

function pushRule(lines: string[], prop: "RRULE" | "EXRULE", rule: CalendarRecurrenceRule, event: CalendarEvent): void {
  const parts: string[] = [`FREQ=${rule.frequency.toUpperCase()}`];
  if (rule.interval && rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count != null) parts.push(`COUNT=${rule.count}`);
  if (rule.until) parts.push(`UNTIL=${untilValue(rule.until, event)}`);
  if (rule.byDay?.length) {
    const days = rule.byDay
      .map((d) => `${d.nthOfPeriod ?? ""}${d.day.toUpperCase()}`)
      .join(",");
    parts.push(`BYDAY=${days}`);
  }
  if (rule.byMonthDay?.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byMonth?.length) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  if (rule.byYearDay?.length) parts.push(`BYYEARDAY=${rule.byYearDay.join(",")}`);
  if (rule.byWeekNo?.length) parts.push(`BYWEEKNO=${rule.byWeekNo.join(",")}`);
  if (rule.byHour?.length) parts.push(`BYHOUR=${rule.byHour.join(",")}`);
  if (rule.byMinute?.length) parts.push(`BYMINUTE=${rule.byMinute.join(",")}`);
  if (rule.bySecond?.length) parts.push(`BYSECOND=${rule.bySecond.join(",")}`);
  if (rule.bySetPosition?.length) parts.push(`BYSETPOS=${rule.bySetPosition.join(",")}`);
  // Monday is the default in both formats.
  if (rule.firstDayOfWeek && rule.firstDayOfWeek !== "mo") parts.push(`WKST=${rule.firstDayOfWeek.toUpperCase()}`);
  lines.push(`${prop}:${parts.join(";")}`);
}

function pushAlerts(lines: string[], event: CalendarEvent): void {
  if (!event.alerts) return;
  for (const alert of Object.values(event.alerts)) {
    const trigger = alert.trigger;
    if (!trigger) continue;
    lines.push("BEGIN:VALARM");
    lines.push(`ACTION:${(alert.action || "display").toUpperCase()}`);
    if (trigger["@type"] === "OffsetTrigger") {
      const related = trigger.relativeTo === "end" ? ";RELATED=END" : "";
      lines.push(`TRIGGER${related}:${trigger.offset}`);
    } else if (trigger["@type"] === "AbsoluteTrigger") {
      lines.push(`TRIGGER;VALUE=DATE-TIME:${stripDateSeparators(trigger.when)}`);
    }
    lines.push(`DESCRIPTION:${escapeIcsText(event.title || "Reminder")}`);
    lines.push("END:VALARM");
  }
}

// The participant's scheduling address: Stalwart 1.0 keeps it only in
// calendarAddress, older data in email or sendTo.
function participantAddress(p: CalendarParticipant): string {
  const address = p.email || p.calendarAddress || p.sendTo?.imip || "";
  return calendarEmail(address).trim();
}

// The days taken out of a series (RFC 5545 EXDATE), in the form of DTSTART.
function pushExcludedDates(lines: string[], event: CalendarEvent): void {
  if (!event.recurrenceRules?.length || !event.recurrenceOverrides) return;
  for (const [recurrenceId, override] of Object.entries(event.recurrenceOverrides)) {
    if (!(override as { excluded?: boolean } | null)?.excluded) continue;
    pushDateProp(lines, "EXDATE", recurrenceId, event.showWithoutTime, event.timeZone);
  }
}

type Override = Partial<CalendarEvent> & { excluded?: boolean };

/** The series' entries for single occurrences, without the days taken out; an occurrence itself has none. */
function changedOccurrences(event: CalendarEvent): [string, Override][] {
  if (event.recurrenceId || !event.start) return [];
  return Object.entries(event.recurrenceOverrides ?? {} as Record<string, Override>)
    .filter((entry): entry is [string, Override] => !!entry[1] && !(entry[1] as Override).excluded);
}

// The days added to a series beside its rule (RFC 5545 RDATE).
function pushAddedDates(lines: string[], event: CalendarEvent): void {
  for (const [recurrenceId] of changedOccurrences(event)) {
    if (seriesOccursAt(event.start, event.recurrenceRules, recurrenceId)) continue;
    pushDateProp(lines, "RDATE", recurrenceId, event.showWithoutTime, event.timeZone);
  }
}

export interface EventICSOptions {
  /**
   * The iTIP method: PUBLISH for a file to import, REQUEST for an invitation
   * someone forwards (RFC 5546 §3.2.2.6), which keeps the organiser and
   * attendees so the new person's answer goes to the organiser.
   */
  method?: "PUBLISH" | "REQUEST";
}

export function eventToICS(event: CalendarEvent, options: EventICSOptions = {}): string {
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${options.method ?? "PUBLISH"}`,
  ];
  pushEvent(lines, event);
  // Each changed occurrence is an event of its own that replaces the one the
  // rule gives (RFC 5545 §3.8.4.4).
  for (const [recurrenceId, override] of changedOccurrences(event)) {
    if (Object.keys(override).length === 0) continue;
    const planned = { ...event, start: recurrenceId, utcStart: null, utcEnd: null };
    pushEvent(lines, applyOverridePatch<CalendarEvent>(planned, override), { series: event, recurrenceId });
  }
  lines.push("END:VCALENDAR");

  return lines.map(foldIcsLine).join("\r\n") + "\r\n";
}

/** The VEVENT of an event or a series, or with `replaces` that of one changed occurrence. */
function pushEvent(lines: string[], event: CalendarEvent, replaces?: { series: CalendarEvent; recurrenceId: string }): void {
  lines.push("BEGIN:VEVENT", `UID:${event.uid}`, `DTSTAMP:${formatNow()}`);
  if (replaces) {
    pushDateProp(lines, "RECURRENCE-ID", replaces.recurrenceId, replaces.series.showWithoutTime, replaces.series.timeZone);
  }

  if (event.created) lines.push(`CREATED:${stripDateSeparators(event.created)}`);
  if (event.updated) lines.push(`LAST-MODIFIED:${stripDateSeparators(event.updated)}`);
  if (event.sequence != null) lines.push(`SEQUENCE:${event.sequence}`);

  if (event.start) {
    pushDateProp(lines, "DTSTART", event.start, event.showWithoutTime, event.timeZone);
  }
  const endInZone = zonedEnd(event);
  if (event.showWithoutTime && event.start && event.duration) {
    pushDateProp(lines, "DTEND", allDayEnd(event.start, event.duration), true);
  } else if (endInZone) {
    // Where it ends, on that zone's clock (RFC 5545 allows DTEND its own TZID).
    lines.push(`DTEND;TZID=${icsParamValue(event.endTimeZone!)}:${endInZone}`);
  } else if (event.utcEnd) {
    pushDateProp(lines, "DTEND", event.utcEnd, event.showWithoutTime, event.timeZone);
  } else if (event.duration) {
    lines.push(`DURATION:${event.duration}`);
  }

  if (event.title) lines.push(`SUMMARY:${escapeIcsText(event.title)}`);
  // DESCRIPTION is plain text; an HTML description goes out as its text.
  const description = descriptionAsText(event);
  if (description) lines.push(`DESCRIPTION:${escapeIcsText(description)}`);
  if (event.status) lines.push(`STATUS:${event.status.toUpperCase()}`);
  // iCalendar's word for secret (RFC 5545 §3.8.1.3).
  if (event.privacy) lines.push(`CLASS:${event.privacy === "secret" ? "CONFIDENTIAL" : event.privacy.toUpperCase()}`);
  if (event.freeBusyStatus) {
    lines.push(`TRANSP:${event.freeBusyStatus === "free" ? "TRANSPARENT" : "OPAQUE"}`);
  }

  if (event.locations) {
    const first = Object.values(event.locations)[0];
    if (first?.name) lines.push(`LOCATION:${escapeIcsText(first.name)}`);
  }
  // URL takes one URI (RFC 5545 §3.8.4.6) and occurs once. The editor's
  // video link may hold a whole pasted invitation: its link goes out.
  const url = Object.values(event.virtualLocations ?? {})
    .map((loc) => (loc?.uri ? uriIn(loc.uri) : null))
    .find((uri) => uri !== null);
  if (url) lines.push(`URL:${url}`);

  if (event.participants) {
    // The organizer: the owner participant, else the event's organizer
    // address (Stalwart writes ORGANIZER there, and its participant may
    // carry no roles at all).
    const owner = Object.values(event.participants).find((p) => p.roles?.owner && participantAddress(p));
    const organizerEmail = owner
      ? participantAddress(owner)
      : calendarEmail(event.organizerCalendarAddress || "").trim();
    const organizer = owner ?? Object.values(event.participants).find(
      (p) => organizerEmail && calendarAddressKey(participantAddress(p)) === calendarAddressKey(organizerEmail),
    );
    if (organizerEmail) {
      const cn = organizer?.name ? `;CN=${icsParamValue(organizer.name)}` : "";
      lines.push(`ORGANIZER${cn}:mailto:${organizerEmail}`);
    }
    for (const p of Object.values(event.participants)) {
      if (p === organizer) continue;
      const email = participantAddress(p);
      if (!email) continue;
      const cn = p.name ? `;CN=${icsParamValue(p.name)}` : "";
      const partstat = p.participationStatus
        ? `;PARTSTAT=${icsParamValue(p.participationStatus.toUpperCase())}`
        : ";PARTSTAT=NEEDS-ACTION";
      const rsvp = p.expectReply ? ";RSVP=TRUE" : "";
      lines.push(`ATTENDEE${cn}${attendeeRole(p)}${partstat}${rsvp}:mailto:${email}`);
    }
  }

  if (!replaces) {
    for (const rule of event.recurrenceRules ?? []) pushRule(lines, "RRULE", rule, event);
    for (const rule of event.excludedRecurrenceRules ?? []) pushRule(lines, "EXRULE", rule, event);
    pushExcludedDates(lines, event);
    pushAddedDates(lines, event);
  }
  pushAlerts(lines, event);

  lines.push("END:VEVENT");
}

export function downloadEventICS(event: CalendarEvent): void {
  const ics = eventToICS(event);
  downloadBlob(new Blob([ics], { type: "text/calendar;charset=utf-8" }), `${exportFileStem(event.title ?? "", "event")}.ics`);
}
