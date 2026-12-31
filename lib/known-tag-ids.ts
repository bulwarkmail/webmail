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
