import { describe, expect, it } from 'vitest';
import { DEFAULT_SEARCH_FILTERS, buildJMAPFilter, isFilterEmpty, type QuickFilter } from '../search-utils';
import { wordStarts } from '../word-starts';

const filter = (quick: QuickFilter) => buildJMAPFilter('', { ...DEFAULT_SEARCH_FILTERS, quick }, 'inbox');

describe('the quick filter as a query', () => {
  it('asks for everything that is on, in the folder', () => {
    expect(filter({ unread: true, attachment: true })).toEqual({ operator: 'AND', conditions: [{ notKeyword: '$seen' }, { hasAttachment: true }, { inMailbox: 'inbox' }] });
  });

  it('looks for the text in any of the places chosen', () => {
    expect(filter({ text: ' plan ', where: ['sender', 'recipients'] })).toEqual({
      operator: 'AND', conditions: [{ operator: 'OR', conditions: ['from', 'to', 'cc'].map((field) => wordStarts('plan', field)) }, { inMailbox: 'inbox' }],
    });
  });

  it('takes any, all or none of the tags', () => {
    const has = (id: string) => ({ operator: 'OR', conditions: [{ hasKeyword: `$label:${id}` }, { hasKeyword: `$color:${id}` }] });
    const conditions = (match: 'any' | 'all' | 'none') => filter({ tags: { ids: ['a', 'b'], match } }).conditions as unknown[];
    expect(conditions('any')[0]).toEqual({ operator: 'OR', conditions: [has('a'), has('b')] });
    expect(conditions('all').slice(0, 2)).toEqual([has('a'), has('b')]);
    expect(conditions('none').slice(0, 4)).toEqual([{ notKeyword: '$label:a' }, { notKeyword: '$color:a' }, { notKeyword: '$label:b' }, { notKeyword: '$color:b' }]);
  });

  it('asks each login for its own tags when any will do, whatever was picked elsewhere', () => {
    const asked = (tags: QuickFilter['tags'], own: string[]) => JSON.stringify(buildJMAPFilter('', { ...DEFAULT_SEARCH_FILTERS, quick: { tags } }, undefined, own));
    expect(asked({ match: 'any' }, ['ben'])).toContain('$label:ben');
    expect(asked({ match: 'any' }, [])).toContain('$bulwark-none');
    expect(asked({ match: 'none' }, ['ben'])).toContain('"notKeyword":"$label:ben"');
    expect(asked({ ids: ['a'], match: 'any' }, ['ben'])).not.toContain('ben');
  });

  it('finds nothing from contacts without any, rather than everything', () => {
    expect(filter({ contacts: [] })).toEqual({ operator: 'AND', conditions: [{ hasKeyword: '$bulwark-none' }, { inMailbox: 'inbox' }] });
  });

  it('pinned alone filters nothing', () => {
    expect(isFilterEmpty({ ...DEFAULT_SEARCH_FILTERS, quick: { pinned: true, text: ' ' } })).toBe(true);
  });
});
