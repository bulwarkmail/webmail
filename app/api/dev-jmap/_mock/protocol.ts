/**
 * What every part of the mock JMAP server shares: the one account, the
 * state strings, the shape of a method call, and the text matching its
 * /query methods use.
 */

export const ACCOUNT_ID = 'dev-account-001';

// Stalwart's defaults. Too many method calls fails the request whole
// (RFC 8620 §3.6.1), an over-sized /get or /set fails that call
// (`requestTooLarge`, §5.1 and §5.3). The mock enforces what it advertises so a
// client that sends an unsplit batch fails here the way it fails in production.
export const MAX_CALLS_IN_REQUEST = 16;
export const MAX_OBJECTS_IN_GET = 500;
export const MAX_OBJECTS_IN_SET = 500;

let stateCounter = 1;
export function nextState(): string {
  return `mock-state-${++stateCounter}`;
}

export type MethodArgs = Record<string, unknown>;
export type MethodResult = [string, Record<string, unknown>, string];
export type MethodHandler = (
  args: MethodArgs,
  callId: string,
) => MethodResult | Promise<MethodResult>;

/**
 * A loose stand-in for Stalwart's text conditions, enough for the shapes the
 * app sends (see splitSearchText): a value wrapped in quotes is a phrase,
 * anything else needs every word, with a trailing `*` dropped. Substrings
 * stand in for the server's word and stem matching.
 */
export function matchesText(value: string, fields: Array<string | null | undefined>): boolean {
  const haystack = fields.filter(Boolean).join('\n').toLowerCase();
  const needle = value.trim().toLowerCase();
  const phrase = /^(["'])([\s\S]*)\1$/.exec(needle)?.[2].trim();
  if (phrase !== undefined) return phrase !== '' && haystack.includes(phrase);
  const words = needle.replace(/\*$/, '').split(/\s+/).filter(Boolean);
  return words.length > 0 && words.every((word) => haystack.includes(word));
}

/** Resolves AND / OR / NOT operators down to `matches`, the test for one condition. */
export function matchesFilter(filter: Record<string, unknown>, matches: (condition: Record<string, unknown>) => boolean): boolean {
  if (typeof filter.operator === 'string') {
    const conditions = (Array.isArray(filter.conditions) ? filter.conditions : []) as Record<string, unknown>[];
    if (filter.operator === 'AND') return conditions.every((c) => matchesFilter(c, matches));
    if (filter.operator === 'OR') return conditions.some((c) => matchesFilter(c, matches));
    return !conditions.some((c) => matchesFilter(c, matches));
  }
  return matches(filter);
}