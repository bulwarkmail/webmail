/**
 * The starred folders and recent files of the Files app, kept on this device
 * per login. Folder paths and file ids repeat between logins, so a list only
 * means something next to the login it was made in.
 *
 * Older versions kept one list for the browser. What of it belongs to a login
 * is taken over when that login's files are listed (`takeOldLists`).
 */

export interface RecentFile {
  name: string;
  id: string;
  timestamp: number;
}

export interface FileLists {
  favorites: string[];
  recentFiles: RecentFile[];
}

export const FAVORITES_BY_LOGIN_KEY = 'files-favorites-by-login';
export const RECENT_BY_LOGIN_KEY = 'files-recent-files-by-login';
/** The logins whose files hold no names of older versions any more (lib/files-legacy-migration.ts). */
export const MIGRATED_BY_LOGIN_KEY = 'files-migrated-by-login';
const OLD_FAVORITES_KEY = 'files-favorites';
const OLD_RECENT_KEY = 'files-recent-files';

const isPath = (value: unknown): value is string => typeof value === 'string';
const isRecent = (value: unknown): value is RecentFile => {
  const entry = value as RecentFile | null;
  return !!entry && typeof entry === 'object' && typeof entry.id === 'string' && typeof entry.name === 'string';
};

function read(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null');
  } catch {
    return null;
  }
}

/** Blocked or full storage keeps the lists for this visit only. */
function write(key: string, value: unknown): void {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* kept for this visit */
  }
}

function listOf<T>(value: unknown, isEntry: (entry: unknown) => entry is T): T[] {
  return Array.isArray(value) ? value.filter(isEntry) : [];
}

function byLogin(key: string): Map<string, unknown> {
  const stored = read(key);
  return new Map(stored && typeof stored === 'object' && !Array.isArray(stored) ? Object.entries(stored) : []);
}

function put(key: string, login: string, list: unknown[]): void {
  const all = byLogin(key);
  if (list.length > 0) all.set(login, list);
  else all.delete(login);
  write(key, all.size > 0 ? Object.fromEntries(all) : null);
}

export function readFileLists(login: string): FileLists {
  return {
    favorites: listOf(byLogin(FAVORITES_BY_LOGIN_KEY).get(login), isPath),
    recentFiles: listOf(byLogin(RECENT_BY_LOGIN_KEY).get(login), isRecent),
  };
}

export function keepFavorites(login: string, favorites: string[]): void {
  put(FAVORITES_BY_LOGIN_KEY, login, favorites);
}

export function keepRecentFiles(login: string, recentFiles: RecentFile[]): void {
  put(RECENT_BY_LOGIN_KEY, login, recentFiles);
}

export function isFilesMigrated(login: string): boolean {
  return byLogin(MIGRATED_BY_LOGIN_KEY).has(login);
}

export function keepFilesMigrated(login: string): void {
  put(MIGRATED_BY_LOGIN_KEY, login, [true]);
}

/** A login that signed out takes its lists along. */
export function forgetFileLists(login: string): void {
  put(MIGRATED_BY_LOGIN_KEY, login, []);
  put(FAVORITES_BY_LOGIN_KEY, login, []);
  put(RECENT_BY_LOGIN_KEY, login, []);
}

/**
 * The entries of an older version's lists that are this login's: the ones
 * `isOwn` finds in its files. They leave the old lists, which go once they are
 * empty; the rest waits for the other logins. Null when there is nothing to take.
 */
export function takeOldLists(isOwn: { favorite: (path: string) => boolean; recent: (file: RecentFile) => boolean }): FileLists | null {
  const favorites = listOf(read(OLD_FAVORITES_KEY), isPath);
  const recentFiles = listOf(read(OLD_RECENT_KEY), isRecent);
  if (favorites.length === 0 && recentFiles.length === 0) return null;
  const taken = { favorites: favorites.filter(isOwn.favorite), recentFiles: recentFiles.filter(isOwn.recent) };
  const left = <T>(list: T[], gone: T[]) => {
    const rest = list.filter((entry) => !gone.includes(entry));
    return rest.length > 0 ? rest : null;
  };
  write(OLD_FAVORITES_KEY, left(favorites, taken.favorites));
  write(OLD_RECENT_KEY, left(recentFiles, taken.recentFiles));
  return taken;
}
