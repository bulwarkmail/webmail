import { afterEach, describe, expect, it } from 'vitest';
import { collectTagIds, filtersForLogin, knownTagIds } from '../known-tag-ids';
import { buildJMAPFilter, DEFAULT_SEARCH_FILTERS } from '../jmap/search-utils';
import { useAuthStore } from '@/stores/auth-store';
import { useSettingsStore } from '@/stores/settings-store';
import type { KeywordDefinition } from '@/stores/settings-keywords';
import { resetSharedTags, useSharedTagsStore, type SharedTagsEntry } from '@/stores/shared-tags-store';

const tag = (id: string, extra: Partial<KeywordDefinition> = {}): KeywordDefinition => ({ id, label: id, color: 'blue', ...extra });

const sharedEntry = (tags: KeywordDefinition[]): SharedTagsEntry => ({
  status: 'ready', tags, stored: null, pending: [], discovered: {}, loadedAt: 1, discoveredAt: 1, readFailedAt: null,
});

describe('collectTagIds', () => {
  it('takes the user’s tags, then the shared ones, once each regardless of case', () => {
    expect(collectTagIds(
      [tag('work'), tag('Red')],
      'login',
      {
        'login|group-a': { tags: [tag('red'), tag('team')] },
        'login|group-b': { tags: [tag('TEAM'), tag('billing')] },
      },
    )).toEqual(['work', 'Red', 'team', 'billing']);
  });

  it('counts hidden tags too', () => {
    expect(collectTagIds([tag('archive', { visibility: 'hide' })], 'login', {})).toEqual(['archive']);
  });

  it('is empty without definitions', () => {
    expect(collectTagIds([], null, {})).toEqual([]);
  });
});

describe('knownTagIds', () => {
  const personal = useSettingsStore.getState().emailKeywords;

  afterEach(() => {
    useSettingsStore.setState({ emailKeywords: personal });
    useAuthStore.setState({ activeAccountId: null });
    resetSharedTags();
  });

  it('reads the settings and the loaded shared tags, so the No tags filter leaves them all out', () => {
    useSettingsStore.setState({ emailKeywords: [tag('work')] });
    useAuthStore.setState({ activeAccountId: 'login' });
    useSharedTagsStore.setState({ entries: { 'login|group': sharedEntry([tag('Work'), tag('team')]) } });

    const ids = knownTagIds();
    expect(ids).toEqual(['work', 'team']);
    expect(buildJMAPFilter('', { ...DEFAULT_SEARCH_FILTERS, untagged: true }, undefined, ids)).toEqual({
      operator: 'AND',
      conditions: [
        { notKeyword: '$label:work' }, { notKeyword: '$color:work' },
        { notKeyword: '$label:team' }, { notKeyword: '$color:team' },
      ],
    });
  });

  it('names no other login\'s tags, neither its own nor its groups\': the ids go to this login\'s server', () => {
    useSettingsStore.setState({ emailKeywords: [tag('work')] });
    useAuthStore.setState({ activeAccountId: 'anna' });
    const own = (tags: KeywordDefinition[]) => ({ ...sharedEntry(tags), stored: { entries: {}, extra: {}, patchable: true } });
    useSharedTagsStore.setState({ entries: { 'anna|team': sharedEntry([tag('team')]), 'ben|': own([tag('ben-private')]), 'ben|club': sharedEntry([tag('club')]) } });

    expect(knownTagIds()).toEqual(['work', 'team']);
    expect(knownTagIds('ben')).toEqual(['ben-private', 'club']);
    // "Has a tag" over both accounts asks each for its own.
    const quick = { ...DEFAULT_SEARCH_FILTERS, quick: { tags: { ids: ['work', 'team'], match: 'any' as const } } };
    expect(filtersForLogin(quick, 'ben').quick?.tags?.ids).toEqual(['ben-private', 'club']);
    expect(filtersForLogin(quick, 'anna').quick?.tags?.ids).toEqual(['work', 'team']);
  });
});
