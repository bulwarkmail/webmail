import { differenceInCalendarDays, isSameDay } from 'date-fns';
import type { CalendarEvent, CalendarParticipant } from '@/lib/jmap/types';
import { getEventDisplayEndDate, getEventEndDate, getEventStartDate } from '@/lib/calendar-utils';
import { formatTimedDuration, parseDurationSeconds } from '@/lib/calendar-duration';
import {
  getParticipantList,
  hasGuestsWithoutOrganizer,
  participantFieldsToSave,
  participantsAskedAgain,
  userOrganizes,
  type OrganizerOnBehalf,
  type ParticipantSaveContext,
} from '@/lib/calendar-participants';
import { buildOccurrencePatch, resolveOverrideKey } from '@/lib/recurrence-instances';
import { stableJson } from '@/lib/stable-json';
import { occurrencesBefore, seriesOccursAt } from '@/lib/recurrence-expansion';
import { sameRecurrenceRules } from '@/lib/recurrence-rule';
import { fromDisplayDate, getEffectiveTimeZone, getTimeZoneOffsetMs, isValidTimeZone, moveLocalDateTime, toLocalDateTime } from '@/lib/timezone';
import { debug } from '@/lib/debug';
import { calendarAddressKey } from '@/lib/calendar-address';

export interface EditorAttendee {
  kind?: 'resource' | 'location';
  name: string;
  email: string;
  /** Not required to attend (JSCalendar role `optional`). */
  optional?: boolean;
}

/** When an event happens in the editor: display dates, the last day of an all-day event. */
interface EventWhen {
  allDay: boolean;
  start: Date;
  end: Date;
  /** A grid resize gives the elapsed duration on this date, before the scope is known. */
  resizedInGrid?: boolean;
}

/** What the event editor had when it saved, besides the event data it wrote. */
export interface EventEditorState {
  /** The attendees when the editor opened, and when it saved; the organizer is in neither. */
  initialAttendees: EditorAttendee[];
  attendees: EditorAttendee[];
  when: EventWhen;
  /** The user changed the recurrence rule: a series then happens on other days. */
  ruleChanged?: boolean;
  /** The user picked another time zone: the times in the editor are on that zone's clock. */
  timeZoneChanged?: boolean;
  /** The user picked another zone for the end, or went back to the start's (endTimeZone). */
  endTimeZoneChanged?: boolean;
  /** The calendar owner the user organizes for as a delegate (#1761). */
  organizer?: OrganizerOnBehalf;
  /**
   * The word before the meeting link in the description (lib/calendar-join-line.ts),
   * when this save writes that line: the guests hear of it anyway.
   */
  joinWord?: string;
}

/**
 * Whether the editor's dates change when `event` happens: it turns all-day
 * or timed, or its start or end moves - for an all-day event its first or
 * last day. The form's dates and the event's are display dates in the
 * user's zone, compared to the minute the form shows: saving the event in
 * the user's zone instead of its own is no change. Pure, for testing.
 */
export function changesWhen(event: CalendarEvent, next: EventWhen): boolean {
  if (!!event.showWithoutTime !== next.allDay) return true;
  if (next.allDay) {
    return !isSameDay(getEventStartDate(event), next.start)
      || !isSameDay(getEventDisplayEndDate(event), next.end);
  }
  const minute = (date: Date) => Math.floor(date.getTime() / 60_000);
  return minute(getEventStartDate(event)) !== minute(next.start)
    || minute(getEventEndDate(event)) !== minute(next.end);
}

/**
 * `event` after a drag or resize in the grid wrote `updates` (a new start,
 * length or zone) to it. The instants it came with (utcStart, utcEnd) place
 * it where it was, and dates read with them made the move no move: "This and
 * all following" started the new series at the old time, and "All events"
 * left the series where it was.
 */
export function movedEvent(event: CalendarEvent, updates: Partial<CalendarEvent>): CalendarEvent {
  const { utcStart: _start, utcEnd: _end, ...rest } = event;
  return { ...rest, ...updates } as CalendarEvent;
}

/** When `event` happens after a drag or resize wrote `updates`, as the editor would say (EventEditorState.when). */
export function whenAfterMove(event: CalendarEvent, updates: Partial<CalendarEvent>): EventWhen {
  const moved = movedEvent(event, updates);
  const allDay = !!moved.showWithoutTime;
  return {
    allDay,
    start: getEventStartDate(moved),
    end: allDay ? getEventDisplayEndDate(moved) : getEventEndDate(moved),
    resizedInGrid: !allDay && updates.duration !== undefined,
  };
}

export const WHEN_KEYS = ['start', 'duration', 'timeZone', 'endTimeZone', 'showWithoutTime'] as const;
type SeriesWhen = Partial<Pick<CalendarEvent, typeof WHEN_KEYS[number]>>;

/** A display date's wall clock to the minute (the form shows no seconds), as milliseconds. */
function wallClockMinutesMs(date: Date): number {
  return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate(), date.getHours(), date.getMinutes());
}

/** A LocalDateTime ("YYYY-MM-DDTHH:mm:ss") as its wall clock in milliseconds, read as UTC; null when it does not parse. */
function wallClockMs(value: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::(\d{2}))?)?/.exec(value);
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map((part) => Number(part ?? 0));
  const wall = new Date(0);
  wall.setUTCFullYear(year, month - 1, day);
  wall.setUTCHours(hour, minute, second, 0);
  return wall.getTime();
}

/** A LocalDateTime ("YYYY-MM-DDTHH:mm:ss") moved by `ms` on its own wall clock. */
function shiftLocalDateTime(value: string, ms: number): string {
  const wall = wallClockMs(value);
  return wall === null ? value : new Date(wall + ms).toISOString().slice(0, 19);
}

/** `value` moved on the wall clock by as much as `from` moved to `to`. */
function movedLike(value: string, from: string, to: string): string {
  const [before, after] = [wallClockMs(from), wallClockMs(to)];
  return before === null || after === null ? value : shiftLocalDateTime(value, after - before);
}

export type OverrideMap = NonNullable<CalendarEvent['recurrenceOverrides']>;
export type OverrideEntry = Record<string, unknown>;

/** Where a series' occurrences are: what the keys of its overrides, their recurrence ids, are. */
interface SeriesFrame {
  start: string;
  timeZone?: string | null;
  showWithoutTime: boolean;
  recurrenceRules: CalendarEvent['recurrenceRules'];
}

/**
 * Whether `rules` name the days of their occurrences - BYDAY, BYMONTHDAY,
 * BYYEARDAY; other clients write BYDAY even for a single weekday. A start
 * moved by days does not take those occurrences along.
 */
function namesDays(rules: CalendarEvent['recurrenceRules']): boolean {
  return (rules ?? []).some((rule) => !!(rule.byDay?.length || rule.byMonthDay?.length || rule.byYearDay?.length));
}

/**
 * The key an override of the series `from` keeps in the series `to`, or
 * null when `to` has no such occurrence any more. It moves with its
 * occurrence, by as much as `anchor` - the series' start, or where a new
 * series takes over - moved to `to.start` (to the same day at the new time
 * when the series turns all-day or timed). A rule that pins the occurrence
 * where it was - a weekday rule the start moved away from - keeps the key,
 * and an occurrence the new rule does not give is gone. A date the override
 * adds to the series, which no rule gives, moves along.
 *
 * A rule that names the days keeps every occurrence but the anchor on its
 * day, at the series' new time, or has it no more: moved by a day, the
 * Monday of a series on Mondays and Tuesdays is still that Monday. Moved
 * along, its override landed on the Tuesday's and took its place: the
 * cancelled Tuesday came back with the Monday's title, and the Monday lost
 * its change (live on 1.0).
 */
function overrideKeyIn(key: string, from: SeriesFrame, to: SeriesFrame, anchor = from.start): string | null {
  const shifted = movedLike(key, anchor, to.start);
  const moved = to.showWithoutTime ? `${shifted.slice(0, 10)}T00:00:00` : shifted;
  if (!seriesOccursAt(from.start, from.recurrenceRules, key)) return moved;
  if (namesDays(to.recurrenceRules) && wallClockMs(key) !== wallClockMs(anchor)) {
    const onItsDay = `${key.slice(0, 10)}${moved.slice(10)}`;
    return seriesOccursAt(to.start, to.recurrenceRules, onItsDay) ? onItsDay : null;
  }
  if (seriesOccursAt(to.start, to.recurrenceRules, moved)) return moved;
  if (moved !== key && seriesOccursAt(to.start, to.recurrenceRules, key)) return key;
  return null;
}

/**
 * The key each of `overrides` keeps in the series `to` (overrideKeyIn), by
 * its key in `from`, never two on one occurrence. Two still meet when the
 * anchor's override moves onto the day of another - a series of Mondays and
 * Tuesdays that starts a day later - or when an hourly series turns all-day.
 * The override that stays where it is, else the one that stays on its day,
 * else the first keeps the occurrence; the others are left out, and
 * logged, rather than written over it.
 */
function overrideKeysIn(overrides: OverrideMap, from: SeriesFrame, to: SeriesFrame, anchor?: string): Map<string, string> {
  const claims = new Map<string, string[]>();
  for (const key of Object.keys(overrides)) {
    const target = overrideKeyIn(key, from, to, anchor);
    if (target) claims.set(target, [...(claims.get(target) ?? []), key]);
  }
  const keys = new Map<string, string>();
  for (const [target, claimed] of claims) {
    const kept = claimed.find((key) => key === target)
      ?? claimed.find((key) => key.slice(0, 10) === target.slice(0, 10))
      ?? claimed[0];
    keys.set(kept, target);
    if (claimed.length > 1) {
      debug.warn('calendar', 'Recurrence overrides that meet on one occurrence; keeping one', target, kept, claimed);
    }
  }
  return keys;
}

/**
 * `entry` with its attendees asked again (participantsAskedAgain): a whole
 * participants map (an override stored by 0.16) with their answers back at needs-action - but the
 * user's own, under `userEmails` - a pointer at one answer (1.0 returns an
 * override as a PatchObject) left out, so the series' answer counts.
 */
function withAnswersAskedAgain(entry: OverrideEntry, series: CalendarEvent, userEmails: string[]): OverrideEntry {
  const organizer = { organizerCalendarAddress: series.organizerCalendarAddress, replyTo: series.replyTo };
  const result: OverrideEntry = {};
  for (const [key, value] of Object.entries(entry)) {
    if (/^participants\/[^/]+\/participationStatus$/.test(key)) continue;
    const whole = key === 'participants' || /^participants\/[^/]+$/.test(key);
    if (whole && value && typeof value === 'object') {
      const participants = key === 'participants'
        ? value as CalendarEvent['participants']
        : { p: value } as unknown as CalendarEvent['participants'];
      const asked = participantsAskedAgain({ ...organizer, participants }, userEmails);
      result[key] = asked ? (key === 'participants' ? asked : asked.p) : value;
      continue;
    }
    result[key] = value;
  }
  return result;
}

/**
 * `entry` with the participants of a new series, `participants`: pointers
 * into the old ones (1.0 returns an override as a PatchObject) dropped, so
 * the series' count; a whole map (an override stored by 0.16) replaced by
 * the series', or dropped with them: without a map such an override has no
 * attendees, and its occurrence goes to nobody.
 */
function withParticipantsOf(entry: OverrideEntry, participants: CalendarEvent['participants'] | undefined): OverrideEntry {
  const result = Object.fromEntries(Object.entries(entry).filter(([key]) => !key.startsWith('participants/')));
  if (!('participants' in result)) return result;
  if (participants && Object.keys(participants).length > 0) result.participants = participants;
  else delete result.participants;
  return result;
}

/** `date`, a display date in the user's zone, as the wall clock of `timeZone` to the minute, in milliseconds. */
function zonedMinutesMs(date: Date, timeZone: string): number {
  const wall = wallClockMs(toLocalDateTime(fromDisplayDate(date).toISOString(), timeZone)) ?? 0;
  return Math.floor(wall / 60_000) * 60_000;
}

/**
 * How far the editor moved an occurrence from `from` to `to` (display dates)
 * on the series' own clock: its zone's wall clock when it has one. Measured
 * on the user's clock, a move across a week in which only one of the two
 * zones changed to or from daylight saving time moved the series by an hour
 * more or less than the occurrence: from Saturday 10:00 in New York to
 * Monday 11:00 there (16:00 on both days for a user in Berlin) made it
 * Mondays at 10:00.
 */
function seriesClockDelta(from: Date, to: Date, series: CalendarEvent): number {
  const zone = !series.showWithoutTime && series.timeZone && isValidTimeZone(series.timeZone) ? series.timeZone : null;
  return zone
    ? zonedMinutesMs(to, zone) - zonedMinutesMs(from, zone)
    : wallClockMinutesMs(to) - wallClockMinutesMs(from);
}

/**
 * When the series happens after the editor changed one of its occurrences
 * (seriesStartWhen), and the zone its end is in when the editor changed
 * that (endTimeZone, null for the start's): the end of every occurrence is
 * then on that clock. An all-day series has none.
 */
function seriesWhen(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  updates: Partial<CalendarEvent>,
  when: EventWhen,
  timeZoneChanged = false,
): SeriesWhen {
  const result = seriesStartWhen(occurrence, master, updates, when, timeZoneChanged);
  if (when.allDay) {
    if (master.endTimeZone) result.endTimeZone = null;
  } else if (updates.endTimeZone !== undefined && (updates.endTimeZone ?? null) !== (master.endTimeZone ?? null)) {
    result.endTimeZone = updates.endTimeZone;
  }
  return result;
}

/**
 * When the series happens after the editor moved one of its occurrences:
 * its own start moved by as much as the occurrence was, on its own date and
 * in its own zone (seriesClockDelta); the length only when the editor
 * changed it. Nothing when the occurrence did not move.
 */
function seriesStartWhen(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  updates: Partial<CalendarEvent>,
  when: EventWhen,
  timeZoneChanged = false,
): SeriesWhen {
  const newZone = timeZoneChanged && !when.allDay && !master.showWithoutTime && updates.timeZone !== undefined
    ? updates.timeZone
    : undefined;
  if (newZone !== undefined) return seriesInZone(occurrence, master, updates, when, newZone);
  if (!changesWhen(occurrence, when)) return {};
  const result: SeriesWhen = {};
  const allDayChanged = !!master.showWithoutTime !== when.allDay;
  const from = getEventStartDate(occurrence);

  if (when.allDay) {
    // The series' first day as the user sees it, moved by the days the
    // occurrence moved.
    const first = !master.showWithoutTime && master.timeZone
      ? moveLocalDateTime(master.start, master.timeZone, getEffectiveTimeZone())
      : master.start;
    const days = differenceInCalendarDays(when.start, from);
    if (days !== 0 || allDayChanged) {
      result.start = `${shiftLocalDateTime(`${first.slice(0, 10)}T00:00:00`, days * 86_400_000).slice(0, 10)}T00:00:00`;
    }
  } else {
    const delta = seriesClockDelta(from, when.start, master);
    if (delta !== 0 || allDayChanged) result.start = shiftLocalDateTime(master.start, delta);
  }

  // A resize across a clock change lasts a different number of hours on
  // ordinary days. Only the single occurrence uses the elapsed duration.
  let duration = updates.duration;
  if (when.resizedInGrid && !allDayChanged) {
    const minutes = seriesClockDelta(when.start, when.end, master) / 60_000;
    if (minutes > 0) duration = formatTimedDuration(minutes);
  }
  const seconds = parseDurationSeconds(occurrence.duration ?? master.duration);
  // A drag says nothing of the length: set to undefined here, it took the
  // length away from the series that starts with "This and following".
  if (duration !== undefined && (allDayChanged || parseDurationSeconds(duration) !== seconds)) {
    result.duration = duration;
  }
  if (allDayChanged) {
    result.showWithoutTime = when.allDay;
    result.timeZone = updates.timeZone ?? null;
  }
  return result;
}

/**
 * When the series happens after the editor put one of its occurrences on
 * another zone's clock: its start keeps its place on the clock, moved by as
 * much as the occurrence moved from its old zone's clock to the new one's
 * (10:00 in New York, made 10:00 in Tokyo, keeps the series at 10:00 in
 * Tokyo), in the new zone. The keys of its overrides stay, as they are on
 * the series' clock.
 */
function seriesInZone(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  updates: Partial<CalendarEvent>,
  when: EventWhen,
  newZone: string | null,
): SeriesWhen {
  const oldZone = master.timeZone && isValidTimeZone(master.timeZone) ? master.timeZone : null;
  const from = getEventStartDate(occurrence);
  const before = oldZone ? zonedMinutesMs(from, oldZone) : wallClockMinutesMs(from);
  const after = newZone && isValidTimeZone(newZone) ? zonedMinutesMs(when.start, newZone) : wallClockMinutesMs(when.start);
  const result: SeriesWhen = { timeZone: newZone };
  if (after !== before) result.start = shiftLocalDateTime(master.start, after - before);
  if (parseDurationSeconds(updates.duration) !== parseDurationSeconds(occurrence.duration ?? master.duration)) {
    result.duration = updates.duration;
  }
  return result;
}

/** The editor's fields a save changes on its own: when (seriesWhen), who (participantFieldsToSave), which occurrence. */
const NOT_EDITOR_FIELDS = new Set<string>([...WHEN_KEYS, 'recurrenceId', 'participants', 'organizerCalendarAddress', 'replyTo']);

/** The first location's name, or virtual location's URI, as the editor shows it. */
const firstOf = (map: Record<string, { name?: string | null; uri?: string | null }> | null | undefined, field: 'name' | 'uri') =>
  (Object.values(map ?? {})[0]?.[field] ?? '').trim();

/**
 * The fields of `updates` - what the editor wrote for `occurrence` - that
 * the user changed there, compared the way the editor shows them. The
 * editor writes every field it shows, and on an occurrence with an override
 * of its own those are the occurrence's: its title, copied when it got the
 * override, or a room of its own. Written to the whole series, a new room
 * on such an occurrence also gave the series back that occurrence's old
 * title.
 */
function changedEditorFields(
  occurrence: CalendarEvent,
  updates: Partial<CalendarEvent>,
  editor: Pick<EventEditorState, 'ruleChanged'>,
): Partial<CalendarEvent> {
  const ruleChanged = !!editor.ruleChanged;
  const changed: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(updates)) {
    if (NOT_EDITOR_FIELDS.has(key)) continue;
    let differs: boolean;
    switch (key) {
      case 'title':
        differs = (value ?? '') !== (occurrence.title ?? '');
        break;
      case 'description':
        differs = String(value ?? '').trim() !== (occurrence.description ?? '').trim();
        break;
      case 'locations':
        differs = firstOf(value as CalendarEvent['locations'], 'name') !== firstOf(occurrence.locations, 'name');
        break;
      case 'virtualLocations':
        differs = firstOf(value as CalendarEvent['virtualLocations'], 'uri') !== firstOf(occurrence.virtualLocations, 'uri');
        break;
      case 'calendarIds':
        differs = stableJson(Object.keys(value ?? {}).sort()) !== stableJson(Object.keys(occurrence.calendarIds ?? {}).sort());
        break;
      case 'recurrenceRules':
      case 'recurrenceOverrides':
      case 'excludedRecurrenceRules':
        differs = ruleChanged;
        break;
      default:
        differs = stableJson(value) !== stableJson((occurrence as unknown as Record<string, unknown>)[key]);
    }
    if (differs) changed[key] = value;
  }
  return changed as Partial<CalendarEvent>;
}

/** What only the user has to know of: their reminders and colour. */
const OWN_FIELDS = new Set(['color', 'alerts', 'useDefaultAlerts']);

/**
 * Whether `updates` - what the editor wrote for `occurrence` - change nothing
 * its guests need to hear of. The first change to one occurrence gives it a
 * copy of everything, and Stalwart mails every guest about that.
 */
export function isOwnChange(occurrence: CalendarEvent, updates: Partial<CalendarEvent>): boolean {
  const people = occurrence.participants ?? {};
  const next = updates.participants === undefined ? people : updates.participants ?? {};
  return (updates.start ?? occurrence.start) === occurrence.start
    && (updates.timeZone === undefined || updates.timeZone === occurrence.timeZone)
    && (updates.endTimeZone === undefined || (updates.endTimeZone ?? null) === (occurrence.endTimeZone ?? null))
    && (updates.showWithoutTime ?? !!occurrence.showWithoutTime) === !!occurrence.showWithoutTime
    && (updates.duration === undefined || parseDurationSeconds(updates.duration) === parseDurationSeconds(occurrence.duration))
    && Object.keys(next).length === Object.keys(people).length
    && Object.entries(next).every(([id, p]) => stableJson(p) === stableJson(people[id]))
    && Object.keys(changedEditorFields(occurrence, updates, {})).every((key) => OWN_FIELDS.has(key));
}

/** The fields Stalwart mails the guests about, in every version. */
const TOLD_FIELDS = new Set(['title', 'description', 'locations', 'virtualLocations', 'status']);

/**
 * Whether the guests get a mail about `updates`, what the editor wrote for
 * `event`, or get their first one. Not for what only some versions mail about
 * (privacy, attachments: 1.4).
 */
export function tellsGuests(event: CalendarEvent | null | undefined, updates: Partial<CalendarEvent>, editor: EventEditorState): boolean {
  return !event
    || changesWhen(event, editor.when) || !!editor.timeZoneChanged || !!editor.ruleChanged
    || attendeeChanges(editor.initialAttendees, editor.attendees).changed
    || Object.keys(changedEditorFields(event, updates, {})).some((key) => TOLD_FIELDS.has(key));
}

/**
 * `entry`, an override of `series`, with the editor's `changes` to the
 * series, where it holds a value of the field: the override of the
 * occurrence the editor was opened on takes them all - they were made on it
 * - any other one where it only held the series' old value (an override
 * stored by 0.16 keeps a copy of the title, place and details: without
 * this, a renamed series kept its old name on those occurrences). A
 * value an override has of its own stays; one it does not hold comes from
 * the series.
 */
function withSeriesChanges(entry: OverrideEntry, changes: Partial<CalendarEvent>, series: CalendarEvent, opened: boolean): OverrideEntry {
  const result = { ...entry };
  // Only what one occurrence may carry (buildOccurrencePatch): not the
  // rule, the calendar or the default alerts switch.
  for (const [key, value] of Object.entries(buildOccurrencePatch(changes))) {
    // 1.0 returns an override as a PatchObject: a field of its own can be
    // pointers into it (`locations/loc1/name`), which would keep the old
    // value on the occurrence the change was made on.
    const pointers = Object.keys(result).filter((name) => name.startsWith(`${key}/`));
    if (opened && (key in result || pointers.length > 0)) {
      for (const name of pointers) delete result[name];
      result[key] = value;
    } else if (!opened && key in result && stableJson(result[key]) === stableJson((series as unknown as Record<string, unknown>)[key])) {
      result[key] = value;
    }
  }
  return result;
}

/**
 * The series `master` with the categories `keywords` (#1820). An override
 * that holds a copy of the series' old ones (NEW_OVERRIDE_COPIED_KEYS) takes
 * the new ones too, as "All occurrences" gives it a new title
 * (withSeriesChanges); categories an override has of its own stay.
 */
export function seriesKeywordsPatch(master: CalendarEvent, keywords: CalendarEvent['keywords']): Partial<CalendarEvent> {
  const patch: Record<string, unknown> = { keywords };
  for (const [key, override] of Object.entries(master.recurrenceOverrides ?? {})) {
    const entry = override as OverrideEntry;
    if (withSeriesChanges(entry, { keywords }, master, false).keywords !== entry.keywords) {
      patch[`recurrenceOverrides/${key}/keywords`] = keywords;
    }
  }
  return patch as Partial<CalendarEvent>;
}

/**
 * Whether `entry`, the override under `key`, changes nothing about its
 * occurrence in `series`: each value it holds is the series' - its start the
 * occurrence's own. The server's bookkeeping in it does not count.
 */
function changesNothing(entry: OverrideEntry, key: string, series: Partial<CalendarEvent>): boolean {
  return !entry.excluded && Object.entries(entry).every(([name, value]) => {
    if (name === 'sequence' || name === 'updated') return true;
    if (name === 'start') return typeof value === 'string' && wallClockMs(value) === wallClockMs(key);
    return stableJson(value) === stableJson((series as unknown as Record<string, unknown>)[name]);
  });
}

/** An event's attendees as the editor lists them: each address once, without the organizer. */
function attendeesOf(event: CalendarEvent): EditorAttendee[] {
  return getParticipantList(event)
    .filter((p) => !p.isOrganizer && p.email.trim())
    .map((p) => ({ name: p.name, email: p.email.trim(), ...(p.optional ? { optional: true } : {}) }));
}

const attendeeKey = calendarAddressKey;

/** Guest changes the editor can make, independent of order and display names. */
export function attendeeChanges(initial: EditorAttendee[], attendees: EditorAttendee[]) {
  const before = new Set(initial.map((a) => attendeeKey(a.email)));
  const after = new Set(attendees.map((a) => attendeeKey(a.email)));
  const added = attendees.filter((a) => !before.has(attendeeKey(a.email)));
  const removed = new Set([...before].filter((address) => !after.has(address)));
  const wasOptional = new Map(initial.map((a) => [attendeeKey(a.email), !!a.optional]));
  const toggled = new Map(attendees
    .filter((a) => wasOptional.has(attendeeKey(a.email)) && wasOptional.get(attendeeKey(a.email)) !== !!a.optional)
    .map((a) => [attendeeKey(a.email), !!a.optional]));
  return { added, removed, toggled, changed: added.length > 0 || removed.size > 0 || toggled.size > 0 };
}

/**
 * The series' participants after the editor changed one occurrence's: the
 * series' own, with the attendees the user added in the editor or removed
 * from it, and those the user made optional or required. Nothing when none
 * of that happened and the series does not move -
 * the series keeps its participants and their answers as they are - and
 * nothing when someone else organizes the series.
 */
function seriesParticipants(
  master: CalendarEvent,
  editor: EventEditorState,
  context: ParticipantSaveContext,
): Partial<Pick<CalendarEvent, 'participants' | 'organizerCalendarAddress' | 'replyTo'>> {
  const userEmails = [context.userEmail ?? '', ...(context.userEmails ?? [])].filter(Boolean);
  if (!userOrganizes(master, userEmails)) return {};
  const { added, removed, toggled, changed } = attendeeChanges(editor.initialAttendees, editor.attendees);
  if (!changed && (!context.rescheduled || hasGuestsWithoutOrganizer(master))) return {};
  const attendees = [
    ...attendeesOf(master)
      .filter((a) => !removed.has(attendeeKey(a.email)))
      .map((a) => (toggled.has(attendeeKey(a.email)) ? { ...a, optional: toggled.get(attendeeKey(a.email)) } : a)),
    ...added,
  ];
  return participantFieldsToSave(master, attendees, context);
}

/**
 * The series' recurrence overrides once `series` - its change - applies,
 * or undefined when they stay as they are.
 *
 * An override is keyed by its occurrence's recurrence id, where the rule
 * puts the occurrence. A series that moved kept them under the old ids: an
 * excluded occurrence came back, a changed one showed twice (as changed at
 * the old time, and as the series has it), in the attendees' copies too
 * (live on 1.0). Now each override goes with its occurrence
 * (overrideKeysIn), and an override of an occurrence the series no longer
 * has is dropped - every one when the series no longer repeats. An
 * occurrence moved on its own keeps its time, as the user placed it - but
 * the one the editor was opened on takes the move the user made there -
 * while an override that only holds the time the occurrence had moves with
 * it; so does the length. A series turned all-day or timed takes every
 * occurrence along. When the series' attendees are asked again, so they are
 * for each occurrence that moves. What the user changed in the editor goes
 * into the overrides as well (withSeriesChanges).
 */
function seriesOverrides(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  series: Partial<CalendarEvent>,
  options: { ruleChanged: boolean; askAgain: boolean; changes: Partial<CalendarEvent>; userEmails: string[] },
): OverrideMap | null | undefined {
  const overrides = master.recurrenceOverrides;
  if (!overrides || Object.keys(overrides).length === 0) return undefined;
  const resized = series.duration !== undefined;
  const endZoned = series.endTimeZone !== undefined;
  const moves = series.start !== undefined || series.showWithoutTime !== undefined;
  const changes = Object.keys(buildOccurrencePatch(options.changes)).length > 0;
  if (!moves && !resized && !endZoned && !options.ruleChanged && !changes) return undefined;

  const from: SeriesFrame = { start: master.start, showWithoutTime: !!master.showWithoutTime, recurrenceRules: master.recurrenceRules };
  const to: SeriesFrame = {
    start: series.start ?? master.start,
    showWithoutTime: series.showWithoutTime ?? !!master.showWithoutTime,
    recurrenceRules: options.ruleChanged ? series.recurrenceRules ?? null : master.recurrenceRules,
  };
  // "Repeat: none": one event is left, with no occurrence to override. The
  // override of its start stayed: 1.0 applied it to the event - excluded, the
  // event was gone from every range (live).
  if (options.ruleChanged && !to.recurrenceRules?.length) return null;
  const turned = from.showWithoutTime !== to.showWithoutTime;
  const opened = resolveOverrideKey({ recurrenceId: occurrence.recurrenceId ?? master.start });
  const targets = overrideKeysIn(overrides, from, to);

  const result: OverrideMap = {};
  for (const [key, override] of Object.entries(overrides)) {
    const target = targets.get(key);
    if (!target) continue;
    const { updated: _updated, ...rest } = override as OverrideEntry;
    let entry: OverrideEntry = rest;
    if (!entry.excluded) {
      let follows = true;
      if (turned) {
        for (const timing of WHEN_KEYS) delete entry[timing];
      } else {
        if (typeof entry.start === 'string') {
          const pinned = wallClockMs(entry.start) === wallClockMs(key)
            && (entry.timeZone === undefined || entry.timeZone === master.timeZone);
          follows = pinned || key === opened;
          // One that only held its occurrence's time holds the time the
          // occurrence has now; the opened one, moved on its own, takes the
          // editor's move.
          if (pinned) entry.start = movedLike(entry.start, key, target);
          else if (key === opened) entry.start = movedLike(entry.start, from.start, to.start);
        }
        if (resized && typeof entry.duration === 'string'
          && (key === opened || parseDurationSeconds(entry.duration) === parseDurationSeconds(master.duration))) {
          entry.duration = series.duration;
        }
        // An end zone of its own stays, unless it was the series' or this is the one edited.
        if (endZoned && 'endTimeZone' in entry
          && (key === opened || (entry.endTimeZone ?? null) === (master.endTimeZone ?? null))) {
          entry.endTimeZone = series.endTimeZone;
        }
      }
      if (options.askAgain && follows) entry = withAnswersAskedAgain(entry, master, options.userEmails);
      if (changes) entry = withSeriesChanges(entry, options.changes, master, key === opened);
      if (seriesOccursAt(to.start, to.recurrenceRules, target) && changesNothing(entry, target, { ...master, ...series })) continue;
    }
    result[target] = entry as OverrideMap[string];
  }
  // Nothing moved and no override took a change: they stay as they are.
  if (stableJson(result) === stableJson(withoutUpdated(overrides))) return undefined;
  return Object.keys(result).length > 0 ? result : null;
}

/** Overrides without the server's `updated` stamps, as a rewrite sends them. */
function withoutUpdated(overrides: OverrideMap): OverrideMap {
  return Object.fromEntries(Object.entries(overrides).map(([key, override]) => {
    const { updated: _updated, ...rest } = override as OverrideEntry;
    return [key, rest];
  })) as OverrideMap;
}

/**
 * The editor's `updates`, made on `occurrence`, as a change to its whole
 * series `master`.
 *
 * The editor shows one occurrence, so the dates and participants it writes
 * are that occurrence's. Written to the series as they are, the series
 * started on the occurrence's day - the occurrences before it gone, a
 * counted series running longer - and every occurrence got that one
 * occurrence's attendees and answers. The series keeps its own instead:
 * - its details, but for those the user changed (changedEditorFields);
 * - when it happens, unless the occurrence moved; then the series moves by
 *   as much from its own start (seriesWhen);
 * - its participants and their answers, with the attendees the user added
 *   or removed; when the series moves, the user as its organizer asks the
 *   attendees again (participantFieldsToSave);
 * - its overrides, each with its occurrence (seriesOverrides).
 */
export function seriesUpdatesFromOccurrence(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  updates: Partial<CalendarEvent>,
  editor: EventEditorState,
  context: Omit<ParticipantSaveContext, 'rescheduled'>,
): Partial<CalendarEvent> {
  const changes = changedEditorFields(occurrence, updates, editor);
  const series: Partial<CalendarEvent> = { ...changes };
  const when = seriesWhen(occurrence, master, updates, editor.when, editor.timeZoneChanged);
  Object.assign(series, when);
  const rescheduled = Object.keys(when).length > 0 || !!editor.ruleChanged;
  const participants = seriesParticipants(master, editor, { ...context, organizer: editor.organizer, rescheduled });
  Object.assign(series, participants);
  const overrides = seriesOverrides(occurrence, master, series, {
    ruleChanged: !!editor.ruleChanged,
    askAgain: rescheduled && !!participants.participants,
    changes,
    userEmails: [context.userEmail ?? '', ...(context.userEmails ?? [])].filter(Boolean),
  });
  if (overrides !== undefined) series.recurrenceOverrides = overrides;
  return series;
}


/** The recurrence id of `occurrence`, the key of its override in its series. */
function splitKeyOf(occurrence: CalendarEvent): string {
  return resolveOverrideKey(occurrence) ?? occurrence.start;
}


/**
 * The UNTIL that ends `series` just before its occurrence at `splitKey`: a
 * second before it, on the series' own clock - and earlier by as much as the
 * series' zone is behind UTC. Stalwart (seen on 0.16.23, not probed on
 * 1.x) takes the UNTIL for the series' wall clock, turns it into UTC and compares that with the
 * wall clock of each occurrence: in New York "until 09:59:59" kept the
 * 10:00 occurrence it was to end before, "until 04:59:59" ends before it.
 * 1.0 reads the UNTIL on the series' clock, and ends it there either way as
 * long as its occurrences are further apart than that - hours, for a daily
 * or weekly series never. The offset is the larger of the split's day and
 * the day before, for a change of daylight saving time between them.
 */
function untilBefore(splitKey: string, series: CalendarEvent): string {
  let back = 1000;
  const zone = !series.showWithoutTime && series.timeZone && isValidTimeZone(series.timeZone) ? series.timeZone : null;
  if (zone) {
    const instant = new Date(`${moveLocalDateTime(splitKey.slice(0, 19), zone, 'UTC')}Z`);
    if (!Number.isNaN(instant.getTime())) {
      const offsets = [instant, new Date(instant.getTime() - 86_400_000)].map((at) => getTimeZoneOffsetMs(at, zone));
      back += Math.max(0, -Math.min(...offsets));
    }
  }
  return shiftLocalDateTime(splitKey, -back);
}

/**
 * The rules of the series "this and the following occurrences" becomes:
 * the old ones, each with what is left of its COUNT - the occurrences
 * before `splitKey` stay with the old series. Copied as they were, the new
 * series ran the whole count again from the split. An UNTIL stays.
 */
function remainingRules(
  rules: CalendarEvent['recurrenceRules'],
  seriesStart: string,
  splitKey: string,
): CalendarEvent['recurrenceRules'] {
  if (!rules) return rules;
  return rules.map((rule) => (rule.count
    ? { ...rule, count: Math.max(1, rule.count - occurrencesBefore(seriesStart, rule, splitKey)) }
    : rule));
}

/**
 * The overrides of the new series "this and the following occurrences"
 * becomes: those the old series had from the split on (truncateSeries),
 * each with its occurrence (overrideKeysIn). They keep what the organizer
 * changed - an exclusion, a title, a time of their own - but take the new
 * series' participants (withParticipantsOf): it asks every attendee again,
 * for each occurrence, and an attendee's answer to one occurrence of the old
 * series (Stalwart keeps it as an override holding that attendee) would
 * leave the others out of it. They take what the user changed in the editor
 * as `series`, the old series, took it (withSeriesChanges). The occurrence
 * the editor was opened on is the new series' first: moved on its own, it
 * stays off the new series' rhythm by as much as before, plus the editor's
 * move.
 */
function followingOverrides(
  overrides: OverrideMap | undefined,
  splitKey: string,
  from: SeriesFrame,
  to: SeriesFrame & { participants?: CalendarEvent['participants']; duration?: string; endTimeZone?: string | null },
  series: CalendarEvent,
  changes: Partial<CalendarEvent>,
  newSeries: Partial<CalendarEvent>,
): OverrideMap | undefined {
  if (!overrides || Object.keys(overrides).length === 0 || !to.recurrenceRules?.length) return undefined;
  const turned = from.showWithoutTime !== to.showWithoutTime;
  const resized = parseDurationSeconds(to.duration) !== parseDurationSeconds(series.duration);
  const endZoned = (to.endTimeZone ?? null) !== (series.endTimeZone ?? null);
  const targets = overrideKeysIn(overrides, from, to, splitKey);
  const result: OverrideMap = {};
  for (const [key, override] of Object.entries(overrides)) {
    const target = targets.get(key);
    if (!target) continue;
    const opened = key === splitKey;
    // The new series starts at a SEQUENCE of its own. The old series' number
    // came along, and the server listed that occurrence twice in the new
    // series, changed and as the series has it (seen on 0.16.23).
    const { updated: _updated, sequence: _sequence, ...rest } = override as OverrideEntry;
    let entry = withParticipantsOf(rest, to.participants);
    if (!entry.excluded) {
      if (turned) {
        for (const timing of WHEN_KEYS) delete entry[timing];
      } else if (typeof entry.start === 'string') {
        if (wallClockMs(entry.start) === wallClockMs(key)) {
          entry.start = target;
        } else if (opened) {
          entry.start = movedLike(entry.start, splitKey, to.start);
        } else if (entry.timeZone === undefined && (from.timeZone ?? null) !== (to.timeZone ?? null)) {
          // A time of its own, on the old series' clock.
          entry.timeZone = from.timeZone ?? null;
        }
      }
      if (!turned && resized && typeof entry.duration === 'string'
        && (opened || parseDurationSeconds(entry.duration) === parseDurationSeconds(series.duration))) {
        entry.duration = to.duration;
      }
      if (!turned && endZoned && 'endTimeZone' in entry
        && (opened || (entry.endTimeZone ?? null) === (series.endTimeZone ?? null))) {
        entry.endTimeZone = to.endTimeZone ?? null;
      }
      entry = withSeriesChanges(entry, changes, series, opened);
      if (seriesOccursAt(to.start, to.recurrenceRules, target) && changesNothing(entry, target, newSeries)) continue;
    }
    result[target] = entry as OverrideMap[string];
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** What of the old series a new one made from it keeps: its details, where and when, and its reminders. */
const FOLLOWING_SERIES_KEYS = [
  'title', 'description', 'descriptionContentType', 'locations', 'virtualLocations', 'links', 'keywords',
  'categories', 'color', 'locale', 'status', 'freeBusyStatus', 'privacy', 'calendarIds', 'useDefaultAlerts',
  'duration', 'timeZone', 'endTimeZone', 'showWithoutTime',
] as const;

/**
 * The new series "this and the following occurrences" becomes: the old
 * series with what the user changed in the editor, from `occurrence` on,
 * with what is left of its COUNT and the overrides it takes over
 * (`overrides`, from truncateSeries). It is a new event with a UID of its
 * own, so every attendee is asked (participantsAskedAgain): Stalwart invites
 * to a new event only attendees who have not answered, and with the answers
 * the old series had, those who had answered never got the new one. That
 * goes for the user too when they attend it: 1.0 invites them like anyone
 * else.
 *
 * It goes on where the old series would have: from the split occurrence's
 * recurrence id, on the old series' clock and in its zone, moved only as far
 * as the editor moved the occurrence (seriesWhen). It started at the
 * occurrence's own time, in the user's zone: a Monday meeting in New York
 * whose one occurrence had moved to Tuesday became a Tuesday series in
 * Berlin from there on. What the editor showed of that occurrence alone -
 * its own time, a title of its own - stays with it (followingOverrides).
 * Without the editor's state the updates are the new series as they are.
 */
export function followingSeriesData(
  occurrence: CalendarEvent,
  master: CalendarEvent,
  updates: Partial<CalendarEvent>,
  originalRules: CalendarEvent['recurrenceRules'],
  options: { editor?: EventEditorState; overrides?: OverrideMap } = {},
): Partial<CalendarEvent> {
  const { editor } = options;
  const splitKey = splitKeyOf(occurrence);
  // A rule the user changed in the editor is the new series' own, its COUNT
  // included; one the user left alone continues the old series.
  const ruleChanged = editor
    ? !!editor.ruleChanged
    : updates.recurrenceRules !== undefined && !sameRecurrenceRules(updates.recurrenceRules, originalRules);
  const changes = editor ? changedEditorFields(occurrence, updates, editor) : updates;
  const { recurrenceRules: editorRules, ...changed } = changes;

  const data: Partial<CalendarEvent> = {};
  for (const key of FOLLOWING_SERIES_KEYS) {
    if (master[key] !== undefined) (data as Record<string, unknown>)[key] = master[key];
  }
  data.calendarIds = { ...master.calendarIds };
  // While the calendar's default reminders are on, 1.0 lists them as the
  // series' own: they come with the switch, not as copies.
  if (!master.useDefaultAlerts && master.alerts) data.alerts = master.alerts;
  Object.assign(data, changed);
  data.recurrenceRules = ruleChanged && editorRules !== undefined ? editorRules : remainingRules(originalRules, master.start, splitKey);
  if (editor) {
    Object.assign(data, seriesWhen(occurrence, { ...master, start: splitKey }, updates, editor.when, editor.timeZoneChanged));
    data.start ??= splitKey;
    for (const key of ['participants', 'organizerCalendarAddress'] as const) {
      if (updates[key] !== undefined) (data as Record<string, unknown>)[key] = updates[key];
    }
  } else {
    data.start = updates.start || occurrence.recurrenceId || occurrence.start;
  }
  delete data.id;
  delete data.uid;
  delete data.recurrenceId;
  delete data.recurrenceOverrides;
  if (data.participants) {
    // The series' organizer, by the exact address it is organized under: the
    // editor writes one only for an event that had none. Stalwart takes the
    // owner participant (live); without the address a server may make the
    // user who created the rest its organizer instead (0.16.23 did).
    data.organizerCalendarAddress ??= master.organizerCalendarAddress;
    // What the old series' invitations and answers left on them stays there.
    const participants = Object.fromEntries(Object.entries(data.participants).map(([id, p]) => {
      const { participationComment: _comment, scheduleStatus: _status, scheduleUpdated: _updated, scheduleSequence: _sequence, sentBy, isOwner, ...rest } = p;
      // A guest's sentBy is who answered for them, the organizer's who organizes for them.
      const own = p.roles?.owner ? { ...(sentBy ? { sentBy } : {}), ...(isOwner ? { isOwner } : {}) } : {};
      return [id, { ...rest, ...own } as CalendarParticipant];
    }));
    data.participants = participantsAskedAgain({ participants, organizerCalendarAddress: data.organizerCalendarAddress }) ?? participants;
  }
  const overrides = followingOverrides(
    options.overrides, splitKey,
    { start: master.start, timeZone: master.timeZone, showWithoutTime: !!master.showWithoutTime, recurrenceRules: originalRules },
    {
      start: data.start!, timeZone: data.timeZone, showWithoutTime: !!data.showWithoutTime,
      recurrenceRules: data.recurrenceRules ?? null, participants: data.participants, duration: data.duration,
      endTimeZone: data.endTimeZone,
    },
    master, editor ? changed : {}, data,
  );
  if (overrides) data.recurrenceOverrides = overrides;
  return data;
}

/** The shortened series, the changes for a rollback and the overrides for its successor. */
export function truncateSeriesData(master: CalendarEvent, occurrence: CalendarEvent) {
  const originalRules = master.recurrenceRules
    ? JSON.parse(JSON.stringify(master.recurrenceRules))
    : null;
  const splitKey = splitKeyOf(occurrence);
  const until = untilBefore(splitKey, master);
  const truncatedRules = (master.recurrenceRules || []).map(rule => ({
    ...rule,
    until,
    count: null,
  }));
  const patch: Record<string, unknown> = { recurrenceRules: truncatedRules };
  const restore: Partial<CalendarEvent> = { recurrenceRules: originalRules };
  const removed: OverrideMap = {};
  const split = wallClockMs(splitKey);
  for (const [key, override] of Object.entries(master.recurrenceOverrides ?? {})) {
    const at = wallClockMs(key);
    if (at === null || split === null || at < split) continue;
    removed[key] = override;
    patch[`recurrenceOverrides/${key}`] = null;
  }
  // Put back as the whole map: a pointer into it fails while the series has
  // no overrides at all, which the truncation may just have left it with.
  if (Object.keys(removed).length > 0) restore.recurrenceOverrides = withoutUpdated(master.recurrenceOverrides!);
  return { patch, restore, removed };
}
