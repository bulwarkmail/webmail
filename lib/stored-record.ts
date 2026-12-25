/** localStorage or sessionStorage, or null when the browser refuses it or there is none. */
export function browserStorage(kind: 'local' | 'session' = 'local'): Storage | null {
  try {
    // Asks for the window: newer Node has a localStorage of its own on the server.
    if (typeof window === 'undefined') return null;
    return kind === 'local' ? window.localStorage : window.sessionStorage;
  } catch {
    return null;
  }
}

/** The JSON value kept under `key`; null when it is missing, damaged or blocked. Its shape is unchecked. */
export function readStoredJson<T>(key: string, kind: 'local' | 'session' = 'local'): T | null {
  try {
    const raw = browserStorage(kind)?.getItem(key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/**
 * A JSON object kept in localStorage under `key`, with every value passed
 * through `read`; values it returns undefined for are left out. Anything that
 * isn't such an object, or storage that can't be read, gives an empty record.
 */
export function readStoredRecord<T>(key: string, read: (value: unknown) => T | undefined): Record<string, T> {
  try {
    const raw = typeof localStorage === 'undefined' ? null : localStorage.getItem(key);
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    const out: Record<string, T> = {};
    for (const [name, value] of Object.entries(parsed as Record<string, unknown>)) {
      const kept = read(value);
      if (kept !== undefined) out[name] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

/** Whether a yes was kept under `key` with storeFlag, whatever it was written as. False when storage is blocked. */
export function hasStoredFlag(key: string): boolean {
  try {
    return (browserStorage()?.getItem(key) ?? null) !== null;
  } catch {
    return false;
  }
}

/** Keeps a yes under `key` in localStorage, or takes it out. Blocked storage forgets it with the page. */
export function storeFlag(key: string, on: boolean): void {
  try {
    if (on) browserStorage()?.setItem(key, '1');
    else browserStorage()?.removeItem(key);
  } catch {
    // Full or blocked.
  }
}

/**
 * Stores `value` as JSON under `key`; null takes the key out. Storage that is
 * full or blocked is no error: what was there stays, and nothing is said.
 */
export function writeStoredJson(key: string, value: unknown, area: 'local' | 'session' = 'local'): void {
  try {
    if (value === null) browserStorage(area)?.removeItem(key);
    else browserStorage(area)?.setItem(key, JSON.stringify(value));
  } catch {
    // The caller goes on with what it has in memory.
  }
}

/** Whether a one-time note is in sessionStorage; it is gone after this. */
export function takeNotice(key: string): boolean {
  try {
    if (sessionStorage.getItem(key) === null) return false;
    sessionStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export const isString = (value: unknown): value is string => typeof value === 'string';

/** The entries of a list kept as JSON under `key` that `isEntry` takes; an empty list for anything else. */
export function readStoredList<T>(key: string, isEntry: (value: unknown) => value is T, area: 'local' | 'session' = 'local'): T[] {
  try {
    const list: unknown = JSON.parse((area === 'session' ? sessionStorage : localStorage).getItem(key) ?? 'null');
    return Array.isArray(list) ? list.filter(isEntry) : [];
  } catch {
    return [];
  }
}

/**
 * Stores `value` as JSON under `key`; null takes the key out. Storage that is
 * full or blocked is no error: what was there stays, and nothing is said.
 */
export function writeStoredJson(key: string, value: unknown, area: 'local' | 'session' = 'local'): void {
  try {
    const storage = area === 'session' ? sessionStorage : localStorage;
    if (value === null) storage.removeItem(key);
    else storage.setItem(key, JSON.stringify(value));
  } catch {
    // The caller goes on with what it has in memory.
  }
}
