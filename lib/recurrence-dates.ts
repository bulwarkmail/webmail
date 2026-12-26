/**
 * The dates a JSCalendar recurrence rule gives (JSCalendar 2.0,
 * draft-ietf-calext-jscalendarbis-15, §3.3.3.1).
 *
 * Rules come from other people's events, so nothing here grows with what a
 * rule could name: a day's times are one shared list, of which only the part
 * inside the asked range is turned into dates, and every step costs from a
 * budget all rules of an event share.
 *
 * Days are counted on the wall clock, as UTC timestamps of its fields: no
 * clock change of the browser moves them. Hourly and finer rules step in
 * elapsed time.
 */
import type { CalendarNDay, CalendarRecurrenceRule } from '@/lib/jmap/types';
import { dateForWall, parseWall, wallFieldsAsUtc, wallMs } from '@/lib/calendar-zoned-time';

const SECOND_MS = 1000;
const MINUTE_MS = 60 * SECOND_MS;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** Dates a series always gets, however short the range. */
export const BASE_OCCURRENCES = 500;
const OCCURRENCES_PER_DAY = 100;
const MAX_OCCURRENCES = 10_000;

/**
 * The most dates one series gives in a range: every quarter of an hour on
 * each day of a view, every hour in the 366 days a plugin may ask for.
 */
export function mostOccurrences(rangeStart: Date, rangeEnd: Date): number {
  const days = Math.ceil((rangeEnd.getTime() - rangeStart.getTime()) / DAY_MS);
  return Math.min(MAX_OCCURRENCES, Math.max(BASE_OCCURRENCES, days * OCCURRENCES_PER_DAY || 0));
}

/**
 * What working out an event's dates may still cost. A step is a day looked at,
 * an hour, minute or second of a finer rule, a pick of BYSETPOS, a stored span
 * or a date checked against an excluding rule.
 */
export interface StepBudget { left: number }

/** Two counted daily rules since 1920 fit in it. */
export const EVENT_STEPS = 100_000;
/** What setting up a rule costs, besides the lists it brings. */
const RULE_STEPS = 20;
/** Entries of a rule's list of times that cost one step to build. */
const TIMES_PER_STEP = 20;

function spend(budget: StepBudget, steps: number): boolean {
  budget.left = Math.max(-1, budget.left - steps);
  return budget.left >= 0;
}

/** What setting up `rule` costs: its lists, and the times of day they multiply to. */
function setupSteps(rule: CalendarRecurrenceRule): number {
  const lists = [rule.byDay, rule.byMonth, rule.byWeekNo, rule.byYearDay, rule.byMonthDay, rule.byHour, rule.byMinute, rule.bySecond, rule.bySetPosition];
  const upTo = (list: number[] | null | undefined, most: number) => Math.min(Math.max(1, list?.length ?? 0), most);
  const times = upTo(rule.byHour, 24) * upTo(rule.byMinute, 60) * upTo(rule.bySecond, 60);
  return RULE_STEPS + lists.reduce((sum, list) => sum + (list?.length ?? 0), 0) + Math.floor(times / TIMES_PER_STEP);
}

const DAY_NAMES = ['su', 'mo', 'tu', 'we', 'th', 'fr', 'sa'];

/** Part of a day (or of an hour or minute): `times[from]` up to, not including, `times[to]`, counted from `base`. */
interface Span { base: number; times: number[]; from: number; to: number }

/** How far `ms` is into its `unit`, also before 1970. */
const into = (ms: number, unit: number) => ms - Math.floor(ms / unit) * unit;
const startOfDay = (ms: number) => ms - into(ms, DAY_MS);

/** The first index in the sorted `values` that is not below `value`. */
function lowerBound(values: number[], value: number): number {
  let low = 0;
  let high = values.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (values[middle] < value) low = middle + 1;
    else high = middle;
  }
  return low;
}

/** The numbers of a rule's part from `min` to `max`, sorted, each once. */
function numbersOf(values: number[] | null | undefined, min: number, max: number): number[] {
  return [...new Set(values ?? [])].filter((value) => value >= min && value <= max).sort((a, b) => a - b);
}

// §3.3.3.1: the parts a rule leaves out come from the start.
function withImplicitParts(rule: CalendarRecurrenceRule, start: Date): CalendarRecurrenceRule {
  const r = { ...rule };
  const freq = r.frequency;
  const startDay = { day: DAY_NAMES[start.getUTCDay()] };
  if (freq !== 'secondly' && !r.bySecond?.length) r.bySecond = [start.getUTCSeconds()];
  if (freq !== 'secondly' && freq !== 'minutely' && !r.byMinute?.length) r.byMinute = [start.getUTCMinutes()];
  if (!isSubDaily(freq) && !r.byHour?.length) r.byHour = [start.getUTCHours()];
  if (freq === 'weekly' && !r.byDay?.length) r.byDay = [startDay];
  if (freq === 'monthly' && !r.byDay?.length && !r.byMonthDay?.length) r.byMonthDay = [start.getUTCDate()];
  if (freq === 'yearly' && !r.byYearDay?.length) {
    if (!r.byMonth?.length && !r.byWeekNo?.length && (r.byMonthDay?.length || !r.byDay?.length)) {
      r.byMonth = [String(start.getUTCMonth() + 1)];
    }
    if (!r.byMonthDay?.length && !r.byWeekNo?.length && !r.byDay?.length) r.byMonthDay = [start.getUTCDate()];
    if (r.byWeekNo?.length && !r.byMonthDay?.length && !r.byDay?.length) r.byDay = [startDay];
  }
  return r;
}

function isSubDaily(frequency: CalendarRecurrenceRule['frequency']): boolean {
  return frequency === 'hourly' || frequency === 'minutely' || frequency === 'secondly';
}

/** The ISO week of a day, and how many weeks its year has: the year its Thursday is in, not always the day's own. */
function isoWeekOf(day: number): { week: number; weeks: number } {
  const thursday = day + (3 - (new Date(day).getUTCDay() + 6) % 7) * DAY_MS;
  const year = new Date(thursday).getUTCFullYear();
  const weekFrom = (at: number) => Math.floor((at - wallFieldsAsUtc(year, 0, 1)) / (7 * DAY_MS)) + 1;
  const december28 = wallFieldsAsUtc(year, 11, 28);
  const itsThursday = december28 + (3 - (new Date(december28).getUTCDay() + 6) % 7) * DAY_MS;
  return { week: weekFrom(thursday), weeks: weekFrom(itsThursday) };
}

/** Whether the rule allows an occurrence on a day. */
function dayMatcher(rule: CalendarRecurrenceRule): (day: number) => boolean {
  const months = rule.byMonth?.length ? new Set(rule.byMonth.map((month) => month.replace('L', ''))) : null;
  const weeks = rule.byWeekNo?.length ? new Set(rule.byWeekNo) : null;
  const yearDays = rule.byYearDay?.length ? new Set(rule.byYearDay) : null;
  const monthDays = rule.byMonthDay?.length ? new Set(rule.byMonthDay) : null;
  // A weekday's number counts in the month, or in the year of a yearly rule without months.
  const numbered = rule.frequency === 'monthly' || rule.frequency === 'yearly';
  const inYear = rule.frequency === 'yearly' && !months;
  const weekdayKey = ({ day, nthOfPeriod }: CalendarNDay) => (numbered && nthOfPeriod != null ? `${day}${nthOfPeriod}` : day);
  const weekdays = rule.byDay?.length ? new Set(rule.byDay.map(weekdayKey)) : null;

  return (day) => {
    const date = new Date(day);
    const year = date.getUTCFullYear();
    const month = date.getUTCMonth();
    const monthDay = date.getUTCDate();
    if (months && !months.has(String(month + 1))) return false;
    const daysInMonth = () => new Date(wallFieldsAsUtc(year, month + 1, 0)).getUTCDate();
    if (monthDays && !monthDays.has(monthDay) && !monthDays.has(monthDay - daysInMonth() - 1)) return false;
    const yearDay = () => Math.round((day - wallFieldsAsUtc(year, 0, 0)) / DAY_MS);
    const daysInYear = () => Math.round((wallFieldsAsUtc(year + 1, 0, 0) - wallFieldsAsUtc(year, 0, 0)) / DAY_MS);
    if (yearDays && !yearDays.has(yearDay()) && !yearDays.has(yearDay() - daysInYear() - 1)) return false;
    if (weeks) {
      const { week, weeks: count } = isoWeekOf(day);
      if (!weeks.has(week) && !weeks.has(week - count - 1)) return false;
    }
    if (weekdays) {
      const name = DAY_NAMES[date.getUTCDay()];
      if (weekdays.has(name)) return true;
      if (!numbered) return false;
      const at = inYear ? yearDay() : monthDay;
      const length = inYear ? daysInYear() : daysInMonth();
      return weekdays.has(`${name}${Math.floor((at - 1) / 7) + 1}`) || weekdays.has(`${name}${-Math.floor((length - at) / 7) - 1}`);
    }
    return true;
  };
}

function daysFrom(first: number, count: number): number[] {
  return Array.from({ length: count }, (_, i) => first + i * DAY_MS);
}

/** The rule as its periods: when the nth can begin, and the spans it holds in order. */
interface Periods {
  /** Whether positions are instants, not wall-clock times. */
  elapsed: boolean;
  /** What working out one period costs. */
  steps: number;
  /** Where the hour, minute, second or day that `position` is in begins: the base its span has. */
  baseOf: (position: number) => number;
  /** The last period that surely ends before `position`. */
  before: (position: number) => number;
  earliest: (n: number) => number;
  spans: (n: number) => { base: number; times: number[] }[];
  /** For an elapsed rule: whether `position` is one of its times, whatever its count. */
  holds: ((position: number) => boolean) | null;
}

function periodsOf(rawRule: CalendarRecurrenceRule, start: Date): Periods {
  const wall = wallMs(start) - start.getMilliseconds();
  const startWall = new Date(wall);
  const rule = withImplicitParts(rawRule, startWall);
  const interval = Math.max(1, Math.floor(rule.interval || 1));
  const matchesDay = dayMatcher(rule);
  const hours = numbersOf(rule.byHour, 0, 23);
  const minutes = numbersOf(rule.byMinute, 0, 59);
  const seconds = numbersOf(rule.bySecond, 0, 59);
  const positions = rule.bySetPosition?.length
    ? [...new Set(rule.bySetPosition)].filter((position) => position !== 0 && Math.abs(position) <= 366)
    : null;

  const picks = positions?.length ?? 0;
  // The picks of BYSETPOS among all times of the days, without listing them.
  const picked = (bases: number[], times: number[]) => {
    if (!positions) return bases.map((base) => ({ base, times }));
    const total = bases.length * times.length;
    const wanted = new Set(positions.map((position) => (position > 0 ? position - 1 : total + position)));
    return [...wanted].filter((i) => i >= 0 && i < total).sort((a, b) => a - b)
      .map((i) => ({ base: bases[Math.floor(i / times.length)] + times[i % times.length], times: [0] }));
  };

  if (isSubDaily(rule.frequency)) {
    const unit = rule.frequency === 'hourly' ? HOUR_MS : rule.frequency === 'minutely' ? MINUTE_MS : SECOND_MS;
    const instant = start.getTime() - start.getMilliseconds();
    // By the wall clock: an hour can begin at half past in UTC.
    const baseOf = (position: number) => position - into(wallMs(new Date(position)), unit);
    const times = unit === HOUR_MS ? minutes.flatMap((minute) => seconds.map((second) => minute * MINUTE_MS + second * SECOND_MS))
      : unit === MINUTE_MS ? seconds.map((second) => second * SECOND_MS) : [0];
    const allowed = (base: number) => {
      const at = wallMs(new Date(base));
      return (!rule.byHour?.length || hours.includes(Math.floor(into(at, DAY_MS) / HOUR_MS)))
        && (unit === HOUR_MS || !rule.byMinute?.length || minutes.includes(Math.floor(into(at, HOUR_MS) / MINUTE_MS)))
        && (unit !== SECOND_MS || !rule.bySecond?.length || seconds.includes(Math.floor(into(at, MINUTE_MS) / SECOND_MS)))
        && matchesDay(startOfDay(at));
    };
    const step = unit * interval;
    return {
      elapsed: true,
      steps: 1 + picks,
      baseOf,
      before: (position) => Math.floor((position - instant) / step) - 1,
      earliest: (n) => baseOf(instant + n * step),
      spans: (n) => {
        const base = baseOf(instant + n * step);
        return allowed(base) ? picked([base], times) : [];
      },
      holds: positions ? null : (position) => {
        const base = baseOf(position);
        return (base - baseOf(instant)) % step === 0 && times[lowerBound(times, position - base)] === position - base && allowed(base);
      },
    };
  }

  const times = hours.flatMap((hour) => minutes.flatMap((minute) =>
    seconds.map((second) => hour * HOUR_MS + minute * MINUTE_MS + second * SECOND_MS)));
  const year = startWall.getUTCFullYear();
  const month = startWall.getUTCMonth();
  const on = (days: number[]) => (times.length > 0 ? picked(days.filter(matchesDay), times) : []);
  const monthDaysOf = (y: number, m: number) => {
    const first = wallFieldsAsUtc(y, m, 1);
    return daysFrom(first, Math.round((wallFieldsAsUtc(y, m + 1, 1) - first) / DAY_MS));
  };

  switch (rule.frequency) {
    case 'yearly': {
      const months = Array.from({ length: 12 }, (_, m) => m)
        .filter((m) => !rule.byMonth?.length || rule.byMonth.some((name) => name.replace('L', '') === String(m + 1)));
      return {
        elapsed: false,
        steps: months.length * 31 + picks,
        baseOf: startOfDay,
        before: (position) => Math.floor((new Date(position).getUTCFullYear() - year) / interval) - 1,
        earliest: (n) => wallFieldsAsUtc(year + n * interval, 0, 1),
        spans: (n) => on(months.flatMap((m) => monthDaysOf(year + n * interval, m))),
        holds: null,
      };
    }
    case 'monthly':
      return {
        elapsed: false,
        steps: 31 + picks,
        baseOf: startOfDay,
        before: (position) => {
          const at = new Date(position);
          return Math.floor(((at.getUTCFullYear() - year) * 12 + at.getUTCMonth() - month) / interval) - 1;
        },
        earliest: (n) => wallFieldsAsUtc(year, month + n * interval, 1),
        spans: (n) => on(monthDaysOf(year, month + n * interval)),
        holds: null,
      };
    default: {
      const weekly = rule.frequency === 'weekly';
      const firstWeekday = Math.max(0, DAY_NAMES.indexOf(rule.firstDayOfWeek || 'mo'));
      const first = startOfDay(wall) - (weekly ? (startWall.getUTCDay() - firstWeekday + 7) % 7 : 0) * DAY_MS;
      const length = weekly ? 7 : 1;
      const step = length * interval * DAY_MS;
      return {
        elapsed: false,
        steps: length + picks,
        baseOf: startOfDay,
        before: (position) => Math.floor((position - first) / step) - 1,
        earliest: (n) => first + n * step,
        spans: (n) => on(daysFrom(first + n * step, length)),
        holds: null,
      };
    }
  }
}

interface Walk {
  /** A date's position among the rule's: its instant or its wall-clock time. */
  position: (date: Date) => number;
  start: number;
  until: number;
  periods: Periods;
}

/** Null when the budget doesn't cover setting the rule up. */
function walkOf(eventStart: Date, rule: CalendarRecurrenceRule, budget: StepBudget): Walk | null {
  if (!spend(budget, setupSteps(rule))) return null;
  const periods = periodsOf(rule, eventStart);
  const position = periods.elapsed ? (date: Date) => date.getTime() : wallMs;
  const until = rule.until ? position(parseWall(rule.until)) : NaN;
  return { position, start: position(eventStart) - eventStart.getMilliseconds(), until: Number.isNaN(until) ? Infinity : until, periods };
}

/**
 * Hands out the rule's dates from `low` up to, not including, `high`, in
 * order, until `onSpan` returns false. Returns the position from which on
 * dates are missing because the budget ran out, else Infinity.
 */
function walk(
  { start, until, periods }: Walk,
  rule: CalendarRecurrenceRule,
  low: number,
  high: number,
  includeStartDate: boolean,
  budget: StepBudget,
  onSpan: (span: Span) => boolean | void,
): number {
  const limit = rule.count || Infinity;
  let given = 0;
  // Without a `count` limit we can jump straight to the period containing the
  // range. With one, every occurrence since the start counts against it.
  const first = rule.count || start >= low ? 0 : Math.max(0, periods.before(low));
  for (let n = first; ; n++) {
    const earliest = periods.earliest(n);
    if (!(earliest < high) || earliest > until) return Infinity;
    if (!spend(budget, periods.steps)) return earliest;
    for (const { base, times } of periods.spans(n)) {
      const from = lowerBound(times, start - base);
      if (from === times.length) continue;
      const next = base + times[from];
      if (next > until || next >= high) break;
      // The start is the first occurrence and uses up one of `count`, also
      // when the rule itself does not give it.
      if (includeStartDate && given === 0 && next !== start) given++;
      const end = Math.min(until === Infinity ? times.length : lowerBound(times, until - base + 1), from + Math.max(0, limit - given));
      given += end - from;
      const span = { base, times, from: Math.max(from, lowerBound(times, low - base)), to: Math.min(end, lowerBound(times, high - base)) };
      if (span.from < span.to && onSpan(span) === false) return Infinity;
      if (given >= limit) return Infinity;
    }
  }
}

/**
 * The dates `rule` gives a series that starts at `eventStart`, from
 * `rangeStart` up to, not including, `rangeEnd`: the first `maxOccurrences`
 * of them, and only the first ones when `budget` runs out. The start always
 * is one, unless `includeStartDate` is false.
 */
export function generateDates(
  eventStart: Date,
  rule: CalendarRecurrenceRule,
  rangeStart: Date,
  rangeEnd: Date,
  includeStartDate = true,
  maxOccurrences = mostOccurrences(rangeStart, rangeEnd),
  budget: StepBudget = { left: EVENT_STEPS },
): Date[] {
  const steps = walkOf(eventStart, rule, budget);
  if (!steps) return [];
  const { position, start, until, periods } = steps;
  const low = position(rangeStart);
  const high = position(rangeEnd);
  const dateAt = periods.elapsed ? (at: number) => new Date(at) : dateForWall;
  const dates: Date[] = [];
  walk(steps, rule, low, high, includeStartDate, budget, ({ base, times, from, to }) => {
    for (let i = from; i < to && dates.length < maxOccurrences; i++) dates.push(dateAt(base + times[i]));
    return dates.length < maxOccurrences;
  });
  if (includeStartDate && start >= low && start < high && start <= until && (dates.length === 0 || position(dates[0]) !== start)) {
    dates.unshift(dateAt(start));
  }
  return dates;
}

/** How many dates `rule` gives a series that starts at `eventStart` before `before`, its start included. */
export function countDates(eventStart: Date, rule: CalendarRecurrenceRule, before: Date): number {
  const budget = { left: EVENT_STEPS };
  const steps = walkOf(eventStart, rule, budget);
  if (!steps) return 0;
  const { position, start, until } = steps;
  const high = position(before);
  if (!(start < high)) return 0;
  let count = 0;
  let startGiven = false;
  walk(steps, rule, start, high, true, budget, ({ base, times, from, to }) => {
    if (count === 0) startGiven = base + times[from] === start;
    count += to - from;
  });
  return count + (!startGiven && start <= until ? 1 : 0);
}

/**
 * Tells which dates between `rangeStart` and `rangeEnd` an excluding rule
 * takes out of a series that starts at `eventStart`; an all-day series loses
 * the whole day. From where the budget ran out before the rule was worked
 * out, the answer is yes: a date is rather missing than shown though it was
 * deleted. Asking costs nothing here; the caller counts that.
 */
export function excludedBy(
  eventStart: Date,
  rule: CalendarRecurrenceRule,
  rangeStart: Date,
  rangeEnd: Date,
  allDay: boolean,
  budget: StepBudget = { left: EVENT_STEPS },
): (date: Date) => boolean {
  const steps = walkOf(eventStart, rule, budget);
  if (!steps) return () => true;
  const { position, start, until, periods } = steps;
  if (periods.holds && !rule.count && !allDay) {
    const holds = periods.holds;
    return (date) => position(date) >= start && position(date) <= until && holds(position(date));
  }
  const dayOf = (at: number) => startOfDay(periods.elapsed ? wallMs(new Date(at)) : at);
  const days = new Set<number>();
  const spans = new Map<number, Span>();
  const missingFrom = walk(steps, rule, position(rangeStart), position(rangeEnd), false, budget, (span) => {
    spend(budget, 1);
    if (allDay) days.add(dayOf(span.base));
    else spans.set(span.base, span);
  });
  if (allDay) {
    const missingFromDay = missingFrom === Infinity ? Infinity : dayOf(missingFrom);
    return (date) => {
      const day = startOfDay(wallMs(date));
      return day >= missingFromDay || days.has(day);
    };
  }
  const inSpan = (span: Span | undefined, at: number) => {
    if (!span) return false;
    const i = lowerBound(span.times, at - span.base);
    return i >= span.from && i < span.to && span.times[i] === at - span.base;
  };
  return (date) => {
    const at = position(date);
    // A pick of BYSETPOS is a span of its own, with nothing but its time.
    return at >= missingFrom || inSpan(spans.get(periods.baseOf(at)), at) || inSpan(spans.get(at), at);
  };
}
