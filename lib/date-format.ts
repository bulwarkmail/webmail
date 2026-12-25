import { getEffectiveLocale } from '@/i18n/detect-locale';
import { useSettingsStore } from "@/stores/settings-store";
import type { DateFormat, DateLocale } from "@/stores/settings-state";
import { getEffectiveTimeZone, getWallClock } from "./timezone";

/**
 * Resolve the Intl locale used to render NUMERIC date parts, honouring the
 * user's regional `dateLocale` override while leaving weekday/month names on
 * the UI language. `auto` returns `fallback` unchanged (prior behaviour); the
 * explicit regions force a fixed numeric ordering (#456):
 *   - `iso`   → `en-CA`  (YYYY-MM-DD)
 *   - `en-GB` → `en-GB`  (DD/MM/YYYY)
 *   - `en-US` → `en-US`  (MM/DD/YYYY)
 */
export function resolveDateLocale<T extends string | undefined>(
  dateLocale: DateLocale | undefined,
  fallback: T,
): string | T {
  switch (dateLocale) {
    case "iso":
      return "en-CA";
    case "en-GB":
      return "en-GB";
    case "en-US":
      return "en-US";
    case "auto":
    default:
      return fallback;
  }
}

const dateFormatters = new Map<string, Intl.DateTimeFormat>();

/**
 * An Intl.DateTimeFormat for `locale` and `options`, built once. Each
 * toLocale*String call constructs one afresh, and the list formats every
 * row's date on every render. Only for option sets that name a date or time
 * field: then toLocaleString, toLocaleDateString and toLocaleTimeString all
 * format exactly as the formatter does.
 */
function cachedDateFormat(locale: string | undefined, options: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let formatter = dateFormatters.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, options);
    dateFormatters.set(key, formatter);
  }
  return formatter;
}

/**
 * Formats a received-at date for the email list. The output style is
 * controlled by the `dateFormat` user setting:
 *
 *   - `smart` (default) — locale-aware, age-bucketed:
 *       today        → time only           ("15:31" or "3:31 PM")
 *       last 7 days  → short weekday+time  ("Fr 15:31", "Fri 3:31 PM")
 *       this year    → day and month       ("28. Apr.", "Apr 28"), as Gmail
 *                      and Outlook do; a numeric date when a date order is
 *                      picked in the region settings
 *       older        → full locale date    ("28.04.2025", "04/28/2025")
 *       With `listStyle: 'mountain-view'` the buckets are Gmail's instead:
 *       today → time, this year → "Oct 10", older → "10/10/25".
 *   - `relative` — legacy en-US relative format ("1h ago", "2d ago").
 *   - `full` — always the full locale date+time.
 *
 * The numeric date ordering is additionally governed by the `dateLocale`
 * region setting (`auto` = follow the UI language, unchanged; or a fixed
 * ISO / DD-MM / MM-DD ordering). Weekday and month names always follow the
 * UI language.
 *
 * The locale (from the language picker), the region override and the 12h/24h
 * preference are all read via `getState()` so this stays SSR-safe.
 *
 * All output is rendered in the user's effective time zone (the `timeZone`
 * setting when set, else the browser's), including the today / this-week
 * bucketing - a browser pinned to UTC for anti-fingerprinting must not
 * roll a 00:30 local mail into "yesterday" (#755).
 */
export function formatDate(
  date: Date | string,
  // Settings preview: render as if these were picked, without saving them.
  overrides?: { dateFormat?: DateFormat; dateLocale?: DateLocale; listStyle?: 'mountain-view' },
): string {
  const d = typeof date === "string" ? new Date(date) : date;
  // An unparsable receivedAt (e.g. a 5-digit year) makes Intl throw
  // "RangeError: Invalid time value" and takes the whole list down with it.
  // Leave the row's date slot blank; the viewer header shows the raw value. (#1099)
  if (!d || Number.isNaN(d.getTime())) return "";
  const now = new Date();

  const locale = getEffectiveLocale();
  // Three fields, not a copy of the whole settings store per call: every
  // message row asks on every render.
  const settings = useSettingsStore.getState();
  const dateFormat = overrides && "dateFormat" in overrides ? overrides.dateFormat : settings.dateFormat;
  const dateLocale = overrides && "dateLocale" in overrides ? overrides.dateLocale : settings.dateLocale;
  const timeFormat = settings.timeFormat;
  const timeZone = getEffectiveTimeZone();
  // The same message, settings and minute give the same text.
  const memoKey = `${d.getTime()}|${Math.floor(now.getTime() / 60000)}|${locale}|${dateFormat}|${dateLocale}|${timeFormat}|${timeZone}|${overrides?.listStyle ?? ""}`;
  const memo = formattedDates.get(memoKey);
  if (memo !== undefined) return memo;
  if (formattedDates.size >= FORMATTED_DATES_MAX) formattedDates.clear();
  const text = formatDateUncached(d, now, locale, dateFormat, dateLocale, timeFormat, timeZone, overrides?.listStyle);
  formattedDates.set(memoKey, text);
  return text;
}

const formattedDates = new Map<string, string>();
const FORMATTED_DATES_MAX = 2_000;

function formatDateUncached(
  d: Date,
  now: Date,
  locale: string,
  dateFormat: DateFormat | undefined,
  dateLocale: DateLocale | undefined,
  timeFormat: string | undefined,
  timeZone: string,
  listStyle: 'mountain-view' | undefined,
): string {
  // Names (weekday, month) follow the UI language: `en` alone resolves to
  // en-US in Intl; everything else uses the language subtag as-is and lets
  // the runtime pick a sensible default region.
  const uiLocale = locale === "en" ? "en-US" : locale;
  // Numeric dates additionally honour the regional `dateLocale` override
  // (defaults to `auto` = the UI language, preserving prior behaviour). (#456)
  const numericLocale = resolveDateLocale(dateLocale, uiLocale);
  const hour12 = timeFormat === "12h";

  if (dateFormat === "relative") {
    const diff = now.getTime() - d.getTime();
    const minutes = Math.floor(diff / 60000);
    const hours = Math.floor(diff / 3600000);
    const days = Math.floor(diff / 86400000);
    // Natural, fully localized relative time ("an hour ago" / "לפני שעה",
    // "2 days ago" / "לפני יומיים") with correct singular/dual/plural per locale.
    const rtf = new Intl.RelativeTimeFormat(uiLocale, { numeric: "auto" });
    if (minutes < 1) return rtf.format(0, "second");
    if (minutes < 60) return rtf.format(-minutes, "minute");
    if (hours < 24) return rtf.format(-hours, "hour");
    if (days < 7) return rtf.format(-days, "day");
    return cachedDateFormat(uiLocale, {
      timeZone,
      month: "short",
      day: "numeric",
      year: getWallClock(d, timeZone).year !== getWallClock(now, timeZone).year ? "numeric" : undefined,
    }).format(d);
  }

  if (dateFormat === "full") {
    return cachedDateFormat(numericLocale, {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hour12,
    }).format(d);
  }

  // 'smart' (default)
  const timeStr = cachedDateFormat(uiLocale, {
    timeZone,
    hour: "2-digit",
    minute: "2-digit",
    hour12,
  }).format(d);

  // Calendar-day comparison in the display zone, not the browser zone.
  const dWall = getWallClock(d, timeZone);
  const nowWall = getWallClock(now, timeZone);
  const isSameDay =
    dWall.year === nowWall.year &&
    dWall.month === nowWall.month &&
    dWall.day === nowWall.day;
  if (isSameDay) return timeStr;

  if (listStyle === 'mountain-view') {
    if (dWall.year === nowWall.year) {
      return cachedDateFormat(uiLocale, { timeZone, month: "short", day: "numeric" }).format(d);
    }
    return cachedDateFormat(numericLocale, { timeZone, year: "2-digit", month: "numeric", day: "numeric" }).format(d);
  }

  // Count calendar days in the display zone, not 24-hour periods: a mail
  // from last Wednesday must never read "Wed" on a Wednesday (mail-p2-10).
  // The weekday only names the last six days; older mail gets its date.
  const daysAgo = Math.round(
    (Date.UTC(nowWall.year, nowWall.month - 1, nowWall.day) - Date.UTC(dWall.year, dWall.month - 1, dWall.day)) / 86400000,
  );
  if (daysAgo >= 0 && daysAgo < 7) {
    // German Intl outputs "Fr." with a trailing dot for `weekday: 'short'`;
    // strip it so the result reads cleanly next to the time.
    const weekday = cachedDateFormat(uiLocale, { timeZone, weekday: "short" })
      .format(d)
      .replace(/\.$/, "");
    return `${weekday} ${timeStr}`;
  }

  // Earlier this year: "Oct 24" rather than "10/24/2026" (mail-16). A date
  // order picked in the region settings keeps its numeric dates.
  if (dWall.year === nowWall.year && (dateLocale ?? "auto") === "auto") {
    return cachedDateFormat(uiLocale, { timeZone, month: "short", day: "numeric" }).format(d);
  }

  return cachedDateFormat(numericLocale, {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

/**
 * Format a date/time string respecting the user's 12h/24h time format preference.
 * Rendered in the effective time zone (user override, else browser) - #755.
 */
export function formatDateTime(
  date: Date | string,
  timeFormat: '12h' | '24h',
  options?: {
    weekday?: 'short' | 'long';
    year?: 'numeric';
    month?: 'short' | 'long';
    day?: 'numeric';
    second?: '2-digit';
    timeZoneName?: 'short';
    dateOnly?: boolean;
  }
): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (isNaN(d.getTime())) return typeof date === 'string' ? date : '';

  // Honour the regional `dateLocale` override; `auto` keeps the previous
  // `undefined` (runtime default) locale so existing behaviour is unchanged. (#456)
  const { dateLocale } = useSettingsStore.getState();
  const effectiveLocale = resolveDateLocale(dateLocale, undefined);

  const localeOptions: Intl.DateTimeFormatOptions = { timeZone: getEffectiveTimeZone() };
  if (options?.weekday) localeOptions.weekday = options.weekday;
  if (options?.year) localeOptions.year = options.year;
  if (options?.month) localeOptions.month = options.month;
  if (options?.day) localeOptions.day = options.day;

  if (!options?.dateOnly) {
    localeOptions.hour = '2-digit';
    localeOptions.minute = '2-digit';
    localeOptions.hour12 = timeFormat === '12h';
    if (options?.second) localeOptions.second = options.second;
    if (options?.timeZoneName) localeOptions.timeZoneName = options.timeZoneName;
  }

  // A field is always named here but for a bare dateOnly call, which keeps
  // toLocaleString's own defaults (a formatter would drop the time).
  const namesAField = !!(localeOptions.weekday || localeOptions.year || localeOptions.month || localeOptions.day || localeOptions.hour);
  return namesAField
    ? cachedDateFormat(effectiveLocale, localeOptions).format(d)
    : d.toLocaleString(effectiveLocale, localeOptions);
}

/**
 * A date and time in `timeZone`, which need not be the user's own: in the
 * app's `locale`, with the user's date order and 12h/24h clock.
 */
export function formatDateTimeInZone(date: Date | number, timeZone: string, locale: string): string {
  const { dateLocale, timeFormat } = useSettingsStore.getState();
  return cachedDateFormat(resolveDateLocale(dateLocale, locale), {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: timeFormat === '12h',
  }).format(date);
}

/**
 * How long ago `date` was, in words ("3 minutes ago", "2 days ago"), for the
 * parenthesis Gmail puts after a message's time. Empty once it is a month
 * old, where the date alone says enough.
 *
 * Days are calendar days in the user's effective time zone, so a mail from
 * the day before yesterday is never called "yesterday" just because fewer
 * than 48 hours have passed. (#1259)
 */
export function formatRelativeAgo(date: Date | string, now: Date = new Date()): string {
  const d = typeof date === 'string' ? new Date(date) : date;
  if (!d || Number.isNaN(d.getTime())) return '';
  const diff = Math.max(0, now.getTime() - d.getTime());
  const minutes = Math.floor(diff / 60000);
  const hours = Math.floor(diff / 3600000);
  const timeZone = getEffectiveTimeZone();
  const dayNumber = (x: Date) => {
    const w = getWallClock(x, timeZone);
    return Date.UTC(w.year, w.month - 1, w.day) / 86400000;
  };
  const days = dayNumber(now) - dayNumber(d);
  if (days >= 30) return '';
  const locale = getEffectiveLocale();
  const rtf = new Intl.RelativeTimeFormat(locale === 'en' ? 'en-US' : locale, { numeric: 'auto' });
  if (minutes < 1) return rtf.format(0, 'second');
  if (minutes < 60) return rtf.format(-minutes, 'minute');
  // The day the clocks go back has 25 hours: 24 of them can still be today.
  if (hours < 24 || days < 1) return rtf.format(-hours, 'hour');
  return rtf.format(-days, 'day');
}