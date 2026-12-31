import type { SearchFilters } from '@/lib/jmap/search-utils';
import { activeLogin, ownTags } from '@/stores/own-tags';
import type { KeywordDefinition } from '@/stores/settings-keywords';
import { ownTagsKey, sharedTagsKey, useSharedTagsStore, type SharedTagsEntry } from '@/stores/shared-tags-store';

/**
 * The ids of every tag defined for a login: its own, then the shared ones of
 * the group accounts reached through it, as far as they are loaded. Never
 * another login's: the ids go to this one's server in searches. Keywords are
 * case-insensitive (RFC 8621 §4.1.1), so ids that differ only in case are one
 * tag; the first spelling is kept. Hidden tags count too. Tags found on
 * messages that nobody defined are not included.
 */
export function collectTagIds(
  own: ReadonlyArray<Pick<KeywordDefinition, 'id'>>,
  login: string | null,
  entries: Readonly<Record<string, Pick<SharedTagsEntry, 'tags'>>>,
): string[] {
  const groups = login === null ? [] : Object.entries(entries)
    .filter(([key]) => key.startsWith(sharedTagsKey(login, '')) && key !== ownTagsKey(login))
    .flatMap(([, entry]) => entry.tags);
  const byFolded = new Map<string, string>();
  for (const { id } of [...own, ...groups]) {
    if (id && !byFolded.has(id.toLowerCase())) byFolded.set(id.toLowerCase(), id);
  }
  return [...byFolded.values()];
}

/** collectTagIds over what the stores hold now, for a login (the active one when left out). */
export function knownTagIds(loginId?: string | null): string[] {
  const login = loginId ?? activeLogin();
  return collectTagIds(ownTags(login), login, useSharedTagsStore.getState().entries);
}

/**
 * The filters as they go to one login of a list over several. "Has a tag" in
 * the quick filter bar names every tag of the active login: for another one
 * that is every tag it has.
 */
export function filtersForLogin(filters: SearchFilters, loginId: string | null | undefined): SearchFilters {
  const tags = filters.quick?.tags;
  if (!tags || !loginId || loginId === activeLogin()) return filters;
  const all = knownTagIds();
  if (tags.ids.length < all.length) return filters;
  return { ...filters, quick: { ...filters.quick, tags: { ...tags, ids: knownTagIds(loginId) } } };
}
