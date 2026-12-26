/** localStorage, or the sessionStorage of this tab. */
export type StorageArea = 'local' | 'session';

function storage(area: StorageArea): Storage {
  // Node has the two globals as well: one storage for everyone the server draws a page for.
  if (typeof window === 'undefined') throw new Error('No browser storage on the server');
  return area === 'session' ? sessionStorage : localStorage;
}

/** The storage itself, or null when the browser refuses it or there is none. */
export function browserStorage(area: StorageArea = 'local'): Storage | null {
  try {
    return storage(area);
  } catch {
    return null;
  }
}

/** The text stored under `key`; null when there is none, or when storage is blocked or missing (on the server). */
export function readText(key: string, area: StorageArea = 'local'): string | null {
  try {
    return storage(area).getItem(key);
  } catch {
    return null;
  }
}

/** Stores `value` under `key`, null removes it. Storage that is blocked, full or missing keeps nothing. */
export function writeText(key: string, value: string | null, area: StorageArea = 'local'): void {
  try {
    if (value === null) storage(area).removeItem(key);
    else storage(area).setItem(key, value);
  } catch {
    // The caller goes on without it.
  }
}

/** The keys that `match` picks. Throws when storage is blocked, so that isn't taken for "no keys". */
export function matchingKeys(match: (key: string) => boolean, area: StorageArea = 'local'): string[] {
  const from = storage(area);
  return Array.from({ length: from.length }, (_, index) => from.key(index))
    .filter((key): key is string => key !== null && match(key));
}

/** Removes the keys that `match` picks; blocked or missing storage has none. */
export function removeKeys(match: (key: string) => boolean, area: StorageArea = 'local'): void {
  try {
    for (const key of matchingKeys(match, area)) storage(area).removeItem(key);
  } catch {
    // Nothing was kept there either.
  }
}
