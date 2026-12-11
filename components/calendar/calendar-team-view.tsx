"use client";

import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocale, useTranslations } from "next-intl";
import { addDays, startOfWeek } from "date-fns";
import { Loader2, UsersGroup } from "@/components/icons";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { TOOLBAR_ACTIVE } from "@/components/ui/toolbar";
import { useCalendarLocale } from "@/hooks/use-calendar-locale";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { checkAvailabilityAccess } from "@/lib/jmap/free-busy";
import { searchHours, workingDaySet } from "@/lib/find-a-time";
import { dayBounds, instantAt } from "@/lib/scheduling-assistant";
import { TEAM_RANGES, gridDayOf, teamDayStatus, type TeamDayStatus, type TeamMember } from "@/lib/team-availability";
import { getEffectiveTimeZone } from "@/lib/timezone";
import { cn } from "@/lib/utils";
import { visibleCalendarOwners } from "./find-a-time";
import { FreeBusyShareButton } from "./free-busy-share-button";
import { ParticipantInput } from "./participant-input";
import { loadScheduleRows, type RowState, type ScheduleOutcome } from "./scheduling-assistant";

/** From this many people away on one day, the day's count is marked. */
const OVERLAP_COUNT = 2;

const NO_MEMBERS: TeamMember[] = [];

const STRIPES = "repeating-linear-gradient(135deg, transparent 0 3px, rgb(255 255 255 / 0.5) 3px 6px)";
const HATCH = "repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 6px)";

type Loaded = { key: string; outcome: ScheduleOutcome } | null;

interface CalendarTeamViewProps {
  /** The display date whose week or month is shown. */
  selectedDate: Date;
}

/**
 * The Team view (#1878): the people the user put on it, one row each, and
 * per day whether they are free, partly busy or away, with the number of
 * people away under each day. One batched free/busy lookup per period and
 * set of people, cached for a few minutes like the event editor's.
 */
export function CalendarTeamView({ selectedDate }: CalendarTeamViewProps) {
  const t = useTranslations("team_availability");
  const tViews = useTranslations("calendar.views");
  const tSchedule = useTranslations("scheduling_assistant");
  const tFind = useTranslations("find_time");
  const tAvail = useTranslations("calendar.participants.availability");
  const locale = useLocale();
  const client = useAuthStore((s) => s.client);
  const account = useAuthStore((s) => s.activeAccountId) ?? "";
  const calendars = useCalendarStore((s) => s.calendars);
  const members = useCalendarStore((s) => s.teamMembers[account] ?? NO_MEMBERS);
  const range = useCalendarStore((s) => s.teamRange);
  const addTeamMember = useCalendarStore((s) => s.addTeamMember);
  const removeTeamMember = useCalendarStore((s) => s.removeTeamMember);
  const setTeamRange = useCalendarStore((s) => s.setTeamRange);
  const workingDaysSetting = useSettingsStore((s) => s.calendarWorkingDays);
  const dayStartHour = useSettingsStore((s) => s.calendarDayStartHour);
  const dayEndHour = useSettingsStore((s) => s.calendarDayEndHour);
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const { weekStartsOn, getMonthGridDays, checkIsSameMonth, checkIsToday, formatDayNumber } = useCalendarLocale();
  const zone = getEffectiveTimeZone();
  const editorId = useId();
  const inputId = useId();
  // Open while the view is empty, and kept open while the first people go in.
  const [editing, setEditing] = useState(() => members.length === 0);

  const days: Date[] = range === "week"
    ? Array.from({ length: 7 }, (_, index) => addDays(startOfWeek(selectedDate, { weekStartsOn }), index))
    : getMonthGridDays(selectedDate).filter((date) => checkIsSameMonth(date, selectedDate));
  const gridDays = days.map(gridDayOf);
  const firstDay = gridDays[0];
  const lastDay = gridDays[gridDays.length - 1];
  const visibleOwners = useMemo(() => visibleCalendarOwners(calendars), [calendars]);
  const membersKey = members.map((member) => member.email).join(",");
  const loadKey = `${firstDay.year}-${firstDay.month}-${firstDay.day}|${gridDays.length}|${membersKey}`;
  const [loaded, setLoaded] = useState<Loaded>(null);

  // After a short pause, so that paging through weeks doesn't spend a call
  // per person on each week passed.
  useEffect(() => {
    if (!client || members.length === 0) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const allowed = await checkAvailabilityAccess(client);
      const outcome: ScheduleOutcome = allowed
        ? await loadScheduleRows(client, {
          attendees: members,
          start: dayBounds(firstDay, zone).start,
          end: dayBounds(lastDay, zone).end,
          visibleOwners,
        }).catch((): ScheduleOutcome => ({ kind: "unavailable" }))
        : { kind: "unavailable" };
      if (!cancelled) setLoaded({ key: loadKey, outcome });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // loadKey stands in for the days and the members.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, loadKey, zone, visibleOwners]);

  // A month is wider than a phone: the selected day comes into view.
  const gridRef = useRef<HTMLDivElement>(null);
  const selectedKey = selectedDate.toDateString();
  useEffect(() => {
    gridRef.current?.querySelector("[data-selected-day]")?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [selectedKey, range, members.length]);

  const outcome = loaded?.key === loadKey ? loaded.outcome : null;
  const rows = outcome?.kind === "ok" ? outcome.rows : null;
  const own = client?.getUsername()?.trim().toLowerCase() ?? "";
  // Until the answers are in: the same people, without their days.
  const shownRows: Array<{ email: string; name: string; you: boolean; state: RowState | null }> = rows ?? [
    { email: "", name: "", you: true, state: null },
    ...members.filter((member) => member.email !== own).map((member) => ({ ...member, you: false, state: null })),
  ];
  const hours = searchHours(dayStartHour, dayEndHour);
  const statuses = useMemo(
    () => rows?.map(({ state }) => (state.kind === "known"
      ? gridDays.map((day) => teamDayStatus(state.periods, day, zone, { from: hours.startMinutes, to: hours.endMinutes }))
      : null)) ?? null,
    // loadKey stands in for the days.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, loadKey, zone, hours.startMinutes, hours.endMinutes],
  );
  const awayCounts = gridDays.map((_, index) => statuses?.filter((row) => row?.[index].kind === "away").length ?? 0);
  const workingDays = workingDaySet(workingDaysSetting);

  const weekdayFormatter = new Intl.DateTimeFormat(locale, { weekday: range === "month" ? "narrow" : "short" });
  const dayFormatter = new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short" });
  const timeFormatter = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hour12: timeFormat === "12h", timeZone: zone });
  const rowName = (row: (typeof shownRows)[number]) => (row.you ? tSchedule("you") : row.name || row.email);
  const statusText = (status: TeamDayStatus) => {
    if (status.kind === "away") return t(status.tentative ? "away_tentative" : "away");
    if (status.kind === "partly") return t(status.tentative ? "partly_tentative" : "partly");
    return t("free");
  };

  const editorShown = editing || members.length === 0;
  const unknownBusy = rows?.some((row) => row.state.kind === "not_checked" && row.state.reason === "unknown") ?? false;

  // Signed out while the view is open.
  if (!client) return null;

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="calendar-team-view">
      <div className="flex flex-wrap items-center gap-2 border-b border-border px-3 py-2">
        <div role="group" aria-label={t("period")} className="inline-flex rounded-md border border-border p-0.5">
          {TEAM_RANGES.map((option) => (
            <button
              key={option}
              type="button"
              aria-pressed={option === range}
              onClick={() => setTeamRange(option)}
              className={cn(
                "rounded px-2.5 py-1 text-sm transition-colors",
                option === range ? TOOLBAR_ACTIVE : "text-muted-foreground hover:bg-muted hover:text-foreground",
              )}
            >
              {tViews(option)}
            </button>
          ))}
        </div>
        {members.length > 0 && (
          <Button
            variant="outline"
            size="sm"
            aria-expanded={editorShown}
            aria-controls={editorId}
            onClick={() => setEditing((open) => !open)}
            className="gap-1.5"
            data-testid="team-availability-edit"
          >
            <UsersGroup className="h-4 w-4" aria-hidden="true" />
            {t("people", { count: members.length })}
          </Button>
        )}
      </div>

      {editorShown && (
        <div id={editorId} className="border-b border-border px-3 py-3">
          <label htmlFor={inputId} className="mb-1.5 block text-sm font-medium text-foreground">{t("add_people")}</label>
          <div className="max-w-md">
            <ParticipantInput
              id={inputId}
              participants={members}
              onAdd={(member) => addTeamMember(account, member)}
              onRemove={(email) => removeTeamMember(account, email)}
            />
          </div>
        </div>
      )}

      {members.length === 0 ? (
        <EmptyState icon={UsersGroup} title={t("empty_title")} description={t("empty")} />
      ) : outcome?.kind === "unavailable" ? (
        <p className="p-4 text-sm text-muted-foreground" role="status">{tAvail("unavailable_on_server")}</p>
      ) : (
        <div ref={gridRef} className="min-h-0 flex-1 overflow-auto">
          <table
            className={cn("border-separate border-spacing-0 text-xs", range === "week" ? "w-full" : "w-max")}
            data-testid="team-availability-grid"
          >
            <thead>
              <tr>
                <th scope="col" className="sticky start-0 top-0 z-20 bg-background">
                  <span className="sr-only">{t("person")}</span>
                </th>
                {days.map((date) => {
                  const today = checkIsToday(date);
                  return (
                    <th
                      key={date.getTime()}
                      scope="col"
                      className={cn(
                        "sticky top-0 z-10 bg-background px-0.5 py-1.5 font-normal text-muted-foreground",
                        range === "month" ? "min-w-8" : "min-w-12",
                      )}
                      title={dayFormatter.format(date)}
                      data-selected-day={date.toDateString() === selectedKey ? "" : undefined}
                    >
                      <div aria-hidden="true">{weekdayFormatter.format(date)}</div>
                      <div
                        className={cn(
                          "mx-auto flex h-6 w-6 items-center justify-center rounded-full text-sm tabular-nums",
                          today ? "bg-primary text-primary-foreground" : "text-foreground",
                        )}
                        aria-current={today ? "date" : undefined}
                      >
                        <span aria-hidden="true">{formatDayNumber(date)}</span>
                        <span className="sr-only">{dayFormatter.format(date)}</span>
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {shownRows.map((row, rowIndex) => {
                const reason = row.state?.kind === "not_checked" ? tFind(`reason_${row.state.reason}`) : null;
                return (
                  <tr key={row.you ? "" : row.email} data-row={row.you ? "you" : row.email} data-row-state={row.state?.kind ?? "loading"}>
                    <th
                      scope="row"
                      className="sticky start-0 z-10 max-w-32 truncate bg-background px-3 text-start font-normal text-foreground sm:max-w-48"
                      title={[row.email, reason].filter(Boolean).join(": ") || undefined}
                    >
                      {rowName(row)}
                      {reason && <span className="sr-only">: {reason}</span>}
                    </th>
                    {days.map((date, dayIndex) => {
                      const status = statuses?.[rowIndex]?.[dayIndex] ?? null;
                      const text = status ? statusText(status) : null;
                      return (
                        <td
                          key={date.getTime()}
                          className={cn("h-8 p-0.5", !workingDays.has(date.getDay()) && "bg-muted/50")}
                          title={text ? `${dayFormatter.format(date)}: ${text}` : undefined}
                          data-status={status ? `${status.kind}${status.tentative ? "-tentative" : ""}` : undefined}
                        >
                          <DayBlock status={status} notChecked={row.state?.kind === "not_checked"} />
                          {text && <span className="sr-only">{text}</span>}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr>
                <th scope="row" className="sticky start-0 z-10 bg-background px-3 pt-1 text-start font-normal text-muted-foreground">
                  {t("away_count")}
                </th>
                {awayCounts.map((count, dayIndex) => (
                  <td
                    key={days[dayIndex].getTime()}
                    className={cn(
                      "pt-1 text-center tabular-nums",
                      count >= OVERLAP_COUNT ? "font-semibold text-destructive" : "text-muted-foreground",
                    )}
                    data-away-count={count}
                  >
                    {count > 0 ? count : ""}
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>

          {/* Kept in view while a month is scrolled sideways. */}
          <div className="sticky start-0 space-y-1 px-3 py-3 text-xs text-muted-foreground">
            {!outcome && (
              <p className="flex items-center gap-1.5" role="status">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                {tSchedule("loading")}
              </p>
            )}
            <Legend
              away={t("away")}
              partly={t("partly")}
              tentative={t("tentative")}
            />
            <p>
              {t("away_rule", {
                start: timeFormatter.format(instantAt(firstDay, hours.startMinutes, zone)),
                end: timeFormatter.format(instantAt(firstDay, hours.endMinutes, zone)),
              })}
            </p>
            {outcome?.kind === "ok" && outcome.rateLimited && <p role="status">{tFind("rate_limited")}</p>}
            {unknownBusy && <p>{tFind("unknown_note")}</p>}
            {outcome?.kind === "ok" && outcome.directoryQueriesOff && <p>{tFind("directory_off")}</p>}
            {unknownBusy && <FreeBusyShareButton className="mt-2" />}
          </div>
        </div>
      )}
    </div>
  );
}

/** One person's day: hatched when they couldn't be checked, empty while loading. */
function DayBlock({ status, notChecked }: { status: TeamDayStatus | null; notChecked: boolean }) {
  if (notChecked) {
    return <div className="h-full rounded-sm text-muted-foreground/40" style={{ backgroundImage: HATCH }} aria-hidden="true" />;
  }
  const style: CSSProperties | undefined = status?.tentative ? { backgroundImage: STRIPES } : undefined;
  return (
    <div
      className={cn(
        "h-full rounded-sm",
        status?.kind === "away" ? "bg-muted-foreground/70" : status?.kind === "partly" ? "bg-muted-foreground/30" : "bg-muted",
      )}
      style={style}
      aria-hidden="true"
    />
  );
}

function Legend({ away, partly, tentative }: { away: string; partly: string; tentative: string }) {
  const swatch = "inline-block h-3 w-4 rounded-sm align-middle";
  return (
    <p className="flex flex-wrap items-center gap-x-4 gap-y-1" aria-hidden="true">
      <span className="flex items-center gap-1.5"><span className={cn(swatch, "bg-muted-foreground/70")} />{away}</span>
      <span className="flex items-center gap-1.5"><span className={cn(swatch, "bg-muted-foreground/30")} />{partly}</span>
      <span className="flex items-center gap-1.5">
        <span className={cn(swatch, "bg-muted-foreground/70")} style={{ backgroundImage: STRIPES }} />
        {tentative}
      </span>
    </p>
  );
}
