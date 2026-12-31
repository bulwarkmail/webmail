"use client";

import { forwardRef, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { useLocale, useTranslations } from "next-intl";
import { Loader2 } from "@/components/icons";
import { useAuthStore } from "@/stores/auth-store";
import { useCalendarStore } from "@/stores/calendar-store";
import { useSettingsStore } from "@/stores/settings-store";
import { getEffectiveTimeZone } from "@/lib/timezone";
import type { IJMAPClient } from "@/lib/jmap/client-interface";
import type { BusyPeriod } from "@/lib/jmap/types";
import { checkAvailabilityAccess, emptyMeansFree, lookUpAvailability, refusesAllLookups } from "@/lib/jmap/free-busy";
import { searchHours, workingDaySet } from "@/lib/find-a-time";
import {
  SNAP_MINUTES,
  busySpans,
  combineSpans,
  dayBounds,
  dayOf,
  freeStartTimes,
  instantAt,
  moveSlotTo,
  resizeSlotTo,
  spanOnDay,
  visibleHours,
  workingSpan,
  type BusySpan,
  type GridSpan,
} from "@/lib/scheduling-assistant";
import { cn } from "@/lib/cn";
import { resolveAttendees } from "./participant-availability";
import { suggestTimes, visibleCalendarOwners, type NotCheckedReason, type SuggestionOutcome } from "./find-a-time";
import { FreeBusyShareButton } from "./free-busy-share-button";
import { calendarAddressKey } from "@/lib/calendar-address";

export interface SchedulingAttendee {
  name: string;
  email: string;
  /** An optional attendee is drawn lighter and doesn't count for the free times. */
  optional?: boolean;
}

type Slot = { start: Date; end: Date };

export type RowState =
  | { kind: "known"; periods: BusyPeriod[] }
  | { kind: "not_checked"; reason: NotCheckedReason };

export interface ScheduleRow {
  email: string;
  name: string;
  you: boolean;
  optional: boolean;
  state: RowState;
}

export type ScheduleOutcome =
  | { kind: "ok"; rows: ScheduleRow[]; directoryQueriesOff: boolean; rateLimited: boolean }
  | { kind: "unavailable" };

/**
 * Everyone's busy time over `start`-`end`, the organiser first. One batched
 * availability call (cached for a few minutes); an empty answer counts as
 * free only for someone whose calendar the user can see.
 */
export async function loadScheduleRows(
  client: IJMAPClient,
  input: { attendees: SchedulingAttendee[]; start: Date; end: Date; visibleOwners: Set<string> },
): Promise<ScheduleOutcome> {
  const resolved = await resolveAttendees(client, input.attendees);
  const { own, ownId, directoryQueriesOff } = resolved;
  const people = resolved.people.map((p) => ({
    email: p.email, name: p.attendee.name, optional: !!p.attendee.optional, id: p.id, reason: p.reason as NotCheckedReason | undefined,
  }));

  const ids = [ownId, ...people.flatMap((p) => (p.id ? [p.id] : []))];
  const answers = await lookUpAvailability(client, ids, input.start, input.end);
  if (await refusesAllLookups(client, answers, ownId, input.start, input.end)) return { kind: "unavailable" };
  const rateLimited = Object.values(answers).some((a) => "error" in a && a.error === "rateLimit");

  const mine = answers[ownId];
  const rows: ScheduleRow[] = [{
    email: own,
    name: "",
    you: true,
    optional: false,
    state: mine && "periods" in mine ? { kind: "known", periods: mine.periods } : { kind: "not_checked", reason: "error" },
  }];
  for (const p of people) {
    let state: RowState;
    if (!p.id) state = { kind: "not_checked", reason: p.reason! };
    else {
      const answer = answers[p.id];
      if (!answer || "error" in answer) state = { kind: "not_checked", reason: answer?.error === "forbidden" ? "unknown" : "error" };
      // Stalwart up to 1.3.1 answers no busy time both for an empty calendar
      // and for one the user may not see.
      else if (answer.periods.length === 0 && !emptyMeansFree(client) && !input.visibleOwners.has(p.email)) state = { kind: "not_checked", reason: "unknown" };
      else state = { kind: "known", periods: answer.periods };
    }
    rows.push({ email: p.email, name: p.name, you: false, optional: p.optional, state });
  }
  return { kind: "ok", rows, directoryQueriesOff, rateLimited };
}

/** Whether the editor can show the timeline: a server that answers free/busy, people, a valid window. */
export function useSchedulingAvailable(attendees: SchedulingAttendee[], start: Date | null, end: Date | null): boolean {
  const client = useAuthStore((s) => s.client);
  const supported = !!client?.supportsAvailability?.() && !!client.getPrincipalsAvailability;
  return supported && attendees.length > 0 && !!start && !!end && end.getTime() > start.getTime();
}

interface SchedulingTimelineProps {
  attendees: SchedulingAttendee[];
  /** The event window as instants. */
  start: Date;
  end: Date;
  /** Moves the event to the chosen time. */
  onPick: (slot: Slot) => void;
  /** An existing event's saved window, left out of everyone's busy time. */
  savedWindow?: { start: Date; end: Date } | null;
}

const STRIPES = "repeating-linear-gradient(135deg, transparent 0 3px, rgb(255 255 255 / 0.5) 3px 6px)";
const HATCH = "repeating-linear-gradient(135deg, currentColor 0 1px, transparent 1px 6px)";
/** The hours shown on a day off or without working hours. */
const DEFAULT_HOURS: GridSpan = { from: 8 * 60, to: 18 * 60 };

type Loaded = { key: string; outcome: ScheduleOutcome } | null;

/**
 * The people and their free time, inside the event editor: one row per
 * person over the hours of the event's day, the event on top to click, drag
 * or move with the arrow keys, and a line that says who is busy and when
 * everyone is free. Laid out for the side panel's width.
 */
export const SchedulingTimeline = forwardRef<HTMLDivElement, SchedulingTimelineProps>(function SchedulingTimeline(
  { attendees, start, end, onPick, savedWindow },
  ref,
) {
  const t = useTranslations("scheduling_assistant");
  const tFind = useTranslations("find_time");
  const tAvail = useTranslations("calendar.participants.availability");
  const tCalendar = useTranslations("calendar");
  const locale = useLocale();
  const client = useAuthStore((s) => s.client);
  const calendars = useCalendarStore((s) => s.calendars);
  const timeFormat = useSettingsStore((s) => s.timeFormat);
  const workingDaysSetting = useSettingsStore((s) => s.calendarWorkingDays);
  const dayStartHour = useSettingsStore((s) => s.calendarDayStartHour);
  const dayEndHour = useSettingsStore((s) => s.calendarDayEndHour);
  const zone = getEffectiveTimeZone();
  const hour12 = timeFormat === "12h";
  const hintId = useId();

  // The event while it is dragged; the form gets it when the drag ends.
  const [draft, setDraft] = useState<Slot | null>(null);
  const slot = draft ?? { start, end };
  const day = useMemo(() => dayOf(start, zone), [start, zone]);
  const dayKey = `${day.year}-${day.month}-${day.day}`;
  const visibleOwners = useMemo(() => visibleCalendarOwners(calendars), [calendars]);
  const attendeesKey = attendees.map((a) => `${a.email.toLowerCase()}:${a.optional ? 1 : 0}`).join(",");
  const loadKey = `${dayKey}|${attendeesKey}`;
  const [loaded, setLoaded] = useState<Loaded>(null);

  // One batched lookup per day and set of people, after a short pause so
  // that typing a date doesn't spend a call per person on each keystroke.
  useEffect(() => {
    if (!client) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      const bounds = dayBounds(day, zone);
      const allowed = await checkAvailabilityAccess(client);
      const outcome: ScheduleOutcome = allowed
        ? await loadScheduleRows(client, { attendees, start: bounds.start, end: bounds.end, visibleOwners })
          .catch((): ScheduleOutcome => ({ kind: "unavailable" }))
        : { kind: "unavailable" };
      if (!cancelled) setLoaded({ key: loadKey, outcome });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
    // loadKey stands in for day and the attendees array.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, loadKey, zone, visibleOwners]);

  const outcome = loaded?.key === loadKey ? loaded.outcome : null;
  const rows = outcome?.kind === "ok" ? outcome.rows : null;
  const own = calendarAddressKey(client?.getUsername());
  // Until the day's answers are in: the same people, without busy time.
  const shownRows: Array<Omit<ScheduleRow, "state"> & { state: RowState | null }> = rows ?? [
    { email: "", name: "", you: true, optional: false, state: null },
    ...attendees
      .filter((a) => calendarAddressKey(a.email) !== own)
      .map((a) => ({ email: calendarAddressKey(a.email), name: a.name, you: false, optional: !!a.optional, state: null })),
  ];
  const rowSpans = useMemo(
    () => rows?.map((r) => (r.state.kind === "known" ? busySpans(r.state.periods, day, zone, savedWindow) : null)) ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rows, dayKey, zone, savedWindow],
  );

  const working = workingSpan(day, workingDaySet(workingDaysSetting), searchHours(dayStartHour, dayEndHour));
  const slotSpan = spanOnDay(slot.start, slot.end, day, zone);
  const range = visibleHours(working, slotSpan, working ?? DEFAULT_HOURS);
  const rangeLength = range.to - range.from;
  const pct = (minutes: number) => `${((Math.max(range.from, Math.min(range.to, minutes)) - range.from) / rangeLength) * 100}%`;
  const placed = (span: GridSpan): CSSProperties => ({
    insetInlineStart: pct(span.from),
    width: `calc(${pct(span.to)} - ${pct(span.from)})`,
  });
  const tickStep = rangeLength > 6 * 60 ? 120 : 60;
  const ticks: number[] = [];
  for (let m = Math.ceil(range.from / tickStep) * tickStep; m < range.to; m += tickStep) ticks.push(m);

  // ── The pointer, as a minute of the day ──────────────────────────────────
  const timelineRef = useRef<HTMLDivElement>(null);
  const isRtl = () => !!timelineRef.current && getComputedStyle(timelineRef.current).direction === "rtl";
  const minuteAt = (clientX: number) => {
    const el = timelineRef.current;
    if (!el) return range.from;
    const box = el.getBoundingClientRect();
    if (!box.width) return range.from;
    const x = isRtl() ? box.right - clientX : clientX - box.left;
    return range.from + Math.max(0, Math.min(1, x / box.width)) * rangeLength;
  };
  const drag = useRef<{ mode: "move" | "resize"; offset: number; slot: Slot } | null>(null);
  const onSlotPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || !slotSpan) return;
    e.preventDefault();
    e.stopPropagation();
    e.currentTarget.focus();
    try { e.currentTarget.setPointerCapture?.(e.pointerId); } catch { /* pointer not active */ }
    const resize = !!(e.target as Element).closest("[data-slot-resize]");
    drag.current = { mode: resize ? "resize" : "move", offset: resize ? 0 : minuteAt(e.clientX) - slotSpan.from, slot: { start, end } };
  };
  const onSlotPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d) return;
    const minute = minuteAt(e.clientX);
    d.slot = d.mode === "move" ? moveSlotTo(d.slot, day, minute - d.offset, zone) : resizeSlotTo(d.slot, day, minute, zone);
    setDraft(d.slot);
  };
  const endDrag = () => {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (d && (d.slot.start.getTime() !== start.getTime() || d.slot.end.getTime() !== end.getTime())) onPick(d.slot);
  };
  // The system took the pointer for a gesture of its own: the event stays where it was.
  const cancelDrag = () => {
    drag.current = null;
    setDraft(null);
  };
  // A click (or tap) on the rows puts the event's start there; the event
  // itself moves by dragging, so a click on it changes nothing.
  const onGridClick = (e: React.MouseEvent<HTMLDivElement>) => {
    if ((e.target as Element).closest("[data-slot-block]")) return;
    const minute = Math.floor(minuteAt(e.clientX) / SNAP_MINUTES) * SNAP_MINUTES;
    onPick(moveSlotTo({ start, end }, day, minute, zone));
  };
  const onSlotKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!slotSpan || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
    e.preventDefault();
    // The arrow that points later on the screen: right, or left in RTL.
    const step = ((e.key === "ArrowRight") !== isRtl() ? 1 : -1) * SNAP_MINUTES;
    if (e.shiftKey) onPick(resizeSlotTo({ start, end }, day, slotSpan.to + step, zone));
    else onPick(moveSlotTo({ start, end }, day, slotSpan.from + step, zone));
  };

  // ── What the rows say ─────────────────────────────────────────────────────
  const timeFormatter = new Intl.DateTimeFormat(locale, { hour: "numeric", minute: "2-digit", hour12, timeZone: zone });
  const hourFormatter = new Intl.DateTimeFormat(locale, { hour: "numeric", hour12, timeZone: zone });
  const clock = (minute: number) => timeFormatter.format(instantAt(day, minute, zone));
  const rowName = (r: (typeof shownRows)[number]) => (r.you ? t("you") : r.name || r.email);

  const summary = useMemo(() => {
    if (!rows || !rowSpans || !slotSpan) return null;
    const busy: Array<{ you: boolean; name: string; span: BusySpan }> = [];
    rows.forEach((r, i) => {
      if (r.optional) return;
      const hit = rowSpans[i]?.find((s) => s.from < slotSpan.to && s.to > slotSpan.from);
      if (hit) busy.push({ you: r.you, name: r.name || r.email, span: hit });
    });
    const required = rowSpans.filter((spans, i): spans is BusySpan[] => !!spans && !rows[i].optional);
    const combined = combineSpans(required);
    const length = Math.max(SNAP_MINUTES, slotSpan.to - slotSpan.from);
    const within = working ?? DEFAULT_HOURS;
    const free = freeStartTimes(combined, within, length, { skip: slotSpan.from });
    const unknown = rows.some((r) => !r.optional && r.state.kind === "not_checked");
    return { busy, free, unknown };
  }, [rows, rowSpans, slotSpan, working]);

  const pickStart = (minute: number) => onPick(moveSlotTo({ start, end }, day, minute, zone));

  // "Find the next free time" when the day has none: the ten working days after it.
  const [next, setNext] = useState<{ key: string; busy: boolean; outcome: SuggestionOutcome | null } | null>(null);
  const nextHere = next?.key === loadKey ? next : null;
  // The day and people on screen when a search answers: one asked for
  // another day or other people must not move the event. Taken over at
  // commit, so a render React throws away doesn't count as on screen.
  const loadKeyRef = useRef(loadKey);
  useLayoutEffect(() => { loadKeyRef.current = loadKey; });
  const findNext = async () => {
    if (!client) return;
    const key = loadKey;
    setNext({ key, busy: true, outcome: null });
    const outcome = await suggestTimes(client, {
      attendees,
      durationMs: end.getTime() - start.getTime(),
      now: new Date(Math.max(Date.now(), dayBounds(day, zone).end.getTime())),
      timeZone: zone,
      workingDays: workingDaysSetting,
      dayStartHour,
      dayEndHour,
      visibleOwners,
      ownWindow: savedWindow ?? null,
    }).catch((): SuggestionOutcome => ({ kind: "unavailable" }));
    // Another day or other people on screen now: the event stays where it is,
    // and the search ends, so going back to this day offers it again.
    if (loadKeyRef.current !== key) {
      setNext((now) => (now?.key === key ? null : now));
      return;
    }
    if (outcome.kind === "ok" && outcome.result.slots.length > 0) {
      setNext(null);
      onPick(outcome.result.slots[0]);
      return;
    }
    setNext({ key, busy: false, outcome });
  };

  const unknownBusy = rows?.some((r) => r.state.kind === "not_checked" && r.state.reason === "unknown") ?? false;
  const chosen = tFind("slot", {
    day: new Intl.DateTimeFormat(locale, { weekday: "short", day: "numeric", month: "short", timeZone: zone }).format(slot.start),
    start: timeFormatter.format(slot.start),
    end: timeFormatter.format(slot.end),
  });

  // Signed out while the editor is open.
  if (!client) return null;
  if (outcome?.kind === "unavailable") {
    return (
      <p ref={ref} className="text-sm text-muted-foreground" role="status" data-testid="scheduling-timeline">
        {tAvail("unavailable_on_server")}
      </p>
    );
  }

  return (
    <div ref={ref} data-testid="scheduling-timeline">
      <div className="flex text-xs" data-testid="scheduling-timeline-grid">
        {/* Names */}
        <div className="w-28 shrink-0 pe-2">
          <div className="h-5" />
          {shownRows.map((r) => {
            const reason = r.state?.kind === "not_checked" ? tFind(`reason_${r.state.reason}`) : null;
            return (
              <div
                key={r.you ? "" : r.email}
                className={cn("flex h-8 items-center gap-1 text-foreground", r.optional && "opacity-60")}
                title={[r.email, reason].filter(Boolean).join(": ") || undefined}
              >
                <span className="truncate">{rowName(r)}</span>
                {reason && <span className="sr-only">{reason}</span>}
              </div>
            );
          })}
        </div>

        {/* The hours */}
        <div
          ref={timelineRef}
          className="relative min-w-0 flex-1 cursor-pointer select-none"
          onClick={onGridClick}
          data-testid="scheduling-timeline-hours"
          data-range-from={range.from}
          data-range-to={range.to}
        >
          <div className="relative h-5 text-muted-foreground" aria-hidden="true">
            {ticks.map((m) => (
              <span key={m} className="absolute top-0 -translate-x-1/2 rtl:translate-x-1/2 tabular-nums" style={{ insetInlineStart: pct(m) }}>
                {hourFormatter.format(instantAt(day, m, zone))}
              </span>
            ))}
          </div>
          {shownRows.map((row, i) => {
            const spans = rowSpans?.[i] ?? null;
            return (
              <div
                key={row.you ? "" : row.email}
                className={cn("relative h-8", row.optional && "opacity-50")}
                data-row={row.you ? "you" : row.email}
                data-row-state={row.state?.kind ?? "loading"}
              >
                <div className="absolute inset-x-0 inset-y-1.5 rounded-sm bg-muted" />
                {row.state?.kind === "not_checked" && (
                  <div className="absolute inset-x-0 inset-y-1.5 rounded-sm text-muted-foreground/40" style={{ backgroundImage: HATCH }} />
                )}
                {spans?.filter((s) => s.to > range.from && s.from < range.to).map((s, k) => (
                  <div
                    key={k}
                    className="absolute inset-y-1.5 rounded-sm bg-muted-foreground/45"
                    style={{ ...placed(s), backgroundImage: s.kind === "tentative" ? STRIPES : undefined }}
                    title={`${s.kind === "tentative" ? tAvail("tentative") : tAvail("busy")} ${clock(s.from)} – ${clock(s.to)}`}
                    data-busy={s.kind}
                  />
                ))}
              </div>
            );
          })}

          {slotSpan && slotSpan.to > slotSpan.from && (
            <div
              className="absolute bottom-0 top-5 z-10 cursor-grab touch-none rounded-sm border-2 border-primary bg-primary/10 outline-none focus-visible:ring-2 focus-visible:ring-ring active:cursor-grabbing"
              style={placed(slotSpan)}
              tabIndex={0}
              role="slider"
              aria-valuemin={0}
              aria-valuemax={1440}
              aria-valuenow={slotSpan.from}
              aria-valuetext={chosen}
              aria-label={t("event", { time: chosen })}
              aria-describedby={hintId}
              data-slot-block=""
              data-slot-start={slot.start.toISOString()}
              data-slot-end={slot.end.toISOString()}
              onPointerDown={onSlotPointerDown}
              onPointerMove={onSlotPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={cancelDrag}
              onKeyDown={onSlotKeyDown}
            >
              <div className="absolute inset-y-0 end-0 w-2 cursor-ew-resize" data-slot-resize="" aria-hidden="true" />
            </div>
          )}
        </div>
      </div>
      <p id={hintId} className="sr-only">{t("keyboard_hint")}</p>

      <div className="mt-2 space-y-1 text-sm" role="status" aria-live="polite" data-testid="scheduling-timeline-summary">
        {!outcome && (
          <span className="flex items-center gap-1.5 text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
            {t("loading")}
          </span>
        )}
        {summary?.busy.slice(0, 3).map((b) => {
          const time = `${clock(b.span.from)} – ${clock(b.span.to)}`;
          const maybe = b.span.kind === "tentative";
          return (
            <p
              key={b.you ? "" : b.name}
              className={maybe ? "text-amber-600 dark:text-amber-400" : "text-destructive"}
              data-testid="scheduling-timeline-busy"
            >
              {b.you
                ? t(maybe ? "you_maybe" : "you_busy", { time })
                : t(maybe ? "person_maybe" : "person_busy", { name: b.name, time })}
            </p>
          );
        })}
        {summary && summary.busy.length > 3 && (
          <p className="text-destructive">{tCalendar("form.overlap_more", { count: summary.busy.length - 3 })}</p>
        )}
        {summary && summary.busy.length === 0 && !summary.unknown && (
          <p className="text-foreground" data-testid="scheduling-timeline-all-free">{t("all_free")}</p>
        )}
        {summary && summary.busy.length > 0 && summary.free.length > 0 && (
          <p className="text-foreground" data-testid="scheduling-timeline-free">
            {t.rich("free_at", {
              times: () => {
                let next = 0;
                return (
                  <>
                    {new Intl.ListFormat(locale, { type: "disjunction" }).formatToParts(summary.free.map(clock)).map((part, i) => {
                      if (part.type === "literal") return <span key={i}>{part.value}</span>;
                      const minute = summary.free[next++];
                      return (
                        <button
                          key={i}
                          type="button"
                          className="text-blue-600 hover:underline focus-visible:underline dark:text-blue-400"
                          onClick={() => pickStart(minute)}
                          data-free-start={minute}
                        >
                          {part.value}
                        </button>
                      );
                    })}
                  </>
                );
              },
            })}
          </p>
        )}
        {summary && summary.busy.length > 0 && summary.free.length === 0 && (
          <div className="text-foreground" data-testid="scheduling-timeline-none">
            <p>{t("none_free")}</p>
            {nextHere?.busy ? (
              <span className="mt-1 flex items-center gap-1.5 text-muted-foreground">
                <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />
                {tFind("searching")}
              </span>
            ) : nextHere?.outcome ? (
              <p className="mt-1 text-muted-foreground">
                {nextHere.outcome.kind === "rate_limited" ? tFind("rate_limited")
                  : nextHere.outcome.kind === "unavailable" ? tFind("unavailable")
                  : tFind("none")}
              </p>
            ) : (
              <button
                type="button"
                className="mt-1 text-blue-600 hover:underline focus-visible:underline dark:text-blue-400"
                onClick={() => void findNext()}
                data-testid="scheduling-timeline-find-next"
              >
                {t("find_next")}
              </button>
            )}
          </div>
        )}
      </div>

      {outcome?.kind === "ok" && (outcome.rateLimited || unknownBusy || outcome.directoryQueriesOff) && (
        <div className="mt-2 space-y-1 text-xs text-muted-foreground">
          {outcome.rateLimited && <p role="status">{tFind("rate_limited")}</p>}
          {unknownBusy && <p>{tFind("unknown_note")}</p>}
          {outcome.directoryQueriesOff && <p>{tFind("directory_off")}</p>}
          {unknownBusy && <FreeBusyShareButton className="mt-2" />}
        </div>
      )}
    </div>
  );
});
