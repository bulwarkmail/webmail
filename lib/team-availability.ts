/**
 * The calendar's Team view (#1878): who is away on which day of a week or a
 * month, one row per person, from their free/busy (Principal/getAvailability).
 *
 * Free/busy says when someone is busy, not why, so "away" means busy for all
 * of the day hours the user set for their calendar (the same hours Find a
 * time searches). Days off are judged by the same hours, so a holiday that
 * runs over a weekend shows as one stretch.
 */

import type { BusyPeriod } from "@/lib/jmap/types";
import { busySpans, freeSpans, type GridDay, type GridSpan } from "@/lib/scheduling-assistant";
import type { TeamViewMode } from "@/stores/calendar/types";

/** The Team view's two views, in the order the view menu lists them. */
export const TEAM_VIEWS: TeamViewMode[] = ["team-week", "team-month"];

export function isTeamView(value: unknown): value is TeamViewMode {
  return value === "team-week" || value === "team-month";
}

/** Someone the user put on their Team view. */
export interface TeamMember {
  name: string;
  email: string;
}

function isTeamMember(value: unknown): value is TeamMember {
  if (!value || typeof value !== "object") return false;
  const member = value as Record<string, unknown>;
  return typeof member.name === "string" && typeof member.email === "string" && member.email.includes("@");
}

/** The stored Team view people by account, without anything that isn't one. */
export function readTeams(value: unknown): Record<string, TeamMember[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).flatMap(([account, team]) => (Array.isArray(team) ? [[account, team.filter(isTeamMember)]] : [])),
  );
}

/** On a day: nothing in the day hours, something in them, or all of them taken. */
export type TeamDayKind = "free" | "partly" | "away";

export interface TeamDayStatus {
  kind: TeamDayKind;
  /** Only tentative time makes the day partly busy or away. */
  tentative: boolean;
}

/** The day a display date (a calendar grid's date, lib/timezone.ts) stands for. */
export function gridDayOf(displayDate: Date): GridDay {
  return { year: displayDate.getFullYear(), month: displayDate.getMonth() + 1, day: displayDate.getDate() };
}

/**
 * How taken `day` is within `hours` (minutes from midnight in `timeZone`).
 * Away when no free minute is left; tentative when the confirmed time alone
 * would leave some.
 */
export function teamDayStatus(periods: BusyPeriod[], day: GridDay, timeZone: string, hours: GridSpan): TeamDayStatus {
  const withinHours = busySpans(periods, day, timeZone).filter((span) => span.to > hours.from && span.from < hours.to);
  if (withinHours.length === 0) return { kind: "free", tentative: false };
  const confirmed = withinHours.filter((span) => span.kind === "busy");
  if (freeSpans(withinHours, hours).length === 0) {
    return { kind: "away", tentative: freeSpans(confirmed, hours).length > 0 };
  }
  return { kind: "partly", tentative: confirmed.length === 0 };
}
