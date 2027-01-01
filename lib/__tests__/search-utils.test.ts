import { describe, it, expect, vi } from 'vitest';
import {
  buildJMAPFilter,
  isFilterEmpty,
  activeFilterCount,
  olderThanCutoff,
  parseOlderThanShorthand,
  sanitizeOlderThan,
  sanitizeSavedSearches,
  splitSearchText,
  textConditions,
  textFilter,
  normalizePluginFilter,
  DEFAULT_SEARCH_FILTERS,
} from '../jmap/search-utils';
import type { SearchFilters } from '../jmap/search-utils';
import { asTyped, filterForServer, wordStarts } from '../jmap/word-starts';

type Filter = Record<string, unknown>;

describe('normalizePluginFilter', () => {
  // Plugin search.run and tab queries share this check: Stalwart 1.0 panics
  // on JMAP Metadata filter conditions.
  it('rejects JMAP Metadata conditions in a plugin search', () => {
    expect(() => normalizePluginFilter('search.run: query', {
      operator: 'AND',
      conditions: [{ from: 'a@example.com' }, { privateMetadataTextContains: 'x' }],
    })).toThrow('search.run: query may not filter on JMAP Metadata ("privateMetadataTextContains")');
    expect(normalizePluginFilter('search.run: query', { from: 'a@example.com' })).toEqual({ from: 'a@example.com' });
  });
});

/** Stalwart rejects a filter object with both `operator` and property keys. */
function expectNoMixedKeys(filter: Filter): void {
  if ('operator' in filter) {
    expect(Object.keys(filter).sort()).toEqual(['conditions', 'operator']);
    for (const c of filter.conditions as Filter[]) expectNoMixedKeys(c);
  } else {
    expect(filter).not.toHaveProperty('conditions');
  }
}

// ---------------------------------------------------------------------------
// A small model of Email/query text conditions on Stalwart's built-in index,
// so the tests can check what a filter finds on each version, not only its
// shape. It leaves out stemming and language detection.
// - 1.0 (store/src/search/document.rs `has_text`): a value wrapped in `"` or
//   `'` is an exact phrase (word positions exist for subject and body only;
//   address fields fall back to all words); a value ending in `*` is one
//   prefix over the rest, lower-cased and not split into words, at most 16
//   bytes, matching words of at most 16 bytes; anything else needs all its
//   words in the same field.
// - 0.16: no phrases and no prefixes; every value needs all its words in the
//   same field (a quoted one without stemming, which the model leaves out),
//   and `*` only separates words.
// - `text` is an OR over from, to, subject and body.
// ---------------------------------------------------------------------------
type Version = '0.16' | '1.0';
interface Message { id: string; from: string; to: string; subject: string; body: string }

const MESSAGES: Message[] = [
  { id: 'report', from: 'Anna Muster <anna@firma.de>', to: 'team@firma.de', subject: 'Draft: annual report 2024', body: 'The numbers are final.' },
  { id: 'shuffled', from: 'Ben <ben@firma.de>', to: 'team@firma.de', subject: 'Report on annual goals, 2024 draft', body: '' },
  { id: 'budget', from: 'Carla <carla@firma.de>', to: 'team@firma.de', subject: 'Project budget', body: 'Numbers for Q3.' },
  { id: 'board', from: 'Dieter <dieter@firma.de>', to: 'team@firma.de', subject: 'Protokoll', body: 'Die Geschäftsführung hat entschieden.' },
];

const wordsOf = (value: string): string[] => value.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
const byteLength = (value: string) => new TextEncoder().encode(value).length;

function fieldMatches(version: Version, value: string, field: string, hasPositions: boolean): boolean {
  const tokens = wordsOf(field);
  if (version === '1.0') {
    const exact = /^"([\s\S]*)"$/.exec(value) ?? /^'([\s\S]*)'$/.exec(value);
    if (exact) {
      const phrase = wordsOf(exact[1]);
      if (phrase.length === 0) return false;
      if (!hasPositions) return phrase.every((w) => tokens.includes(w));
      return tokens.some((_, i) => phrase.every((w, j) => tokens[i + j] === w));
    }
    if (value.endsWith('*')) {
      const prefix = value.slice(0, -1).trim().toLowerCase();
      if (!prefix || byteLength(prefix) > 16) return false;
      return tokens.some((t) => byteLength(t) <= 16 && t.startsWith(prefix));
    }
  }
  const words = wordsOf(value);
  return words.length > 0 && words.every((w) => tokens.includes(w));
}

function messageMatches(version: Version, filter: Filter, m: Message): boolean {
  if (filter.operator === 'AND') return (filter.conditions as Filter[]).every((c) => messageMatches(version, c, m));
  if (filter.operator === 'OR') return (filter.conditions as Filter[]).some((c) => messageMatches(version, c, m));
  const entries = Object.entries(filter) as [string, string][];
  return entries.every(([key, value]) => {
    switch (key) {
      case 'text':
        return fieldMatches(version, value, m.from, false) || fieldMatches(version, value, m.to, false)
          || fieldMatches(version, value, m.subject, true) || fieldMatches(version, value, m.body, true);
      case 'from':
      case 'to':
        return fieldMatches(version, value, m[key], false);
      case 'subject':
      case 'body':
        return fieldMatches(version, value, m[key], true);
      default:
        throw new Error(`the model has no ${key} condition`);
    }
  });
}

const hits = (version: Version, filter: Filter) =>
  MESSAGES.filter((m) => messageMatches(version, filter, m)).map((m) => m.id);

// ---------------------------------------------------------------------------
// splitSearchText / textConditions / textFilter
// ---------------------------------------------------------------------------
describe('splitSearchText', () => {
  it('gives every quoted phrase a part of its own', () => {
    expect(splitSearchText('"annual report" 2024 "draft"')).toEqual(['"annual report"', '2024', '"draft"']);
  });

  it('keeps plain queries as one part, as typed', () => {
    expect(splitSearchText('project budget')).toEqual(['project budget']);
    expect(splitSearchText('anna@firma.de')).toEqual(['anna@firma.de']);
    expect(splitSearchText('Geschäftsführung')).toEqual(['Geschäftsführung']);
    expect(splitSearchText('  project   budget ')).toEqual(['project budget']);
  });

  it('gives every word ending in * a part of its own', () => {
    expect(splitSearchText('project budg*')).toEqual(['project', 'budg*']);
    expect(splitSearchText('"a b" c d*')).toEqual(['"a b"', 'c', 'd*']);
  });

  it('keeps the other words together in one part where the first of them was typed', () => {
    expect(splitSearchText('q3 "annual report" budget')).toEqual(['q3 budget', '"annual report"']);
    expect(splitSearchText('budg* "annual report" project')).toEqual(['budg*', '"annual report"', 'project']);
  });

  it('closes an unterminated quote at the end of the input', () => {
    expect(splitSearchText('"half typed')).toEqual(['"half typed"']);
    expect(splitSearchText('invoice "half typed')).toEqual(['invoice', '"half typed"']);
  });

  it('drops empty quotes and lone stars', () => {
    expect(splitSearchText('""')).toEqual([]);
    expect(splitSearchText('"  " budget')).toEqual(['budget']);
    expect(splitSearchText('*')).toEqual([]);
    expect(splitSearchText('budget * **')).toEqual(['budget']);
  });

  it('strips outer single quotes, which would make the words one phrase', () => {
    expect(splitSearchText("'annual' 2024 'draft'")).toEqual(["annual' 2024 'draft"]);
    expect(splitSearchText("'annual report'")).toEqual(['annual report']);
    expect(splitSearchText("''")).toEqual([]);
  });
});

describe('textConditions / textFilter', () => {
  it('makes one condition per part on the given property', () => {
    expect(textConditions('"annual report" 2024 "draft"')).toEqual([
      { text: '"annual report"' }, wordStarts('2024', 'text'), { text: '"draft"' },
    ]);
    expect(textConditions('anna mül*', 'from')).toEqual([wordStarts('anna', 'from'), { from: 'mül*' }]);
  });

  it('sends the input as before when no part is left', () => {
    expect(textConditions('""')).toEqual([{ text: '""' }]);
    expect(textConditions(' * ')).toEqual([{ text: '*' }]);
  });

  it('returns a single condition as is and ANDs several', () => {
    expect(textFilter('project budget')).toEqual(wordStarts('project budget', 'text'));
    expect(textFilter('"annual report" 2024')).toEqual({
      operator: 'AND',
      conditions: [{ text: '"annual report"' }, wordStarts('2024', 'text')],
    });
  });
});

describe('text search results', () => {
  it('finds "annual report" 2024 "draft" on Stalwart 1.0, where the joined value was one phrase', () => {
    expect(hits('1.0', { text: '"annual report" 2024 "draft"' })).toEqual([]);
    expect(hits('1.0', textFilter('"annual report" 2024 "draft"'))).toEqual(['report']);
  });

  it('keeps the 0.16 hits for "annual report" 2024 "draft": an AND of the words', () => {
    expect(hits('0.16', { text: '"annual report" 2024 "draft"' })).toEqual(['report', 'shuffled']);
    expect(hits('0.16', textFilter('"annual report" 2024 "draft"'))).toEqual(['report', 'shuffled']);
  });

  it('finds project budg* on Stalwart 1.0 and changes nothing on 0.16', () => {
    expect(hits('1.0', { text: 'project budg*' })).toEqual([]);
    expect(hits('1.0', textFilter('project budg*'))).toEqual(['budget']);
    expect(hits('0.16', { text: 'project budg*' })).toEqual([]);
    expect(hits('0.16', textFilter('project budg*'))).toEqual([]);
  });

  it('finds the same with plain queries on 0.16 and 1.0', () => {
    const plain: Array<[string, string[]]> = [
      ['project budget', ['budget']],
      ['anna@firma.de', ['report']],
      ['Geschäftsführung', ['board']],
    ];
    for (const [query, expected] of plain) {
      expect(hits('0.16', textFilter(query))).toEqual(expected);
      expect(hits('1.0', textFilter(query))).toEqual(expected);
    }
  });
});

describe('beginnings of words', () => {
  it('finds a word by its beginning, in every field', () => {
    expect(hits('1.0', textFilter('budg'))).toEqual(['budget']);
    expect(hits('1.0', textFilter('proj budg'))).toEqual(['budget']);
    expect(hits('1.0', textFilter('ann', 'from'))).toEqual(['report']);
    expect(hits('1.0', textFilter('entsch', 'body'))).toEqual(['board']);
  });

  it('keeps every hit of the words as typed', () => {
    expect(textFilter('invoices from anna')).toEqual({
      operator: 'OR',
      conditions: [
        { text: 'invoices from anna' },
        {
          operator: 'AND',
          conditions: ['invoices', 'from', 'anna'].map((word) => ({ operator: 'OR', conditions: [{ text: word }, { text: `${word}*` }] })),
        },
      ],
    });
  });

  it('leaves quotes and typed stars alone', () => {
    expect(textFilter('"budg"')).toEqual({ text: '"budg"' });
    expect(textFilter('budg*')).toEqual({ text: 'budg*' });
    expect(textFilter('b*dget')).toEqual({ text: 'b*dget' });
  });

  it('takes one and two letters as whole words', () => {
    expect(textFilter('in')).toEqual({ text: 'in' });
    expect(hits('1.0', textFilter('an budg'))).toEqual([]);
    expect(hits('1.0', textFilter('on ann'))).toEqual(['shuffled']);
  });

  it('takes a single Chinese, Japanese or Korean character as a beginning', () => {
    expect(textFilter('会')).toEqual({ operator: 'OR', conditions: [{ text: '会' }, { text: '会*' }] });
  });

  it('finds an address or a word with a dash while its last part is unfinished', () => {
    expect(hits('1.0', textFilter('anna@fir'))).toEqual(['report']);
    expect(hits('1.0', textFilter('ben@fir', 'from'))).toEqual(['shuffled']);
    expect(hits('1.0', textFilter('(project-budg)'))).toEqual(['budget']);
  });

  it('takes a complete address as it is', () => {
    expect(textFilter('anna@firma.com', 'from')).toEqual({ from: 'anna@firma.com' });
  });

  it('sends more than four words as typed', () => {
    expect(textFilter('one two three four five')).toEqual({ text: 'one two three four five' });
  });

  it('gives other servers the words as typed', () => {
    const filter = buildJMAPFilter('anna budg', { ...DEFAULT_SEARCH_FILTERS, subject: 'proj', quick: { text: 'q3 num', where: ['body'] } }, 'inbox');
    const typed = { operator: 'AND', conditions: [{ text: 'anna budg' }, { subject: 'proj' }, { body: 'q3 num' }, { inMailbox: 'inbox' }] };
    const server = (stalwart: boolean) => ({ hasAccountCapability: () => stalwart });
    expect(filterForServer(server(false), filter)).toEqual(typed);
    expect(filterForServer(server(true), filter)).toEqual(filter);
  });

  it('finds beginnings in an account another user shares, where Stalwart leaves its capability out', () => {
    const filter = buildJMAPFilter('budg', DEFAULT_SEARCH_FILTERS);
    const session = { hasAccountCapability: (_capability: string, accountId = 'own') => accountId === 'own' };
    expect(filterForServer(session, filter)).toEqual(filter);
  });

  it('changes no filter but its own when going back to the words as typed', () => {
    const plugin = { operator: 'OR', conditions: [{ text: 'invoice' }, { text: 'bill*' }] };
    expect(asTyped(plugin)).toEqual(plugin);
  });
});

// ---------------------------------------------------------------------------
// buildJMAPFilter
// ---------------------------------------------------------------------------
describe('buildJMAPFilter', () => {
  const emptyFilters: SearchFilters = { ...DEFAULT_SEARCH_FILTERS };

  // -- text query ----------------------------------------------------------
  describe('text query', () => {
    it('returns empty object when no query and no filters', () => {
      const result = buildJMAPFilter('', emptyFilters);
      expect(result).toEqual({});
    });

    it('keeps a lone phrase as one condition', () => {
      expect(buildJMAPFilter('"annual report"', emptyFilters)).toEqual({ text: '"annual report"' });
    });

    it('ANDs quoted phrases and prefixes as separate conditions, next to inMailbox', () => {
      const result = buildJMAPFilter('"annual report" 2024 budg*', emptyFilters, 'inbox-1');
      expect(result).toEqual({
        operator: 'AND',
        conditions: [
          { text: '"annual report"' },
          wordStarts('2024', 'text'),
          { text: 'budg*' },
          { inMailbox: 'inbox-1' },
        ],
      });
      expectNoMixedKeys(result);
    });

    it('splits the from, to, subject and body fields the same way', () => {
      const filters: SearchFilters = {
        ...emptyFilters,
        from: 'anna mül*',
        to: 'team@firma.de',
        subject: '"Q3 report" draft',
        body: "'annual report'",
      };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({
        operator: 'AND',
        conditions: [
          wordStarts('anna', 'from'),
          { from: 'mül*' },
          { to: 'team@firma.de' },
          { subject: '"Q3 report"' },
          wordStarts('draft', 'subject'),
          wordStarts('annual report', 'body'),
        ],
      });
      expectNoMixedKeys(result);
    });
  });

  // -- boolean / keyword filters ------------------------------------------
  describe('boolean and keyword filters', () => {
    it('adds hasAttachment: true', () => {
      const filters: SearchFilters = { ...emptyFilters, hasAttachment: true };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({ hasAttachment: true });
    });

    it('adds hasAttachment: false', () => {
      const filters: SearchFilters = { ...emptyFilters, hasAttachment: false };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({ hasAttachment: false });
    });

    it('adds notKeyword $seen for isUnread=true', () => {
      const filters: SearchFilters = { ...emptyFilters, isUnread: true };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({ notKeyword: '$seen' });
    });

    it('adds hasKeyword $seen for isUnread=false', () => {
      const filters: SearchFilters = { ...emptyFilters, isUnread: false };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({ hasKeyword: '$seen' });
    });

    it('adds hasKeyword $flagged for isStarred=true', () => {
      const filters: SearchFilters = { ...emptyFilters, isStarred: true };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({ hasKeyword: '$flagged' });
    });

    it('adds notKeyword $flagged for isStarred=false', () => {
      const filters: SearchFilters = { ...emptyFilters, isStarred: false };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({ notKeyword: '$flagged' });
    });
  });

  // -- date filters -------------------------------------------------------
  describe('date filters', () => {
    it('adds before condition for dateBefore (end of day)', () => {
      const filters: SearchFilters = { ...emptyFilters, dateBefore: '2024-12-31' };
      const result = buildJMAPFilter('', filters);
      expect(result).toHaveProperty('before');
      const d = new Date(result.before as string);
      expect(d.getHours()).toBe(23);
      expect(d.getMinutes()).toBe(59);
    });

    it.each([
      ['America/New_York', '2026-10-05T04:00:00.000Z', '2026-10-06T03:59:59.999Z'],
      ['Europe/Berlin', '2026-10-04T22:00:00.000Z', '2026-10-05T21:59:59.999Z'],
    ])('takes both dates as whole days in %s', (zone, start, end) => {
      vi.stubEnv('TZ', zone);
      try {
        expect(buildJMAPFilter('', { ...emptyFilters, dateAfter: '2026-10-05' })).toEqual({ after: start });
        expect(buildJMAPFilter('', { ...emptyFilters, dateBefore: '2026-10-05' })).toEqual({ before: end });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('takes the days in the time zone set in the app, not the browser\'s', () => {
      vi.stubEnv('TZ', 'Europe/Berlin');
      try {
        expect(buildJMAPFilter('', { ...emptyFilters, dateAfter: '2026-10-05', dateBefore: '2026-10-05' }, undefined, [], 'America/New_York'))
          .toEqual({ operator: 'AND', conditions: [{ after: '2026-10-05T04:00:00.000Z' }, { before: '2026-10-06T03:59:59.999Z' }] });
      } finally {
        vi.unstubAllEnvs();
      }
    });

    it('ignores invalid dateAfter', () => {
      const filters: SearchFilters = { ...emptyFilters, dateAfter: 'not-a-date' };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({});
    });

    it('ignores invalid dateBefore', () => {
      const filters: SearchFilters = { ...emptyFilters, dateBefore: 'nope' };
      const result = buildJMAPFilter('', filters);
      expect(result).toEqual({});
    });
  });

  // -- mailbox filter ------------------------------------------------------
  describe('mailbox filter', () => {
    it('returns inMailbox filter when only mailboxId provided', () => {
      const result = buildJMAPFilter('', emptyFilters, 'inbox-1');
      expect(result).toEqual({ inMailbox: 'inbox-1' });
    });

    it('wraps in AND when mailboxId combined with text query', () => {
      const result = buildJMAPFilter('pri', emptyFilters, 'inbox-1');
      expect(result).toEqual({
        operator: 'AND',
        conditions: [
          wordStarts('pri', 'text'),
          { inMailbox: 'inbox-1' },
        ],
      });
    });
  });

  // -- combinations --------------------------------------------------------
  describe('combined filters', () => {
    it('ANDs text query, from, subject, hasAttachment, and mailbox', () => {
      const filters: SearchFilters = {
        ...emptyFilters,
        from: 'ceo@corp.com',
        subject: 'quarterly',
        hasAttachment: true,
      };
      const result = buildJMAPFilter('report', filters, 'mb-42');
      expect(result).toEqual({
        operator: 'AND',
        conditions: [
          wordStarts('report', 'text'),
          { from: 'ceo@corp.com' },
          wordStarts('quarterly', 'subject'),
          { hasAttachment: true },
          { inMailbox: 'mb-42' },
        ],
      });
    });
  });
});

// ---------------------------------------------------------------------------
// isFilterEmpty
// ---------------------------------------------------------------------------
describe('isFilterEmpty', () => {
  it('returns true for default filters', () => {
    expect(isFilterEmpty(DEFAULT_SEARCH_FILTERS)).toBe(true);
  });

  it('returns false when from is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, from: 'alice' })).toBe(false);
  });

  it('returns false when to is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, to: 'bob' })).toBe(false);
  });

  it('returns false when subject is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, subject: 'hello' })).toBe(false);
  });

  it('returns false when body is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, body: 'world' })).toBe(false);
  });

  it('returns false when hasAttachment is true', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, hasAttachment: true })).toBe(false);
  });

  it('returns false when hasAttachment is false', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, hasAttachment: false })).toBe(false);
  });

  it('returns false when dateAfter is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, dateAfter: '2024-01-01' })).toBe(false);
  });

  it('returns false when dateBefore is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, dateBefore: '2024-12-31' })).toBe(false);
  });

  it('returns false when isUnread is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, isUnread: true })).toBe(false);
  });

  it('returns false when isStarred is set', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, isStarred: false })).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// activeFilterCount
// ---------------------------------------------------------------------------
describe('activeFilterCount', () => {
  it('returns 0 for default filters', () => {
    expect(activeFilterCount(DEFAULT_SEARCH_FILTERS)).toBe(0);
  });

  it('counts boolean filters', () => {
    expect(activeFilterCount({
      ...DEFAULT_SEARCH_FILTERS,
      hasAttachment: true,
      isUnread: false,
      isStarred: true,
    })).toBe(3);
  });

  it('counts all 9 filters when all active', () => {
    expect(activeFilterCount({
      from: 'a',
      to: 'b',
      subject: 'c',
      body: 'd',
      hasAttachment: true,
      dateAfter: '2024-01-01',
      dateBefore: '2024-12-31',
      olderThan: null,
      isUnread: true,
      isStarred: true,
      minSizeKb: '',
      maxSizeKb: '',
      untagged: false,
    })).toBe(9);
  });
});

describe('untagged filter', () => {
  const untagged: SearchFilters = { ...DEFAULT_SEARCH_FILTERS, untagged: true };
  const notTagged = [
    { notKeyword: '$label:work' },
    { notKeyword: '$color:work' },
    { notKeyword: '$label:red' },
    { notKeyword: '$color:red' },
  ];

  it('leaves out every known tag under both prefixes, ANDed with the rest', () => {
    expect(buildJMAPFilter('report', { ...untagged, isUnread: true }, 'mb-1', ['work', 'red'])).toEqual({
      operator: 'AND',
      conditions: [wordStarts('report', 'text'), { notKeyword: '$seen' }, ...notTagged, { inMailbox: 'mb-1' }],
    });
  });

  it('is the AND of the tag conditions alone', () => {
    expect(buildJMAPFilter('', untagged, undefined, ['work', 'red'])).toEqual({ operator: 'AND', conditions: notTagged });
  });

  it('adds nothing without known tags', () => {
    expect(buildJMAPFilter('', untagged, 'mb-1', [])).toEqual({ inMailbox: 'mb-1' });
    expect(buildJMAPFilter('', untagged)).toEqual({});
    expect(buildJMAPFilter('report', untagged, undefined, [])).toEqual(wordStarts('report', 'text'));
  });

  it('adds nothing when off, even with known tags', () => {
    expect(buildJMAPFilter('', DEFAULT_SEARCH_FILTERS, 'mb-1', ['work'])).toEqual({ inMailbox: 'mb-1' });
  });

  it('counts as an active filter', () => {
    expect(isFilterEmpty(untagged)).toBe(false);
    expect(activeFilterCount(untagged)).toBe(1);
    expect(activeFilterCount({ ...untagged, isStarred: true })).toBe(2);
  });
});

describe('size filters', () => {
  const base = { ...DEFAULT_SEARCH_FILTERS };

  it('converts KB bounds to minSize / maxSize byte conditions', () => {
    expect(buildJMAPFilter('', { ...base, minSizeKb: '100', maxSizeKb: '2048' })).toEqual({
      operator: 'AND',
      conditions: [{ minSize: 102400 }, { maxSize: 2097152 }],
    });
  });

  it('ignores empty, zero and non-numeric sizes', () => {
    expect(buildJMAPFilter('', { ...base, minSizeKb: '0', maxSizeKb: 'abc' })).toEqual({});
    expect(isFilterEmpty({ ...base, minSizeKb: '0', maxSizeKb: '' })).toBe(true);
    expect(isFilterEmpty({ ...base, minSizeKb: '5' })).toBe(false);
    expect(activeFilterCount({ ...base, minSizeKb: '5', maxSizeKb: '9' })).toBe(2);
  });
});

describe('olderThan filter (#2629)', () => {
  const base = { ...DEFAULT_SEARCH_FILTERS };

  it('clamps calendar month ends (31 March minus 1 month is the last day of February)', () => {
    expect(olderThanCutoff({ value: 1, unit: 'months' }, 'UTC', new Date('2026-03-31T12:00:00Z'))?.toISOString())
      .toBe('2026-02-28T00:00:00.000Z');
    expect(olderThanCutoff({ value: 1, unit: 'months' }, 'UTC', new Date('2024-03-31T12:00:00Z'))?.toISOString())
      .toBe('2024-02-29T00:00:00.000Z');
    expect(olderThanCutoff({ value: 1, unit: 'months' }, 'UTC', new Date('2026-05-31T12:00:00Z'))?.toISOString())
      .toBe('2026-04-30T00:00:00.000Z');
    expect(olderThanCutoff({ value: 1, unit: 'months' }, 'UTC', new Date('2026-01-31T12:00:00Z'))?.toISOString())
      .toBe('2025-12-31T00:00:00.000Z');
  });

  it('clamps leap day when subtracting calendar years', () => {
    expect(olderThanCutoff({ value: 1, unit: 'years' }, 'UTC', new Date('2024-02-29T15:00:00Z'))?.toISOString())
      .toBe('2023-02-28T00:00:00.000Z');
    expect(olderThanCutoff({ value: 4, unit: 'years' }, 'UTC', new Date('2024-02-29T15:00:00Z'))?.toISOString())
      .toBe('2020-02-29T00:00:00.000Z');
  });

  it('subtracts calendar days and weeks across DST transitions without shifting the midnight hour', () => {
    // Europe/Berlin falls back on 2026-10-25 (a 25-hour day). Two calendar days before 2026-10-26
    // is 2026-10-24 00:00 CEST (UTC+2) = 2026-10-23T22:00:00.000Z.
    expect(olderThanCutoff({ value: 2, unit: 'days' }, 'Europe/Berlin', new Date('2026-10-26T10:00:00Z'))?.toISOString())
      .toBe('2026-10-23T22:00:00.000Z');
    expect(olderThanCutoff({ value: 2, unit: 'weeks' }, 'Europe/Berlin', new Date('2026-10-26T10:00:00Z'))?.toISOString())
      .toBe('2026-10-11T22:00:00.000Z');
  });

  it('resolves the day boundary in the chosen time zone rather than UTC or the browser zone', () => {
    // At 2026-12-28T23:30:00Z it is 2026-12-28 in America/New_York and 2026-12-29 in Europe/Berlin.
    const instant = new Date('2026-12-28T23:30:00Z');
    // 3 months before 2026-12-28 in New York -> 2026-09-28 00:00 EDT (UTC-4) = 2026-09-28T04:00:00.000Z.
    expect(buildJMAPFilter('', { ...base, olderThan: { value: 3, unit: 'months' } }, undefined, [], 'America/New_York', instant))
      .toEqual({ before: '2026-09-28T04:00:00.000Z' });
    // 3 months before 2026-12-29 in Berlin -> 2026-09-29 00:00 CEST (UTC+2) = 2026-09-28T22:00:00.000Z.
    expect(buildJMAPFilter('', { ...base, olderThan: { value: 3, unit: 'months' } }, undefined, [], 'Europe/Berlin', instant))
      .toEqual({ before: '2026-09-28T22:00:00.000Z' });
  });

  it('ignores fixed dates when olderThan is set', () => {
    const instant = new Date('2026-12-28T12:00:00Z');
    expect(buildJMAPFilter('', {
      ...base,
      dateAfter: '2026-01-01',
      dateBefore: '2026-06-01',
      olderThan: { value: 3, unit: 'months' },
    }, undefined, [], 'UTC', instant)).toEqual({ before: '2026-09-28T00:00:00.000Z' });
  });

  it('counts valid olderThan in isFilterEmpty and activeFilterCount and ignores invalid values', () => {
    expect(isFilterEmpty({ ...base, olderThan: { value: 3, unit: 'months' } })).toBe(false);
    expect(activeFilterCount({ ...base, olderThan: { value: 3, unit: 'months' } })).toBe(1);
    expect(isFilterEmpty({ ...base, olderThan: { value: 0, unit: 'months' } })).toBe(true);
    expect(activeFilterCount({ ...base, olderThan: { value: -2, unit: 'days' } })).toBe(0);
    expect(sanitizeOlderThan({ value: 1000, unit: 'years' })).toBeNull();
    expect(sanitizeOlderThan({ value: 1.5, unit: 'months' })).toBeNull();
    expect(sanitizeOlderThan({ value: 3, unit: 'decades' })).toBeNull();
  });

  it('parses Gmail-style shorthand and rejects bad values', () => {
    expect(parseOlderThanShorthand('3m')).toEqual({ value: 3, unit: 'months' });
    expect(parseOlderThanShorthand('10d')).toEqual({ value: 10, unit: 'days' });
    expect(parseOlderThanShorthand('2w')).toEqual({ value: 2, unit: 'weeks' });
    expect(parseOlderThanShorthand('1Y')).toEqual({ value: 1, unit: 'years' });
    expect(parseOlderThanShorthand('0m')).toBeNull();
    expect(parseOlderThanShorthand('-3m')).toBeNull();
    expect(parseOlderThanShorthand('3x')).toBeNull();
    expect(parseOlderThanShorthand('1000y')).toBeNull();
  });

  it('keeps olderThan relative in saved searches and strips fixed dates if both are present', () => {
    const cleaned = sanitizeSavedSearches({
      acc1: [
        {
          id: 's1',
          name: 'Old mail',
          query: '',
          mailboxId: '',
          filters: { ...DEFAULT_SEARCH_FILTERS, dateAfter: '2025-01-01', olderThan: { value: 6, unit: 'months' } },
        },
        {
          id: 's2',
          name: 'Broken',
          query: '',
          mailboxId: '',
          filters: { ...DEFAULT_SEARCH_FILTERS, olderThan: { value: 0, unit: 'months' } },
        },
      ],
    });
    expect(cleaned.acc1).toHaveLength(1);
    expect(cleaned.acc1[0].filters.olderThan).toEqual({ value: 6, unit: 'months' });
    expect(cleaned.acc1[0].filters.dateAfter).toBe('');
    expect(cleaned.acc1[0].filters.dateBefore).toBe('');
  });
});
