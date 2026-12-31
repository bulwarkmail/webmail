/**
 * Plain words of a search, found by their beginning as well: `invo` also finds
 * "invoice". They go out as typed OR with every word as a beginning. Both,
 * because Stalwart reduces only a typed word to its stem (`invoices` finds
 * "invoice", `invoices*` doesn't), and because it tells the language from all
 * the words together.
 */

type Filter = Record<string, unknown>;

const MIN_START_CHARS = 3;
/** On PostgreSQL every further word costs seconds. A longer search is mostly a copied subject. */
const MAX_WORDS = 4;

const WORD_CHAR = '[\\p{L}\\p{N}\\p{M}]';
const NOT_WORD_CHAR = '[^\\p{L}\\p{N}\\p{M}]';
const LAST_PIECE = new RegExp(`^(.*?)(${WORD_CHAR}+)${NOT_WORD_CHAR}*$`, 'su');
const EDGES = new RegExp(`^${NOT_WORD_CHAR}+|${NOT_WORD_CHAR}+$`, 'gu');
const COMPLETE_ADDRESS = /^[^\s@]+@[^\s@]+\.\p{L}{2,}$/u;
const NO_SPACES = /[\p{sc=Han}\p{sc=Hiragana}\p{sc=Katakana}\p{sc=Hangul}]/u;

/** Chinese, Japanese and Korean: one character can be a word, and the next word follows without a space. */
export function isWrittenWithoutSpaces(word: string): boolean {
  return NO_SPACES.test(word);
}

/**
 * The condition for `word` as a beginning, or null when it only counts as
 * typed. The server compares a beginning with single words, so in
 * `anna@firma-ber` only `ber` is one, next to the rest as typed.
 */
function startOf(word: string, property: string): Filter | null {
  if (word.includes('*') || COMPLETE_ADDRESS.test(word)) return null;
  const [, before, last] = LAST_PIECE.exec(word) ?? [];
  if (!last || ([...last].length < MIN_START_CHARS && !isWrittenWithoutSpaces(last))) return null;
  const start = { [property]: `${last}*` };
  const rest = before.replace(EDGES, '');
  return rest ? { operator: 'AND', conditions: [{ [property]: rest }, start] } : start;
}

/** The condition for `typed`: words with single spaces between them, no quotes. */
export function wordStarts(typed: string, property: string): Filter {
  const asTyped = { [property]: typed };
  const words = typed.split(' ');
  if (words.length > MAX_WORDS) return asTyped;
  const whole: string[] = [];
  const either: Filter[] = [];
  for (const word of words) {
    const start = startOf(word, property);
    if (start) either.push({ operator: 'OR', conditions: [{ [property]: word }, start] });
    else whole.push(word);
  }
  if (either.length === 0) return asTyped;
  if (words.length === 1) return either[0];
  const conditions = whole.length > 0 ? [{ [property]: whole.join(' ') }, ...either] : either;
  return { operator: 'OR', conditions: [asTyped, conditions.length === 1 ? conditions[0] : { operator: 'AND', conditions }] };
}

/** `filter` with every wordStarts condition in it back to the words as typed. */
export function asTyped<T extends Filter>(filter: T): T {
  if (!Array.isArray(filter.conditions)) return filter;
  const conditions = filter.conditions as Filter[];
  if (filter.operator === 'OR' && conditions.length === 2) {
    const entries = Object.entries(conditions[0]);
    const [property, typed] = entries[0] ?? [];
    if (entries.length === 1 && typeof typed === 'string'
      && JSON.stringify(wordStarts(typed, property)) === JSON.stringify(filter)) return conditions[0] as T;
  }
  return { ...filter, conditions: conditions.map(asTyped) };
}

/**
 * Other servers may take the `*` for a character, or find parts of words
 * anyway: they get the words as typed. The user's own account says which
 * server it is; Stalwart leaves the capability out of an account another user
 * shares.
 */
export function filterForServer<T extends Filter>(
  api: { hasAccountCapability(capability: string): boolean },
  filter: T,
): T {
  return api.hasAccountCapability('urn:stalwart:jmap') ? filter : asTyped(filter);
}
