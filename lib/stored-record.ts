import { readText, writeText, type StorageArea } from './browser-storage';
import { isRecord } from './is-record';

/** The JSON value kept under `key`; null when it is missing, damaged or blocked. Its shape is unchecked. */
export function readStoredJson<T>(key: string, area: StorageArea = 'local'): T | null {
  try {
    const raw = readText(key, area);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/**
 * A JSON object kept in browser storage under `key`, with every value passed
 * through `read`; values it returns undefined for are left out. Anything that
 * isn't such an object, or storage that can't be read, gives an empty record.
 */
export function readStoredRecord<T>(key: string, read: (value: unknown) => T | undefined, area: StorageArea = 'local'): Record<string, T> {
  try {
    const parsed: unknown = JSON.parse(readText(key, area) ?? 'null');
    if (!isRecord(parsed)) return {};
    const out: Record<string, T> = {};
    for (const [name, value] of Object.entries(parsed)) {
      const kept = read(value);
      if (kept !== undefined) out[name] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

/** Keeps `record` under `key` for {@link readStoredRecord}; an empty one removes the key. */
export function writeStoredRecord(key: string, record: Record<string, unknown>, area: StorageArea = 'local'): void {
  writeStoredJson(key, Object.keys(record).length > 0 ? record : null, area);
}

/** Whether a yes was kept under `key` with storeFlag, whatever it was written as. False when storage is blocked. */
export function hasStoredFlag(key: string): boolean {
  return readText(key) !== null;
}

/** Keeps a yes under `key` in localStorage, or takes it out. Blocked storage forgets it with the page. */
export function storeFlag(key: string, on: boolean): void {
  writeText(key, on ? '1' : null);
}

/**
 * Stores `value` as JSON under `key`; null takes the key out. Storage that is
 * full or blocked is no error: what was there stays, and nothing is said.
 */
export function writeStoredJson(key: string, value: unknown, area: StorageArea = 'local'): void {
  writeText(key, value === null ? null : JSON.stringify(value), area);
}

/** Whether a one-time note is in sessionStorage; it is gone after this. */
export function takeNotice(key: string): boolean {
  if (readText(key, 'session') === null) return false;
  writeText(key, null, 'session');
  return true;
}

export const isString = (value: unknown): value is string => typeof value === 'string';

/** The entries of a list kept as JSON under `key` that `isEntry` takes; an empty list for anything else. */
export function readStoredList<T>(key: string, isEntry: (value: unknown) => value is T, area: StorageArea = 'local'): T[] {
  try {
    const list: unknown = JSON.parse(readText(key, area) ?? 'null');
    return Array.isArray(list) ? list.filter(isEntry) : [];
  } catch {
    return [];
  }
}
