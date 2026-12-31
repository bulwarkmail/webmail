import { ownTags } from '@/stores/own-tags';
import type { KeywordDefinition } from '@/stores/settings-keywords';
import { useSharedTagsStore, type SharedTagsEntry } from '@/stores/shared-tags-store';

/**
 * The ids of every defined tag: the active login's own, then the ones kept in
 * the other accounts loaded so far. Keywords are case-insensitive
 * (RFC 8621 §4.1.1), so ids that differ only in case are one tag; the first
 * spelling is kept. Hidden tags count too. Tags found on messages that
 * nobody defined are not included.
 */
export function collectTagIds(
  personal: ReadonlyArray<Pick<KeywordDefinition, 'id'>>,
  sharedEntries: Readonly<Record<string, Pick<SharedTagsEntry, 'tags'>>>,
): string[] {
  const seen = new Set<string>();
  const ids: string[] = [];
  const add = (id: string | undefined) => {
    if (!id) return;
    const folded = id.toLowerCase();
    if (seen.has(folded)) return;
    seen.add(folded);
    ids.push(id);
  };
  for (const tag of personal) add(tag.id);
  for (const entry of Object.values(sharedEntries)) {
    for (const tag of entry.tags) add(tag.id);
  }
  return ids;
}

/** collectTagIds over what the stores hold now. */
export function knownTagIds(): string[] {
  return collectTagIds(ownTags(), useSharedTagsStore.getState().entries);
}
