/**
 * Favourite folders (#1965): shortcuts at the top of the folder list to
 * folders that stay where they are in the tree. Kept per login ("user@host"),
 * as the ids of the folders in the sidebar, in the order they are listed.
 */

export type FavoriteFolders = Record<string, string[]>;

/** More than this is no shortcut list any more; stored lists are cut. */
export const MAX_FAVORITE_FOLDERS = 50;

/** The login's favourites, in order. */
export function favoriteFolderIds(map: FavoriteFolders | undefined, loginId: string | null | undefined): string[] {
  if (!loginId || !map) return [];
  const ids = map[loginId];
  return Array.isArray(ids) ? ids : [];
}

function withIds(map: FavoriteFolders, loginId: string, ids: string[]): FavoriteFolders {
  const next = { ...map };
  if (ids.length > 0) next[loginId] = ids;
  else delete next[loginId];
  return next;
}

/** Adds the folder at the end of the login's favourites, or takes it out. */
export function toggleFavoriteFolder(map: FavoriteFolders, loginId: string, mailboxId: string): FavoriteFolders {
  const ids = favoriteFolderIds(map, loginId);
  if (ids.includes(mailboxId)) return withIds(map, loginId, ids.filter((id) => id !== mailboxId));
  if (ids.length >= MAX_FAVORITE_FOLDERS) return map;
  return withIds(map, loginId, [...ids, mailboxId]);
}

/** Swaps two favourites: Move up / Move down with the one listed next to it. */
export function swapFavoriteFolders(map: FavoriteFolders, loginId: string, a: string, b: string): FavoriteFolders {
  const ids = [...favoriteFolderIds(map, loginId)];
  const i = ids.indexOf(a);
  const j = ids.indexOf(b);
  if (i < 0 || j < 0 || i === j) return map;
  [ids[i], ids[j]] = [ids[j], ids[i]];
  return withIds(map, loginId, ids);
}

/** What came from sync, an import or storage, as a map of short id lists. */
export function sanitizeFavoriteFolders(value: unknown): FavoriteFolders {
  const out: FavoriteFolders = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) return out;
  for (const [loginId, ids] of Object.entries(value)) {
    if (loginId === '__proto__' || loginId.length > 320 || !Array.isArray(ids)) continue;
    const clean = [...new Set(ids.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 256))]
      .slice(0, MAX_FAVORITE_FOLDERS);
    if (clean.length > 0) out[loginId] = clean;
  }
  return out;
}
