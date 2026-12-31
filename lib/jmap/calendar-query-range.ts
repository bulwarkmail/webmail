/**
 * An expanded CalendarEvent/query range and the chunks it is cut into,
 * so that each stays within what the server expands in one query.
 */
import { jmapErrorType } from './core/errors';
import type { CalendarEventFilter } from './types';

/**
 * Whether an expanded CalendarEvent/query failed on the server's cap on
 * occurrences per query: `cannotCalculateOccurrences` on Stalwart. The
 * `invalidArguments` form that names the limit ("The number of expanded
 * recurrences exceeds the server limit", as Stalwart 0.16 said it) counts
 * too.
 */
export function isOccurrenceLimitError(error: unknown): boolean {
  const type = jmapErrorType(error);
  if (type === 'cannotCalculateOccurrences') return true;
  return type === 'invalidArguments' && /exceeds/i.test(error instanceof Error ? error.message : '');
}

/**
 * Whether the server expands no recurrences for the query's filter. Stalwart
 * 1.4 takes only a single FilterCondition for that, 1.0 to 1.3 a flat AND of
 * single-key conditions as well.
 */
export function isExpansionFilterError(error: unknown): boolean {
  return jmapErrorType(error) === 'invalidArguments' && /when expanding recurrences/i.test(error instanceof Error ? error.message : '');
}

/**
 * Whether a CalendarEvent get or query failed on its `timeZone` argument:
 * Stalwart answers a zone its time zone database lacks with
 * `invalidArguments` "Invalid timeZone \"X\".
 */
export function isTimeZoneRefusal(type: string | undefined, description: string | undefined): boolean {
  return type === 'invalidArguments' && /invalid timeZone/i.test(description ?? '');
}

export function isTimeZoneRefusalError(error: unknown): boolean {
  return isTimeZoneRefusal(jmapErrorType(error), error instanceof Error ? error.message : undefined);
}

const DAY_SECONDS = 86_400;

// Chunks of an expanded range stay a day below maxExpandedQueryDuration: the
// server measures the span in UTC after resolving the bounds in the request
// time zone, so a DST change or an ambiguous local time moves it.
export const EXPANDED_CHUNK_SLACK = DAY_SECONDS;

// A chunk that still expands to too many occurrences is halved down to about
// a week, one the server finds too long down to an hour; past that, and past
// this many queries for one range, the range is expanded on the client.
const MIN_OCCURRENCE_CHUNK = 7 * DAY_SECONDS;

const MIN_DURATION_CHUNK = 3600;

export const MAX_EXPANDED_CHUNKS = 64;

// With a limit the chunks are read in the sort order, a few per request:
// what later chunks return past the limit is dropped.
export const LIMITED_CHUNKS_PER_REQUEST = 4;

/** The range of an expanded CalendarEvent/query, and its filter for other bounds. */
export interface QueryRange {
  after?: string;
  before?: string;
  withBounds: (after?: string, before?: string) => Record<string, unknown>;
}

/**
 * The after/before bounds of a CalendarEvent filter, and the filter rebuilt
 * for other bounds. The bounds are keys of the filter itself, or single-key
 * conditions of a top-level AND - how global search sends a range with
 * several text parts. Rebuilt, such an AND stays flat: Stalwart 1.0 to 1.3
 * expand recurrences only for a single FilterCondition or such an AND, and
 * read a condition of two keys as an AND of its own. An AND that holds
 * anything else - an OR, a NOT, a condition of several keys - is no range:
 * 1.0 would refuse to expand it, so it goes out as it is.
 */
export function rangeOf(filter: CalendarEventFilter): QueryRange {
  if (filter.operator === 'AND' && Array.isArray(filter.conditions)) {
    const plain = (condition: CalendarEventFilter) => !condition.operator && Object.keys(condition).length === 1;
    if (!filter.conditions.every(plain)) return { withBounds: () => ({ ...filter }) };
    let after: string | undefined;
    let before: string | undefined;
    const rest = filter.conditions.filter((condition) => {
      const keys = Object.keys(condition);
      if (keys[0] === 'after' && typeof condition.after === 'string') {
        after = condition.after;
        return false;
      }
      if (keys[0] === 'before' && typeof condition.before === 'string') {
        before = condition.before;
        return false;
      }
      return true;
    });
    return {
      after,
      before,
      withBounds: (from, to) => ({
        operator: 'AND',
        conditions: [...(from ? [{ after: from }] : []), ...(to ? [{ before: to }] : []), ...rest],
      }),
    };
  }
  const { after, before, ...rest } = filter;
  return {
    after,
    before,
    withBounds: (from, to) => ({ ...rest, ...(from ? { after: from } : {}), ...(to ? { before: to } : {}) }),
  };
}

/**
 * Part of an expanded CalendarEvent/query range, in seconds of the request
 * time zone's wall clock (the LocalDateTime bounds counted as if UTC).
 */
export interface RangeChunk {
  start: number;
  end: number;
  /** Where the next page of this chunk starts. */
  position: number;
}

const LOCAL_DATE_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})$/;

/** A LocalDateTime such as "2026-09-01T00:00:00" as wall-clock seconds, or null. */
export function wallClockSeconds(value: unknown): number | null {
  const match = typeof value === 'string' ? LOCAL_DATE_TIME.exec(value) : null;
  if (!match) return null;
  const [year, month, day, hour, minute, second] = match.slice(1).map(Number);
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return date.getTime() / 1000;
}

export function localDateTimeOf(seconds: number): string {
  const date = new Date(seconds * 1000);
  const pad = (n: number, length = 2) => String(n).padStart(length, '0');
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`
    + `T${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())}`;
}

/**
 * [start, end] cut into chunks of at most `span` seconds, or null when that
 * takes more than MAX_EXPANDED_CHUNKS. Neighbours share a second: the server
 * counts an occurrence in a range only when it overlaps it strictly, so one
 * that sits exactly on a border would belong to neither chunk.
 */
export function chunkRange(start: number, end: number, span: number): RangeChunk[] | null {
  if (span < 2) return null;
  const chunks: RangeChunk[] = [];
  for (let from = start; chunks.length < MAX_EXPANDED_CHUNKS; from = chunks[chunks.length - 1].end - 1) {
    const to = Math.min(from + span, end);
    chunks.push({ start: from, end: to, position: 0 });
    if (to >= end) return chunks;
  }
  return null;
}

/**
 * What to query instead of a chunk the server refused: its two halves, or
 * null when it is already as small as it gets, or the filter is what the
 * server refused, and the range has to be expanded on the client. Any other
 * refusal is rethrown.
 */
export function splitRefusedChunk(chunk: RangeChunk, error: unknown): RangeChunk[] | null {
  if (isExpansionFilterError(error)) return null;
  const length = chunk.end - chunk.start;
  let minimum: number;
  if (jmapErrorType(error) === 'expandDurationTooLarge') minimum = MIN_DURATION_CHUNK;
  else if (isOccurrenceLimitError(error)) minimum = MIN_OCCURRENCE_CHUNK;
  else throw error;
  if (length <= minimum) return null;
  const middle = Math.floor((chunk.start + chunk.end) / 2);
  return [
    { start: chunk.start, end: middle, position: 0 },
    { start: middle - 1, end: chunk.end, position: 0 },
  ];
}
