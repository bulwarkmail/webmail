import { fromWallClock, fromZonedDisplayDate, getBrowserTimeZone, getWallClock } from '@/lib/timezone-core';
import { wordStarts } from './word-starts';

export const OLDER_THAN_UNITS = ["days", "weeks", "months", "years"] as const;
export type OlderThanUnit = (typeof OLDER_THAN_UNITS)[number];

/** Relative age filter: messages received before the start of the day this far back. */
export interface OlderThanFilter {
  value: number;
  unit: OlderThanUnit;
}

export const OLDER_THAN_PRESETS = [
  { key: "older_1m", value: 1, unit: "months" },
  { key: "older_3m", value: 3, unit: "months" },
  { key: "older_6m", value: 6, unit: "months" },
] as const;

export const MAX_OLDER_THAN_BY_UNIT: Record<OlderThanUnit, number> = {
  days: 9999,
  weeks: 9999,
  months: 9999,
  years: 999,
};

const OLDER_THAN_SHORTHAND_UNITS: Record<string, OlderThanUnit> = {
  d: "days",
  w: "weeks",
  m: "months",
  y: "years",
};

export interface SearchFilters {
  from: string;
  to: string;
  subject: string;
  body: string;
  hasAttachment: boolean | null;
  dateAfter: string;
  dateBefore: string;
  /** Relative age bound, mutually exclusive with fixed dateAfter/dateBefore. */
  olderThan: OlderThanFilter | null;
  isUnread: boolean | null;
  isStarred: boolean | null;
  /** Message size bounds in KB (RFC 8621 §4.4.1 minSize / maxSize); "" = unset. */
  minSizeKb: string;
  maxSizeKb: string;
  /**
   * Only messages without a tag. The tag ids to leave out come from the
   * caller (see buildJMAPFilter): JMAP can't ask for "no keyword with this
   * prefix".
   */
  untagged: boolean;
  /**
   * A raw JMAP Email filter a plugin ran via `api.search.run` (#1024). ANDed
   * into the search like the fields above and cleared with them.
   */
  pluginFilter?: PluginSearchFilter | null;
  /** The quick filter bar above the list, on top of all of these. */
  quick?: QuickFilter | null;
}

export const QUICK_FILTER_FIELDS = ["sender", "recipients", "subject", "body"] as const;
export type QuickFilterField = (typeof QUICK_FILTER_FIELDS)[number];

/** What the quick filter bar narrows the open folder to. */
export interface QuickFilter {
  unread?: boolean;
  starred?: boolean;
  attachment?: boolean;
  /** Only mail from these addresses: the ones of the address book. */
  contacts?: string[];
  /** Whose address book that is (stores/email/asked-filters.ts). */
  contactsLogin?: string;
  /** Without `ids` every tag there is: each login that is asked gets its own. */
  tags?: { ids?: string[]; match: "any" | "all" | "none" };
  text?: string;
  where?: QuickFilterField[];
  /** It stays when another folder is opened. */
  pinned?: boolean;
}

export function isQuickFilterOn(quick: QuickFilter | null | undefined): quick is QuickFilter {
  return !!quick && !!(quick.unread || quick.starred || quick.attachment || quick.contacts || quick.tags || quick.text?.trim());
}

/** The criteria needed to replay an account search through Advanced Search. */
export interface SearchCriteria {
  query: string;
  filters: Omit<SearchFilters, "pluginFilter" | "quick">;
  mailboxId: string;
}

export interface SavedSearch extends SearchCriteria {
  id: string;
  name: string;
}

export interface PluginSearchFilter {
  pluginId: string;
  /** Chip text: the plugin's label for the search, or its name. */
  label: string;
  filter: Record<string, unknown>;
  /**
   * The messages a plugin found itself (`api.search.showMessages`, #954),
   * in its order. With these the list shows exactly them and `filter` is
   * empty: no JMAP query asks for messages by id.
   */
  emails?: PluginListedEmail[];
}

/** A message of a plugin's list: its id and, outside the user's own account, the account's id. */
export interface PluginListedEmail {
  id: string;
  accountId?: string;
}

/** Whether the search is a plugin's own list of messages rather than a query. */
export function isPluginMessageList(filters: Pick<SearchFilters, 'pluginFilter'>): boolean {
  return Array.isArray(filters.pluginFilter?.emails);
}

export const DEFAULT_SEARCH_FILTERS: SearchFilters = {
  from: "",
  to: "",
  subject: "",
  body: "",
  hasAttachment: null,
  dateAfter: "",
  dateBefore: "",
  olderThan: null,
  isUnread: null,
  isStarred: null,
  minSizeKb: "",
  maxSizeKb: "",
  untagged: false,
  pluginFilter: null,
  quick: null,
};

/** Validates an `olderThan` criterion and returns a plain-data copy, or null. */
export function sanitizeOlderThan(value: unknown): OlderThanFilter | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const { value: amount, unit } = value as { value?: unknown; unit?: unknown };
  if (typeof unit !== "string" || !(OLDER_THAN_UNITS as readonly string[]).includes(unit)) return null;
  const validUnit = unit as OlderThanUnit;
  if (typeof amount !== "number" || !Number.isInteger(amount) || amount < 1 || amount > MAX_OLDER_THAN_BY_UNIT[validUnit]) {
    return null;
  }
  return { value: amount, unit: validUnit };
}

/** Parses Gmail-style shorthand such as `3m`, `10d`, `2w`, `1y` into an OlderThanFilter. */
export function parseOlderThanShorthand(raw: string): OlderThanFilter | null {
  const match = /^(\d+)([dwmy])$/i.exec(raw.trim());
  if (!match) return null;
  const unit = OLDER_THAN_SHORTHAND_UNITS[match[2].toLowerCase()];
  return sanitizeOlderThan({ value: Number(match[1]), unit });
}

/** Settings can come from another client or an imported file. */
export function sanitizeSavedSearches(value: unknown): Record<string, SavedSearch[]> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const { pluginFilter: _pluginFilter, quick: _quick, ...defaults } = DEFAULT_SEARCH_FILTERS;
  return Object.fromEntries(Object.entries(value).flatMap(([accountId, list]) => {
    if (!Array.isArray(list)) return [];
    const searches: SavedSearch[] = [];
    const ids = new Set<string>();
    for (const entry of list) {
      if (!entry || typeof entry !== "object") continue;
      const { id, name, query, mailboxId, filters } = entry;
      if (typeof id !== "string" || !id || ids.has(id) || typeof name !== "string" || !name.trim()
        || typeof query !== "string" || typeof mailboxId !== "string"
        || !filters || typeof filters !== "object" || Array.isArray(filters) || filters.pluginFilter) continue;
      const criteria = Object.fromEntries(Object.entries(defaults).map(([key, fallback]) => {
        const field = filters[key];
        if (key === "olderThan") return [key, sanitizeOlderThan(field)];
        const valid = fallback === null ? typeof field === "boolean" : typeof field === typeof fallback;
        return [key, valid ? field : fallback];
      })) as SearchCriteria["filters"];
      if (criteria.olderThan) {
        criteria.dateAfter = "";
        criteria.dateBefore = "";
      }
      if (!query.trim() && isFilterEmpty(criteria)) continue;
      ids.add(id);
      searches.push({ id, name: name.trim(), query, mailboxId, filters: criteria });
    }
    return [[accountId, searches]];
  }));
}

// Upper bound on a serialized plugin filter. A filter tree bigger than this
// is either a bug or an abuse vector for the JMAP request budget.
export const MAX_PLUGIN_FILTER_JSON_BYTES = 16 * 1024;

// JMAP Metadata filter conditions (metadataExists, privateMetadataTextContains,
// ...). Stalwart 1.0 parses them but its Email/query handler is still
// `todo!()` for them, so one such condition panics the request on the server.
const METADATA_FILTER_KEY_RE = /^(private)?[Mm]etadata/;

/** The first Metadata filter key anywhere in the tree (operators nest conditions). */
function findMetadataFilterKey(filter: unknown): string | null {
  const stack: unknown[] = [filter];
  while (stack.length > 0) {
    const node = stack.pop();
    if (Array.isArray(node)) {
      stack.push(...node);
    } else if (typeof node === "object" && node !== null) {
      for (const [key, value] of Object.entries(node)) {
        if (METADATA_FILTER_KEY_RE.test(key)) return key;
        stack.push(value);
      }
    }
  }
  return null;
}

/**
 * Check a plugin-supplied JMAP Email FilterCondition/FilterOperator and return
 * a plain-data copy. `what` names the value in the error message, e.g.
 * `search.run: query`.
 */
export function normalizePluginFilter(what: string, query: unknown): Record<string, unknown> {
  if (typeof query !== "object" || query === null || Array.isArray(query)) {
    throw new Error(`${what} must be a JMAP filter object`);
  }
  let json: string;
  try {
    json = JSON.stringify(query);
  } catch {
    throw new Error(`${what} is not serializable`);
  }
  if (json.length > MAX_PLUGIN_FILTER_JSON_BYTES) {
    throw new Error(`${what} exceeds ${MAX_PLUGIN_FILTER_JSON_BYTES} bytes`);
  }
  // Deep-clone via JSON so the stored filter is plain data (no prototypes,
  // functions or getters can cross into request bodies).
  const filter = JSON.parse(json) as Record<string, unknown>;
  const metadataKey = findMetadataFilterKey(filter);
  if (metadataKey) {
    throw new Error(`${what} may not filter on JMAP Metadata ("${metadataKey}")`);
  }
  return filter;
}

function searchInstant(value: string, time: string, timeZone: string): Date | null {
  const isDay = /^\d{4}-\d{2}-\d{2}$/.test(value);
  const date = new Date(isDay ? `${value}T${time}` : value);
  if (isNaN(date.getTime())) return null;
  return isDay && timeZone !== getBrowserTimeZone() ? fromZonedDisplayDate(date, timeZone) : date;
}

/**
 * When a search day (`yyyy-mm-dd`) starts in `timeZone`, or null for no date.
 * `new Date("yyyy-mm-dd")` alone is midnight UTC. The app passes the zone it
 * shows dates in: the settings import this module, so it can't ask them.
 */
export function startOfSearchDay(value: string, timeZone = getBrowserTimeZone()): Date | null {
  return searchInstant(value, "00:00:00", timeZone);
}

/** The last millisecond of a search day in `timeZone`, or null for no date. */
export function endOfSearchDay(value: string, timeZone = getBrowserTimeZone()): Date | null {
  return searchInstant(value, "23:59:59.999", timeZone);
}

/**
 * The start of the calendar day `olderThan` ago in `timeZone` as seen at `now`.
 * A message counts as older when `receivedAt` is strictly before this instant.
 * Months and years follow the calendar, clamping past the end of a shorter month
 * (31 March minus 1 month is the last day of February).
 */
export function olderThanCutoff(
  olderThan: OlderThanFilter | null | undefined,
  timeZone = getBrowserTimeZone(),
  now = new Date(),
): Date | null {
  const valid = sanitizeOlderThan(olderThan);
  if (!valid || Number.isNaN(now.getTime())) return null;
  const today = getWallClock(now, timeZone);
  let targetYear = today.year;
  let targetMonth = today.month;
  let targetDay = today.day;

  if (valid.unit === "days" || valid.unit === "weeks") {
    const days = valid.unit === "weeks" ? valid.value * 7 : valid.value;
    const shifted = new Date(Date.UTC(today.year, today.month - 1, today.day - days));
    targetYear = shifted.getUTCFullYear();
    targetMonth = shifted.getUTCMonth() + 1;
    targetDay = shifted.getUTCDate();
  } else if (valid.unit === "months") {
    const totalMonths = today.year * 12 + (today.month - 1) - valid.value;
    targetYear = Math.floor(totalMonths / 12);
    targetMonth = ((totalMonths % 12) + 12) % 12 + 1;
    const lastDay = new Date(Date.UTC(targetYear, targetMonth, 0)).getUTCDate();
    targetDay = Math.min(today.day, lastDay);
  } else {
    targetYear = today.year - valid.value;
    const lastDay = new Date(Date.UTC(targetYear, today.month, 0)).getUTCDate();
    targetDay = Math.min(today.day, lastDay);
  }

  if (targetYear < 1) return null;
  return fromWallClock(
    { year: targetYear, month: targetMonth, day: targetDay, hour: 0, minute: 0, second: 0 },
    timeZone,
  );
}

/** The KB size field as a positive byte count, or null when unset/invalid. */
export function sizeFilterBytes(value: string | undefined): number | null {
  const kb = Number(value);
  if (!value || !Number.isFinite(kb) || kb <= 0) return null;
  return Math.round(kb * 1024);
}

/** Filter properties whose value the server reads as free text. */
export type SearchTextProperty = "text" | "from" | "to" | "cc" | "subject" | "body";

// A "quoted phrase" (the closing quote may still be missing while the user
// types) or a run of non-space characters.
const SEARCH_PART_RE = /"([^"]*)"?|(\S+)/g;

/**
 * Splits typed search text into the values to send as separate text
 * conditions, ANDed together.
 *
 * Stalwart 1.0 reads a whole filter value that starts and ends with `"` (or
 * `'`) as one exact phrase, and a value ending in `*` as one prefix over
 * everything before it (not split into words, at most 16 bytes). Sent as one
 * value, `"annual report" 2024 "draft"` is a single phrase and
 * `project budg*` a prefix containing a space: both find nothing. So:
 * - every `"phrase"` is a part of its own, kept quoted; empty quotes are
 *   dropped;
 * - every word ending in `*` is a part of its own; a lone `*` is dropped;
 * - all other words stay together in one part, joined by single spaces, so
 *   they still have to match within one field and the server detects the
 *   language on the whole string. Without quotes or stars, that part is the
 *   query as typed.
 * Outer `'` quotes are stripped from that last part, since they would make
 * it a phrase too.
 */
export function splitSearchText(raw: string): string[] {
  const parts: string[] = [];
  const words: string[] = [];
  let wordsAt = -1;
  for (const [, phrase, word] of raw.matchAll(SEARCH_PART_RE)) {
    if (phrase !== undefined) {
      const trimmed = phrase.trim();
      if (trimmed) parts.push(`"${trimmed}"`);
    } else if (word.endsWith("*")) {
      if (!/^\*+$/.test(word)) parts.push(word);
    } else {
      if (wordsAt < 0) wordsAt = parts.length;
      words.push(word);
    }
  }
  let bare = words.join(" ");
  while (bare.length > 1 && bare.startsWith("'") && bare.endsWith("'")) {
    bare = bare.slice(1, -1).trim();
  }
  // Keep the parts in the order they were typed.
  if (bare) parts.splice(wordsAt, 0, bare);
  return parts;
}

/**
 * One condition per part of `raw` (see splitSearchText). The plain words are
 * found by their beginning as well (see wordStarts); phrases and `word*` go
 * out as they are. When no part is left (`""`, a lone `*`), the input is
 * sent as one condition as before: dropping it would widen the search to
 * every message.
 */
export function textConditions(raw: string, property: SearchTextProperty = "text"): Record<string, unknown>[] {
  const parts = splitSearchText(raw);
  if (parts.length === 0) return [{ [property]: raw.trim() }];
  return parts.map((part) => (part.startsWith('"') || part.endsWith("*") ? { [property]: part } : wordStarts(part, property)));
}

/** `textConditions` as one filter: the single condition, or an AND of them. */
export function textFilter(raw: string, property: SearchTextProperty = "text"): Record<string, unknown> {
  const conditions = textConditions(raw, property);
  return conditions.length === 1 ? conditions[0] : { operator: "AND", conditions };
}

// The tag keyword prefixes, current and legacy (KEYWORD_PREFIX and
// KEYWORD_PREFIX_LEGACY in lib/thread-utils.ts).
const TAG_KEYWORD_PREFIXES = ["$label:", "$color:"] as const;

/**
 * One `notKeyword` per tag id and prefix: JMAP has no condition for "no
 * keyword starting with", so leaving out tagged mail means naming every tag.
 * No ids, no conditions.
 */
export function untaggedConditions(tagIds: readonly string[]): Record<string, string>[] {
  return tagIds.flatMap((id) => TAG_KEYWORD_PREFIXES.map((prefix) => ({ notKeyword: `${prefix}${id}` })));
}

/** The quick filter as conditions, all of which a message has to meet. `tagIds`: every tag of the login asked. */
function quickConditions(quick: QuickFilter, tagIds: readonly string[]): Record<string, unknown>[] {
  const conditions: Record<string, unknown>[] = [];
  if (quick.unread) conditions.push({ notKeyword: "$seen" });
  if (quick.starred) conditions.push({ hasKeyword: "$flagged" });
  if (quick.attachment) conditions.push({ hasAttachment: true });
  if (quick.contacts) {
    // Nobody in the address book: no mail is from a contact.
    conditions.push(anyOf(quick.contacts.length > 0 ? quick.contacts.map((from) => ({ from })) : [{ hasKeyword: "$bulwark-none" }]));
  }
  if (quick.tags) {
    const ids = quick.tags.ids ?? tagIds;
    const tagged = ids.map((id) => anyOf(TAG_KEYWORD_PREFIXES.map((prefix) => ({ hasKeyword: `${prefix}${id}` }))));
    if (quick.tags.match === "none") conditions.push(...untaggedConditions(ids));
    // A login without tags has no mail with one.
    else if (tagged.length === 0) conditions.push({ hasKeyword: "$bulwark-none" });
    else if (quick.tags.match === "all") conditions.push(...tagged);
    else conditions.push(anyOf(tagged));
  }
  const text = quick.text?.trim();
  if (text) {
    const properties = (quick.where?.length ? quick.where : QUICK_FILTER_FIELDS)
      .flatMap((field): ("from" | "to" | "cc" | "subject" | "body")[] => (field === "sender" ? ["from"] : field === "recipients" ? ["to", "cc"] : [field]));
    conditions.push(anyOf(properties.map((property) => textFilter(text, property))));
  }
  return conditions;
}

function anyOf(conditions: Record<string, unknown>[]): Record<string, unknown> {
  return conditions.length === 1 ? conditions[0] : { operator: "OR", conditions };
}

/**
 * `tagIds` are the tags of the login that is asked (knownTagIds in
 * lib/known-tag-ids.ts): the "No tags" filter (`untagged`) leaves them out and
 * adds no condition without them, "has a tag" in the quick filter looks for them.
 */
export function buildJMAPFilter(
  textQuery: string,
  filters: SearchFilters,
  mailboxId?: string,
  tagIds: readonly string[] = [],
  timeZone?: string,
  now?: Date,
): Record<string, unknown> {
  const conditions: Record<string, unknown>[] = [];

  // Quoted phrases and `word*` prefixes become conditions of their own (see
  // splitSearchText); the other words share one (see wordStarts).
  // The field filters follow the same rules on the server.
  if (textQuery.trim()) {
    conditions.push(...textConditions(textQuery));
  }

  if (filters.from) {
    conditions.push(...textConditions(filters.from, "from"));
  }

  if (filters.to) {
    conditions.push(...textConditions(filters.to, "to"));
  }

  if (filters.subject) {
    conditions.push(...textConditions(filters.subject, "subject"));
  }

  if (filters.body) {
    conditions.push(...textConditions(filters.body, "body"));
  }

  if (filters.hasAttachment === true) {
    conditions.push({ hasAttachment: true });
  } else if (filters.hasAttachment === false) {
    conditions.push({ hasAttachment: false });
  }

  const olderCutoff = olderThanCutoff(filters.olderThan, timeZone, now);
  if (olderCutoff) {
    conditions.push({ before: olderCutoff.toISOString() });
  } else {
    if (filters.dateAfter) {
      const start = startOfSearchDay(filters.dateAfter, timeZone);
      if (start) conditions.push({ after: start.toISOString() });
    }

    if (filters.dateBefore) {
      const end = endOfSearchDay(filters.dateBefore, timeZone);
      if (end) conditions.push({ before: end.toISOString() });
    }
  }

  if (filters.isUnread === true) {
    conditions.push({ notKeyword: "$seen" });
  } else if (filters.isUnread === false) {
    conditions.push({ hasKeyword: "$seen" });
  }

  if (filters.isStarred === true) {
    conditions.push({ hasKeyword: "$flagged" });
  } else if (filters.isStarred === false) {
    conditions.push({ notKeyword: "$flagged" });
  }

  // minSize is inclusive, maxSize exclusive (RFC 8621 §4.4.1).
  const minSize = sizeFilterBytes(filters.minSizeKb);
  if (minSize !== null) {
    conditions.push({ minSize });
  }
  const maxSize = sizeFilterBytes(filters.maxSizeKb);
  if (maxSize !== null) {
    conditions.push({ maxSize });
  }

  if (filters.untagged) {
    conditions.push(...untaggedConditions(tagIds));
  }

  if (filters.pluginFilter && !filters.pluginFilter.emails) {
    conditions.push(filters.pluginFilter.filter);
  }

  if (isQuickFilterOn(filters.quick)) conditions.push(...quickConditions(filters.quick, tagIds));

  if (mailboxId) {
    conditions.push({ inMailbox: mailboxId });
  }

  if (conditions.length === 0) {
    return {};
  }

  if (conditions.length === 1) {
    return conditions[0];
  }

  return {
    operator: "AND",
    conditions,
  };
}

type JmapFilter = Record<string, unknown>;

/** `AND` two JMAP filters, flattening into an existing top-level `AND`. */
export function andFilters(base: JmapFilter, extra: JmapFilter | null): JmapFilter {
  if (!extra || Object.keys(extra).length === 0) return base;
  if (Object.keys(base).length === 0) return extra;
  if (base.operator === 'AND' && Array.isArray(base.conditions)) {
    return { operator: 'AND', conditions: [...(base.conditions as JmapFilter[]), extra] };
  }
  return { operator: 'AND', conditions: [base, extra] };
}

export function isFilterEmpty(filters: SearchFilters): boolean {
  return (
    !filters.from &&
    !filters.to &&
    !filters.subject &&
    !filters.body &&
    filters.hasAttachment === null &&
    !filters.dateAfter &&
    !filters.dateBefore &&
    !sanitizeOlderThan(filters.olderThan) &&
    filters.isUnread === null &&
    filters.isStarred === null &&
    sizeFilterBytes(filters.minSizeKb) === null &&
    sizeFilterBytes(filters.maxSizeKb) === null &&
    !filters.untagged &&
    !filters.pluginFilter &&
    !isQuickFilterOn(filters.quick)
  );
}

export function activeFilterCount(filters: SearchFilters): number {
  let count = 0;
  if (filters.from) count++;
  if (filters.to) count++;
  if (filters.subject) count++;
  if (filters.body) count++;
  if (filters.hasAttachment !== null) count++;
  if (filters.dateAfter) count++;
  if (filters.dateBefore) count++;
  if (sanitizeOlderThan(filters.olderThan)) count++;
  if (filters.isUnread !== null) count++;
  if (filters.isStarred !== null) count++;
  if (sizeFilterBytes(filters.minSizeKb) !== null) count++;
  if (sizeFilterBytes(filters.maxSizeKb) !== null) count++;
  if (filters.untagged) count++;
  if (filters.pluginFilter) count++;
  return count;
}
