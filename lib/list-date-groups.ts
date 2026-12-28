import type { ThreadGroup } from "./jmap/types";
import type { SortLevel } from "./message-list-order";
import { subjectPrefixStripper } from "./subject-prefix";
import { getWallClock } from "./timezone";

/**
 * The date groups of the message list, as Outlook has them: Today,
 * Yesterday, the weekday for the rest of the last seven days, then Last
 * week, Last month and Older. `weekday-<n>` names the day of the week,
 * 0 for Sunday as in `Date.getDay()`.
 */
export type ListDateGroup = "today" | "yesterday" | `weekday-${number}` | "last_week" | "last_month" | "older";

/** Groups of a list that isn't sorted by date. */
type ListGroup = "unread" | "read" | "starred" | "not_starred" | "tagged" | "untagged" | "size_small" | "size_medium" | "size_large" | "size_huge";

/** A run of the list under one header; `pinned` holds the pinned threads above the others. */
export interface ListSection {
  key: ListDateGroup | ListGroup | "pinned" | `by:${string}`;
  /** The header's text where it is a sender or a subject. */
  label?: string;
  threads: ThreadGroup[];
}

const DAY_MS = 86_400_000;
const withoutPrefixes = subjectPrefixStripper("re|fwd?|aw|wg|sv|vs|tr");

/** The calendar day `date` falls on in `timeZone`, as a day count since 1970-01-01. */
function dayNumber(date: Date, timeZone: string): number {
  const w = getWallClock(date, timeZone);
  return Date.UTC(w.year, w.month - 1, w.day) / DAY_MS;
}

/**
 * Which date group `date` goes under, comparing calendar days in `timeZone`.
 * A date in the future is Today. Last month reaches back to the same day of
 * the month before (its last day when that month is shorter).
 */
export function listDateGroup(date: Date | string, now: Date, timeZone: string): ListDateGroup {
  const d = typeof date === "string" ? new Date(date) : date;
  if (Number.isNaN(d.getTime())) return "older";
  const today = dayNumber(now, timeZone);
  const day = dayNumber(d, timeZone);
  const daysAgo = today - day;
  if (daysAgo <= 0) return "today";
  if (daysAgo === 1) return "yesterday";
  if (daysAgo <= 6) return `weekday-${new Date(day * DAY_MS).getUTCDay()}`;
  if (daysAgo <= 13) return "last_week";
  const w = getWallClock(now, timeZone);
  // Day 0 of a month is the last day of the month before it.
  const monthBackLength = new Date(Date.UTC(w.year, w.month - 1, 0)).getUTCDate();
  const monthBack = Date.UTC(w.year, w.month - 2, Math.min(w.day, monthBackLength)) / DAY_MS;
  return day >= monthBack ? "last_month" : "older";
}

/**
 * The date a thread is placed by: its newest message newest first, its
 * oldest one oldest first, as the list order positions it.
 */
export function threadGroupDate(thread: ThreadGroup, oldestFirst: boolean): string {
  if (!oldestFirst) return thread.latestEmail.receivedAt;
  let earliest = thread.latestEmail.receivedAt;
  for (const email of thread.emails) {
    if (Date.parse(email.receivedAt) < Date.parse(earliest)) earliest = email.receivedAt;
  }
  return earliest;
}

const KB = 1024;

/** Which group `thread` goes under in a list sorted by `level` first. */
function groupOf(thread: ThreadGroup, level: SortLevel, now: Date, timeZone: string): Pick<ListSection, "key" | "label"> {
  const { latestEmail } = thread;
  switch (level.criterion) {
    case "receivedAt": return { key: listDateGroup(threadGroupDate(thread, level.direction === "asc"), now, timeZone) };
    case "sentAt": return { key: listDateGroup(latestEmail.sentAt ?? latestEmail.receivedAt, now, timeZone) };
    case "unread": return { key: thread.hasUnread ? "unread" : "read" };
    case "starred": return { key: thread.hasStarred ? "starred" : "not_starred" };
    case "tag": return { key: thread.emails.some((email) => email.keywords?.[`$label:${level.tagId}`]) ? "tagged" : "untagged" };
    case "size": {
      const size = latestEmail.size ?? 0;
      return { key: size < 100 * KB ? "size_small" : size < KB * KB ? "size_medium" : size < 10 * KB * KB ? "size_large" : "size_huge" };
    }
    case "from": {
      // The server places a conversation by the sender that comes first in this order.
      const names = thread.emails.map((email) => email.from?.[0]?.name || email.from?.[0]?.email || "").sort((a, b) => a.localeCompare(b));
      const label = (level.direction === "asc" ? names[0] : names[names.length - 1]) ?? "";
      return { key: `by:${label.toLowerCase()}`, label };
    }
    case "subject": {
      const label = withoutPrefixes(latestEmail.subject ?? "").trim();
      return { key: `by:${label.toLowerCase()}`, label };
    }
  }
}

/**
 * Splits threads, in list order, into the runs that each get a header: pinned threads
 * first when there are any, then a new run wherever the group changes that the list's
 * first sort level puts them in. Without a level the newest come first.
 */
export function sectionThreads(
  threads: ThreadGroup[],
  { now, timeZone, order }: { now: Date; timeZone: string; order: readonly SortLevel[] },
): ListSection[] {
  const level: SortLevel = order[0] ?? { criterion: "receivedAt", direction: "desc" };
  const sections: ListSection[] = [];
  for (const thread of threads) {
    const group = thread.hasPinned ? { key: "pinned" as const } : groupOf(thread, level, now, timeZone);
    const last = sections[sections.length - 1];
    if (last?.key === group.key) last.threads.push(thread);
    else sections.push({ ...group, threads: [thread] });
  }
  return sections;
}

/** A Sunday, to name weekdays from. */
const SUNDAY = Date.UTC(2023, 0, 1);

/** The header text of a group; `weekday-<n>` is the weekday's full name in `locale`, capitalised. */
export function listGroupLabel(
  key: ListSection["key"],
  t: (key: string) => string,
  locale: string | undefined,
): string {
  const weekday = /^weekday-(\d)$/.exec(key);
  if (weekday) {
    const name = new Intl.DateTimeFormat(locale, { weekday: "long", timeZone: "UTC" })
      .format(new Date(SUNDAY + Number(weekday[1]) * DAY_MS));
    return name.charAt(0).toLocaleUpperCase(locale) + name.slice(1);
  }
  // Mail without a sender or a subject.
  if (key.startsWith("by:")) return t("date_groups.none");
  return key === "pinned" ? t("pinned") : t(`date_groups.${key}`);
}
