import type { CalendarEvent, CalendarParticipant } from "@/lib/jmap/types";
import { descriptionAsText } from "@/lib/calendar-description";

const MAX_LINE_OCTETS = 75;
const utf8 = new TextEncoder();

// RFC 5545 §3.1: lines of at most 75 octets, folded between characters. Cut
// by UTF-16 units, a fold could split an emoji, which the file then held as
// two U+FFFD.
function foldLine(line: string): string {
  const chunks: string[] = [];
  let chunk = "";
  let octets = 0;
  for (const char of line) {
    const size = utf8.encode(char).length;
    if (octets + size > MAX_LINE_OCTETS) {
      chunks.push(chunk);
      chunk = " ";
      octets = 1;
    }
    chunk += char;
    octets += size;
  }
  chunks.push(chunk);
  return chunks.join("\r\n");
}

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

// RFC 5545 §3.3.11 - escape backslash, semicolon, comma, and newline in TEXT values.
function escapeText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r\n|\r|\n/g, "\\n");
}

// RFC 5545 §3.2: a parameter value holding ":", ";" or "," is quoted, and
// can't hold a DQUOTE or a line break. Unquoted, "CN=Ops: Alice" ended the
// parameters at the colon.
function paramValue(value: string): string {
  const clean = value.replace(/"/g, "'").replace(/[\r\n]+/g, " ");
  return /[:;,]/.test(clean) ? `"${clean}"` : clean;
}

function stripDateSeparators(value: string): string {
  return value.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function dateOnly(value: string): string {
  return value.replace(/-/g, "").substring(0, 8);
}

function formatNow(): string {
  return stripDateSeparators(new Date().toISOString().replace(/\.\d{3}/, ""));
}

function pushDateProp(
  lines: string[],
  prop: "DTSTART" | "DTEND" | "EXDATE",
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
    lines.push(`${prop};TZID=${tz}:${basic}`);
  } else {
    lines.push(`${prop}:${basic}`);
  }
}

function pushFrequencyRule(lines: string[], event: CalendarEvent): void {
  const rule = event.recurrenceRules?.[0];
  if (!rule) return;
  const parts: string[] = [`FREQ=${rule.frequency.toUpperCase()}`];
  if (rule.interval && rule.interval > 1) parts.push(`INTERVAL=${rule.interval}`);
  if (rule.count != null) parts.push(`COUNT=${rule.count}`);
  if (rule.until) parts.push(`UNTIL=${stripDateSeparators(rule.until)}`);
  if (rule.byDay?.length) {
    const days = rule.byDay
      .map((d) => `${d.nthOfPeriod ?? ""}${d.day.toUpperCase()}`)
      .join(",");
    parts.push(`BYDAY=${days}`);
  }
  if (rule.byMonthDay?.length) parts.push(`BYMONTHDAY=${rule.byMonthDay.join(",")}`);
  if (rule.byMonth?.length) parts.push(`BYMONTH=${rule.byMonth.join(",")}`);
  lines.push(`RRULE:${parts.join(";")}`);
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
    lines.push(`DESCRIPTION:${escapeText(event.title || "Reminder")}`);
    lines.push("END:VALARM");
  }
}

// The participant's scheduling address: Stalwart 1.0 keeps it only in
// calendarAddress, older data in email or sendTo.
function participantAddress(p: CalendarParticipant): string {
  const address = p.email || p.calendarAddress || p.sendTo?.imip || "";
  return address.replace(/^mailto:/i, "").trim();
}

// The days taken out of a series (RFC 5545 EXDATE), in the form of DTSTART.
function pushExcludedDates(lines: string[], event: CalendarEvent): void {
  if (!event.recurrenceRules?.length || !event.recurrenceOverrides) return;
  for (const [recurrenceId, override] of Object.entries(event.recurrenceOverrides)) {
    if (!(override as { excluded?: boolean } | null)?.excluded) continue;
    pushDateProp(lines, "EXDATE", recurrenceId, event.showWithoutTime, event.timeZone);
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
  const now = formatNow();
  const lines: string[] = [
    "BEGIN:VCALENDAR",
    "PRODID:-//Bulwark Mail//Bulwark Webmail//EN",
    "VERSION:2.0",
    "CALSCALE:GREGORIAN",
    `METHOD:${options.method ?? "PUBLISH"}`,
    "BEGIN:VEVENT",
    `UID:${event.uid}`,
    `DTSTAMP:${now}`,
  ];

  if (event.created) lines.push(`CREATED:${stripDateSeparators(event.created)}`);
  if (event.updated) lines.push(`LAST-MODIFIED:${stripDateSeparators(event.updated)}`);
  if (event.sequence != null) lines.push(`SEQUENCE:${event.sequence}`);

  if (event.start) {
    pushDateProp(lines, "DTSTART", event.start, event.showWithoutTime, event.timeZone);
  }
  if (event.utcEnd) {
    pushDateProp(lines, "DTEND", event.utcEnd, event.showWithoutTime, event.timeZone);
  } else if (event.duration) {
    lines.push(`DURATION:${event.duration}`);
  }

  if (event.title) lines.push(`SUMMARY:${escapeText(event.title)}`);
  // DESCRIPTION is plain text; an HTML description goes out as its text.
  const description = descriptionAsText(event);
  if (description) lines.push(`DESCRIPTION:${escapeText(description)}`);
  if (event.status) lines.push(`STATUS:${event.status.toUpperCase()}`);
  if (event.privacy) lines.push(`CLASS:${event.privacy.toUpperCase()}`);
  if (event.freeBusyStatus) {
    lines.push(`TRANSP:${event.freeBusyStatus === "free" ? "TRANSPARENT" : "OPAQUE"}`);
  }

  if (event.locations) {
    const first = Object.values(event.locations)[0];
    if (first?.name) lines.push(`LOCATION:${escapeText(first.name)}`);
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
      : (event.organizerCalendarAddress || "").replace(/^mailto:/i, "").trim();
    const organizer = owner ?? Object.values(event.participants).find(
      (p) => organizerEmail && participantAddress(p).toLowerCase() === organizerEmail.toLowerCase(),
    );
    if (organizerEmail) {
      const cn = organizer?.name ? `;CN=${paramValue(organizer.name)}` : "";
      lines.push(`ORGANIZER${cn}:mailto:${organizerEmail}`);
    }
    for (const p of Object.values(event.participants)) {
      if (p === organizer) continue;
      const email = participantAddress(p);
      if (!email) continue;
      const cn = p.name ? `;CN=${paramValue(p.name)}` : "";
      const partstat = p.participationStatus
        ? `;PARTSTAT=${p.participationStatus.toUpperCase()}`
        : ";PARTSTAT=NEEDS-ACTION";
      const rsvp = p.expectReply ? ";RSVP=TRUE" : "";
      lines.push(`ATTENDEE${cn}${attendeeRole(p)}${partstat}${rsvp}:mailto:${email}`);
    }
  }

  pushFrequencyRule(lines, event);
  pushExcludedDates(lines, event);
  pushAlerts(lines, event);

  lines.push("END:VEVENT");
  lines.push("END:VCALENDAR");

  return lines.map(foldLine).join("\r\n") + "\r\n";
}

function sanitizeFilename(name: string): string {
  const cleaned = name.replace(/[\\/:*?"<>|]/g, "_").trim();
  return cleaned || "event";
}

export function downloadEventICS(event: CalendarEvent): void {
  const ics = eventToICS(event);
  const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${sanitizeFilename(event.title || "event")}.ics`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}
